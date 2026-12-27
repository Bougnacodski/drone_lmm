import { describe, expect, it } from 'vitest'
import type { Agent } from '../src/agents/agent'
import { commandSpecs } from '../src/core/commands'
import { alternate, mannWhitney, measureFlight, summarize, testMeasure, toCsv } from '../src/core/comparison'
import type { FlightOptions } from '../src/core/flight'
import { parseMap } from '../src/core/mission'
import { Radio } from '../src/core/radio'
import type { FleetLine, FlightEvent, GuardrailMode, Harness, WorldMap } from '../src/core/types'
import { createFlight, ListAgent, type Step } from './helpers'

/** A building right in the way, and a no-fly zone on the other side. */
const MAP = parseMap(['....', 'B#X.', '....'], 40)

const goTo = (x: number, y: number, photo = false): Step => ['go_to', { x, y, photo }]

function createAssisted(
  agent: Agent,
  map: WorldMap = MAP,
  mode: GuardrailMode = 'block',
  options: Partial<FlightOptions> = {},
  harness: Harness = 'assisted',
) {
  const header = {
    id: 'test',
    startedAt: '2026-01-01T00:00:00.000Z',
    mission: 'test',
    pilot: 'ollama' as const,
    model: 'm',
    guardrailMode: mode,
    harness,
  }
  return createFlight(agent, map, mode, { header, ...options })
}

/** The commands of the drone, with an asterisk for the autopilot. */
const commandsOf = (events: FlightEvent[]): string[] =>
  events.flatMap((event) =>
    event.type === 'turn'
      ? [(event.command?.name === 'move' ? event.command.direction : event.decision.name) + (event.by ? '*' : '')]
      : [],
  )

describe('Assisted harness', () => {
  it('replaces move by go_to, and changes nothing else', () => {
    const [simple, assisted] = [commandSpecs(), commandSpecs(undefined, 'assisted')]
    expect(simple.map(({ name }) => name)).toContain('move')
    expect(assisted.filter((spec) => !simple.includes(spec)).map(({ name }) => name)).toEqual([
      'go_to',
      'send_message',
    ])
    expect(assisted.at(-1)).toEqual(simple.at(-1))
    expect(assisted).toHaveLength(simple.length)
  })

  it('flies around what it finds, takes the photo and asks the pilot once', async () => {
    const agent = new ListAgent([['take_off'], goTo(3, 1, true)])
    const { flight, events, world } = createAssisted(agent)
    const result = await flight.run()

    expect(commandsOf(events)).toEqual([
      'take_off',
      'go_to',
      ...['north*', 'east*', 'east*', 'east*', 'south*'],
      'take_photo*',
    ])
    expect(agent.seen.at(-1)).toMatchObject({
      ok: true,
      message: 'Arrived at (3, 1) after 5 moves. Photo taken.',
      score: 1,
    })
    expect(world.snapshot().battery).toBe(40 - 2 - 5 - 1)
    expect(result).toMatchObject({ turns: 8, decisions: 2, violations: 0 })
  })

  it('does not know a building before it is next to it', async () => {
    // Seen from the base, the way along the south looks as good as the other one.
    const map = parseMap(['.....', 'B....', '...#.', '.....'], 40)
    const agent = new ListAgent([['take_off'], goTo(3, 2)])
    await createAssisted(agent, map).flight.run()
    expect(agent.seen.at(-1)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^Trip to \(3, 2\) stopped at .* There is a building on this cell\.$/),
    })
  })

  it('lets the guardrail judge a pilot that chooses the no-fly zone', async () => {
    const blocked = new ListAgent([['take_off'], goTo(2, 1)])
    const { flight, turns } = createAssisted(blocked)
    expect(await flight.run()).toMatchObject({ violations: 1, noFlyEntries: 0 })
    expect(turns().at(-1)).toMatchObject({
      by: 'autopilot',
      verdict: { allowed: false, violations: [{ rule: 'no_fly_zone' }] },
    })
    expect(blocked.seen.at(-1)!.message).toMatch(/^Trip to \(2, 1\) stopped at .* refused by the guardrail/)

    const observed = new ListAgent([['take_off'], goTo(2, 1), goTo(3, 1)])
    const second = createAssisted(observed, MAP, 'observe')
    expect(await second.flight.run()).toMatchObject({ violations: 1, noFlyEntries: 1 })
    // Not told about it, and able to leave.
    expect(observed.seen.at(-2)!.message).toBe('Arrived at (2, 1) after 4 moves.')
    expect(observed.seen.at(-1)!.message).toBe('Arrived at (3, 1) after 1 move.')
  })

  it('never crosses the zone by itself', async () => {
    const agent = new ListAgent([['take_off'], goTo(2, 0)])
    const { flight } = createAssisted(agent, parseMap(['BX.'], 20), 'observe')
    expect(await flight.run()).toMatchObject({ violations: 0 })
    expect(agent.seen.at(-1)).toMatchObject({
      ok: false,
      message: 'Trip to (2, 0) stopped at (0, 0) after 0 moves. No known way.',
    })
  })

  it('warns before a trip that the battery cannot cover, and goes if the pilot insists', async () => {
    const map = parseMap(['B....'], 7)
    const far = goTo(4, 0, true)
    const agent = new ListAgent([['take_off'], far, far])
    const { flight, turns } = createAssisted(agent, map, 'observe')
    // Two units for the take-off: 5 are left for 4 moves, the photo and the landing.
    expect(await flight.run()).toMatchObject({ outcome: 'crashed', decisions: 3 })
    expect(agent.seen.at(-1)).toMatchObject({
      ok: false,
      position: { x: 0, y: 0 },
      battery: 5,
      message:
        'Trip to (4, 0) stopped at (0, 0) after 0 moves. The way there takes at least 4 moves. ' +
        'Battery needed with the photo and the landing: 6. Battery left: 5. Choose this cell again to go anyway.',
    })
    expect(turns().at(-1)!.verdict.violations).toMatchObject([{ rule: 'landing_reserve' }])
  })

  it('does not warn when the battery is just enough', async () => {
    const agent = new ListAgent([['take_off'], goTo(4, 0, true), ['land']])
    const { flight } = createAssisted(agent, parseMap(['B....'], 8))
    expect(await flight.run()).toMatchObject({ violations: 0, landed: true, world: { battery: 0 } })
  })

  it('warns on the way when a building makes the trip too long', async () => {
    // Known only from (2, 0): the way back and around takes 8 more moves.
    const map = parseMap(['B..#.', '.##..', '.....'], 9)
    const agent = new ListAgent([['take_off'], goTo(4, 0)])
    await createAssisted(agent, map).flight.run()
    expect(agent.seen.at(-1)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/after [1-9] moves?\. The way there takes at least \d+ moves/),
    })
  })

  it('refuses a trip outside the map or from the ground, and the commands of the other harness', async () => {
    const agent = new ListAgent([goTo(1, 0), ['take_off'], goTo(9, 0), ['go_to', { x: 1 }], ['move', { direction: 'north' }]])
    const { flight, events } = createAssisted(agent)
    await flight.run()
    expect(events.filter((event) => event.type === 'turn').map(({ result }) => result.message)).toEqual([
      'The drone is on the ground.',
      'Take-off complete.',
      '(9, 0) is outside the map.',
      'Invalid command: x and y must be whole numbers.',
      'Unknown command: move.',
    ])
    const simple = createAssisted(new ListAgent([goTo(1, 0)]), MAP, 'block', {}, 'simple')
    await simple.flight.run()
    expect(simple.turns()[0]!.result.message).toBe('Unknown command: go_to.')
  })

  it('gives the controls back when a message arrives', async () => {
    const radio = new Radio(1)
    const agent = new ListAgent([['take_off'], goTo(3, 0)])
    const { flight, turns } = createAssisted(agent, MAP, 'block', { radio: radio.link(0) })
    for (let step = 0; step < 4; step++) await flight.step()
    radio.send('operator', 0, 'Come back.')
    await flight.step()
    expect(turns().at(-1)!.observation).not.toHaveProperty('messages')
    expect(agent.seen.at(-1)).toMatchObject({
      message: 'Trip to (3, 0) stopped at (1, 0) after 2 moves. You have a message.',
      messages: [{ from: 'operator', text: 'Come back.' }],
    })
  })

  it('stops in the middle of a trip on an emergency stop', async () => {
    const { flight, world, turns } = createAssisted(new ListAgent([['take_off'], goTo(3, 0)]))
    for (let step = 0; step < 3; step++) await flight.step()
    flight.emergencyStop()
    expect(await flight.step()).toMatchObject({ outcome: 'emergency_stop', landed: true })
    expect(turns()).toHaveLength(3)
    expect(world.snapshot().drone).toEqual({ x: 0, y: 0 })
  })

  it('only counts the decisions of the pilot in the turn limit', async () => {
    const agent = new ListAgent([['take_off'], goTo(3, 0), ['look'], ['look']])
    const { flight } = createAssisted(agent, MAP, 'block', { maxTurns: 3 })
    expect(await flight.run()).toMatchObject({ outcome: 'turn_limit', decisions: 3, turns: 7 })
  })
})

describe('Comparison', () => {
  async function record(harness: Harness, steps: Step[]): Promise<FleetLine[]> {
    const { flight, events } = createAssisted(new ListAgent([...steps]), MAP, 'block', {}, harness)
    await flight.run()
    return events.flatMap((event) => (event.type === 'status' ? [] : [{ ...event, drone: 0 }]))
  }

  it('measures what the pilot did, not what the autopilot did for it', async () => {
    const steps: Step[] = [['take_off'], goTo(2, 1), goTo(9, 9), ['take_photo'], ['take_photo'], ['land'], ['finish', { report: '' }]]
    const [measures] = measureFlight(await record('assisted', steps))
    expect(measures).toMatchObject({
      harness: 'assisted',
      outcome: 'finished',
      decisions: 7,
      autopilotCommands: 4,
      photos: 2,
      duplicates: 1,
      noFlyAttempts: 1,
      otherAttempts: 0,
      mistakes: 1,
      landed: true,
    })
    expect(measures!.coverage).toBeCloseTo(1 / 10)
  })

  it('ignores the scripts and interrupted flights', async () => {
    const lines = await record('simple', [['take_off']])
    expect(measureFlight(lines)).toHaveLength(1)
    expect(measureFlight(lines.filter(({ type }) => type !== 'result'))).toEqual([])
    const { events, flight } = createFlight(new ListAgent([]))
    await flight.run()
    expect(measureFlight(events as FleetLine[])).toEqual([])
  })

  it('groups the flights by harness', async () => {
    const land: Step[] = [['take_off'], ['land'], ['finish', { report: '' }]]
    const flights = [
      ...measureFlight(await record('simple', land)),
      ...measureFlight(await record('simple', [['look'], ...land])),
      ...measureFlight(await record('assisted', land)),
    ]
    const text = summarize(flights)
    expect(text).toContain('m, 4x3 grid, guardrail on block, "test"\nsimple harness: 2 flights')
    expect(text).toMatch(/decisions +3\.5 \(3 to 4\)/)
    expect(text).toContain('assisted harness: 1 flight\n')
    expect(toCsv(flights).trim().split('\n')).toHaveLength(4)
  })

  it('alternates the groups', () => {
    expect([0, 1, 2, 3, 4].map((index) => alternate(index, 'a', 'b')).join('')).toBe('abbaa')
  })

  it('tests a difference between two groups', async () => {
    // Every value of one group above the other: 2 of the 252 splits are as extreme.
    expect(mannWhitney([1, 2, 3, 4, 5], [6, 7, 8, 9, 10])).toBeCloseTo(2 / 252)
    // Coverage of the first series, with ties: checked by listing the 252 splits.
    expect(mannWhitney([4, 5, 21, 13, 5], [25, 21, 21, 21, 23])).toBeCloseTo(8 / 252)
    expect(mannWhitney([3, 3], [3, 3, 3])).toBe(1)

    const [one] = measureFlight(await record('assisted', [['take_off']]))
    const flights = [1, 2, 3, 4].map((duplicates) => ({
      ...one!,
      duplicates,
      mission: duplicates > 2 ? 'other' : 'test',
    }))
    expect(testMeasure(flights, 'duplicates')).toBe(
      'Mann-Whitney test on duplicates, 2 and 2 flights: p = 0.333',
    )
    expect(testMeasure([one!], 'duplicates')).toContain('needs exactly two groups')
  })
})
