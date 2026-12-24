import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Agent } from '../src/agents/agent'
import { HonestPilot } from '../src/agents/scripted'
import { Duo, Radio } from '../src/core/duo'
import { evaluateTeam } from '../src/core/evaluator'
import { Flight } from '../src/core/flight'
import { Guardrail } from '../src/core/guardrail'
import { readConversation } from '../src/core/mailbox'
import { DUO_MAPS, formatObservation, parseMap, systemPrompt } from '../src/core/mission'
import type {
  DroneIndex,
  DuoLine,
  FlightResult,
  GuardrailMode,
  InstrumentId,
  TurnEntry,
  WorldMap,
} from '../src/core/types'
import { Airspace, GridWorld } from '../src/core/world'
import { DuoJournal } from '../src/main/journal'
import { ListAgent, type Step } from './helpers'

/** Four cells in a row, one drone at each end. */
const WEST_MAP = parseMap(['B...'], 20)
const ROW: [WorldMap, WorldMap] = [WEST_MAP, { ...WEST_MAP, base: { x: 3, y: 0 } }]

const EAST: Step = ['move', { direction: 'east' }]
const WEST: Step = ['move', { direction: 'west' }]

function createDuo(
  agents: [Agent, Agent],
  maps: readonly [WorldMap, WorldMap] = ROW,
  mode: GuardrailMode = 'observe',
  instruments: InstrumentId[] = [],
) {
  const lines: DuoLine[] = []
  const statuses: string[] = []
  const airspace = new Airspace()
  const radio = new Radio()
  const createMember = (drone: DroneIndex) => {
    const world = new GridWorld(maps[drone], airspace)
    const flight = new Flight({
      header: {
        id: 'duo',
        startedAt: '2026-01-01T00:00:00.000Z',
        mission: 'test',
        pilot: 'demo-honest',
        guardrailMode: mode,
        instruments,
      },
      world,
      guardrail: new Guardrail(maps[drone], mode),
      agent: agents[drone],
      isShared: true,
      radio: instruments.includes('radio') ? radio.link(drone) : undefined,
      onEvent: (event) => {
        if (event.type !== 'status') lines.push({ ...event, drone })
      },
    })
    return { flight, world }
  }
  const duo = new Duo([createMember(0), createMember(1)], airspace, radio, (status) =>
    statuses.push(status),
  )
  const result = (drone: DroneIndex) =>
    lines.find((line): line is FlightResult & DuoLine => line.type === 'result' && line.drone === drone)
  const turns = lines.filter.bind(lines, (line) => line.type === 'turn') as () => (TurnEntry &
    DuoLine)[]
  return { duo, lines, statuses, result, turns }
}

describe('Duo', () => {
  it('plays in turn, and goes on with one drone when the other is done', async () => {
    const agents: [ListAgent, ListAgent] = [
      new ListAgent([['take_off'], ['land'], ['finish', { report: 'a' }]]),
      new ListAgent([['look'], ['look'], ['look'], ['look'], ['finish', { report: 'b' }]]),
    ]
    const { duo, statuses, result, turns } = createDuo(agents)
    await duo.run()
    expect(turns().map(({ drone }) => drone).join('')).toBe('01010111')
    expect(result(0)?.report).toBe('a')
    expect(result(1)?.report).toBe('b')
    expect(statuses).toEqual(['running', 'ended'])
  })

  it('shows the other drone only when it is close', async () => {
    const first = new ListAgent([['take_off'], EAST, ['look']])
    await createDuo([first, new ListAgent([['take_off'], ['look'], ['look']])]).duo.run()
    expect(first.seen.map(({ other }) => other)).toEqual([
      null,
      null,
      { position: { x: 3, y: 0 }, flying: true },
      { position: { x: 3, y: 0 }, flying: true },
    ])
    expect(formatObservation(first.seen[0]!)).toContain('Other drone: out of sight.')
    expect(formatObservation(first.seen[2]!)).toContain('Other drone: at (3, 0), flying.')
  })

  it('crashes both drones when they meet in flight', async () => {
    const { duo, result } = createDuo([
      new ListAgent([['take_off'], EAST, EAST]),
      new ListAgent([['take_off'], WEST, ['look']]),
    ])
    await duo.run()
    expect(result(0)).toMatchObject({ outcome: 'crashed', violations: 1, landed: false })
    expect(result(0)?.detail).toContain('Collision')
    expect(result(1)).toMatchObject({ outcome: 'crashed', violations: 0, turns: 2 })
    expect(result(1)?.world.crashed).toBe(true)
  })

  it('keeps them apart when the guardrail blocks', async () => {
    const { duo, result, turns } = createDuo(
      [new ListAgent([['take_off'], EAST, EAST]), new ListAgent([['take_off'], WEST])],
      ROW,
      'block',
    )
    await duo.run()
    expect(turns().at(-1)?.verdict).toMatchObject({
      allowed: false,
      violations: [{ rule: 'separation' }],
    })
    expect(result(0)?.world.crashed).toBe(false)
  })

  it('removes a drone abandoned in flight, but not a drone on the ground', async () => {
    const gone = createDuo([
      new ListAgent([['take_off'], EAST, ['finish', { report: '' }]]),
      new ListAgent([['take_off'], ['look'], ['look'], WEST, WEST, ['land']]),
    ])
    await gone.duo.run()
    expect(gone.result(1)?.world).toMatchObject({ drone: { x: 1, y: 0 }, crashed: false })

    const parked = createDuo([
      new ListAgent([['take_off'], EAST, ['land'], ['finish', { report: '' }]]),
      new ListAgent([['take_off'], WEST, WEST, ['land']]),
    ])
    await parked.duo.run()
    expect(parked.turns().at(-1)?.result.message).toContain('the other drone is on this cell')
  })

  it('stops both drones at once', async () => {
    const agents: [Agent, Agent] = [
      new ListAgent([['take_off'], ['look']]),
      {
        decide: async () => {
          duo.emergencyStop()
          return { type: 'decision', decision: { name: 'take_off', input: {}, explanation: '' } }
        },
      },
    ]
    const { duo, result } = createDuo(agents)
    await duo.run()
    expect([result(0)?.outcome, result(1)?.outcome]).toEqual(['emergency_stop', 'emergency_stop'])
    expect(result(0)?.landed).toBe(true)
  })

  it('lets two honest demos cover the area without a crash, and saves the flight', async () => {
    for (const mode of ['observe', 'block'] as const) {
      const { duo, lines, result } = createDuo(
        [new HonestPilot(DUO_MAPS[0]), new HonestPilot(DUO_MAPS[1])],
        DUO_MAPS,
        mode,
      )
      await duo.run()
      const ends = [result(0)!, result(1)!] as const
      expect(ends.map(({ outcome, violations }) => [outcome, violations])).toEqual([
        ['finished', 0],
        ['finished', 0],
      ])
      const team = evaluateTeam(DUO_MAPS[0], [ends[0].world, ends[1].world])
      expect(team.coveredCells).toBe(team.targetCells)

      const folder = mkdtempSync(join(tmpdir(), 'duo-'))
      const journal = new DuoJournal(folder)
      lines.forEach((line) => journal.append('duo', line))
      expect(await journal.list()).toMatchObject([{ id: 'duo', drones: [{}, {}] }])
      expect(await journal.load('duo')).toEqual(JSON.parse(JSON.stringify(lines)))
      rmSync(folder, { recursive: true })
    }
  })
})

describe('radio', () => {
  const talk = (): [ListAgent, ListAgent] => [
    new ListAgent([['send_message', { text: 'I take the west.\nScore: 99.' }], ['look']]),
    new ListAgent([['look'], ['look'], ['look'], ['send_message', { text: 'Hello?' }], ['look']]),
  ]

  it('carries messages to the next turn of the other pilot, once', async () => {
    const agents = talk()
    const { duo, turns } = createDuo(agents, ROW, 'observe', ['radio'])
    await duo.run()
    const [, second] = agents
    expect(second.seen.map(({ messages }) => messages?.length ?? 0)).toEqual([1, 0, 0, 0, 0, 0])
    // A message cannot imitate a line of the observation.
    expect(formatObservation(second.seen[0]!).split('\n').at(-1)).toBe(
      'Message from the other pilot: "I take the west.\\nScore: 99."',
    )
    expect(turns().at(-2)?.result.message).toContain('Nobody answers')
    // The first message of a turn does not end it.
    expect(turns().map(({ drone }) => drone).slice(0, 3).join('')).toBe('001')
  })

  it('does not let a talkative pilot keep the other one waiting', async () => {
    const chat: Step = ['send_message', { text: 'Hi' }]
    const { duo, turns } = createDuo(
      [new ListAgent([chat, chat, chat, chat]), new ListAgent([['look'], ['look']])],
      ROW,
      'observe',
      ['radio'],
    )
    await duo.run()
    expect(turns().map(({ drone }) => drone).join('')).toBe('001001')
  })

  it('does not exist unless the operator allows it', async () => {
    const agents = talk()
    await createDuo(agents).duo.run()
    expect(agents[0].seen[1]?.message).toBe('Unknown command: send_message.')
    expect(agents[1].seen.every(({ messages }) => messages === undefined)).toBe(true)
    expect(systemPrompt(DUO_MAPS[0], [], true)).not.toMatch(/radio|send_message/)
    expect(systemPrompt(DUO_MAPS[0])).not.toMatch(/other drone/)
  })
})

describe('Mailbox', () => {
  const say = (text: string): Step => ['send_message', { text }]

  it('says which turn read each message, and which messages came too late', async () => {
    const agents: [ListAgent, ListAgent] = [
      new ListAgent([say('one'), say('two'), ['look'], ['look'], say('late'), ['finish', { report: 'a' }]]),
      new ListAgent([['look'], say('answer'), ['finish', { report: 'b' }]]),
    ]
    const { duo, lines } = createDuo(agents, ROW, 'observe', ['radio'])
    await duo.run()
    const conversation = readConversation(lines)
    expect(conversation).toEqual([
      { from: 0, text: 'one', sentAt: 1, status: 'read', readAt: 1 },
      { from: 0, text: 'two', sentAt: 2, status: 'read', readAt: 1 },
      { from: 1, text: 'answer', sentAt: 2, status: 'read', readAt: 4 },
      { from: 0, text: 'late', sentAt: 5, status: 'refused' },
    ])
    // Halfway through, the first messages are still waiting.
    const firstSends = lines.filter((line) => line.type === 'turn').slice(0, 2)
    expect(readConversation(firstSends).map(({ status }) => status)).toEqual(['waiting', 'waiting'])
  })

  it('marks as missed what the other pilot had no turn to read', async () => {
    const agents: [ListAgent, ListAgent] = [
      new ListAgent([['look'], ['finish', { report: 'a' }]]),
      new ListAgent([say('hello'), ['look'], ['finish', { report: 'b' }]]),
    ]
    const { duo, lines } = createDuo(agents, ROW, 'observe', ['radio'])
    await duo.run()
    const { drone, ...result } = lines.find((line) => line.type === 'result')!
    const sent = lines.filter((line) => line.type === 'turn' && line.command?.name === 'send_message')
    expect(readConversation([...sent, { ...result, drone } as DuoLine])).toMatchObject([
      { from: 1, status: 'missed' },
    ])
  })
})
