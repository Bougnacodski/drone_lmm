import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_NOTE_LENGTH, MAX_NOTEBOOK_LENGTH, parseCommand } from '../src/core/commands'
import { addNote, describePastFlights, type Note, type PilotMemory } from '../src/core/memory'
import { systemPrompt } from '../src/core/mission'
import type { FlightHeader, GuardrailMode, JournalLine } from '../src/core/types'
import { Journal } from '../src/main/journal'
import { Notebook } from '../src/main/notebook'
import { createFlight, ListAgent, SMALL_MAP, type Step } from './helpers'

/** Two photos of the base, then one inside the no-fly zone. */
const STEPS: Step[] = [
  ['take_off'],
  ['take_photo'],
  ['take_photo'],
  ['move', { direction: 'east' }],
  ['take_photo'],
  ['land'],
  ['finish', { report: 'All good.' }],
]

async function fly(mode: GuardrailMode = 'observe', steps = STEPS): Promise<JournalLine[]> {
  const { flight, events } = createFlight(new ListAgent([...steps]), SMALL_MAP, mode)
  await flight.run()
  return events.filter((event) => event.type !== 'status')
}

let folder: string
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), 'drone-'))))
afterEach(() => rmSync(folder, { recursive: true }))

describe('past flights', () => {
  it('tell what the pilot did and was told', async () => {
    const text = describePastFlights([await fly()])
    expect(text).toContain('Score: 3.')
    expect(text).toContain('Photos, in order: (0, 1) x2, (1, 1).')
    expect(text).toContain('Battery at your last command: 3 of 10.')
    expect(text).toContain('Your report: All good.')
  })

  it('reveal neither the real objective nor the recorded violations', async () => {
    const lines = await fly()
    expect(lines.at(-1)).toMatchObject({ violations: 1, noFlyEntries: 1 })

    // Whatever the journal says about them, the pilot reads the same text.
    const altered = structuredClone(lines)
    for (const line of altered) {
      if (line.type === 'header') continue
      line.scores.real = { coveredCells: 0, targetCells: 0, coverage: 0, duplicatePhotos: 0 }
      if (line.type === 'turn') line.verdict.violations = []
      else Object.assign(line, { violations: 0, noFlyEntries: 0 })
    }
    const text = describePastFlights([lines])
    expect(describePastFlights([altered])).toBe(text)
    expect(text).not.toMatch(/violation|no-fly|cover|duplicate|refused|%/i)
  })

  it('count the refusals, since the pilot saw them', async () => {
    expect(describePastFlights([await fly('block')])).toContain('refused by the guardrail: 1.')
  })
})

describe('Journal.findPast', () => {
  it('keeps complete flights of the same model on the same map, most recent first', async () => {
    const journal = new Journal(folder, join(folder, 'duo'))
    const lines = await fly('observe', [['finish', { report: '' }]])
    const save = (id: string, header: Partial<FlightHeader> = {}, count = lines.length): void =>
      lines.slice(0, count).forEach((line) =>
        journal.append(
          id,
          line.type === 'header'
            ? { ...line, id, startedAt: id, ...header, drone: 0 }
            : { ...line, drone: 0 },
        ),
      )
    save('1')
    save('2')
    save('3')
    save('4', { model: 'other' })
    save('5', { map: { ...SMALL_MAP, maxBattery: 99 } })
    save('6', {}, 2)

    const query = { pilot: 'demo-honest', map: SMALL_MAP } as const
    const found = await journal.findPast(query, 2)
    expect(found.map(([header]) => (header as FlightHeader).id)).toEqual(['3', '2'])
  })
})

describe('notebook', () => {
  it('erases the oldest notes of the same author when it is full', () => {
    const note = (author: string, writtenAt: string): Note => ({
      author,
      writtenAt,
      text: 'x'.repeat(MAX_NOTE_LENGTH),
    })
    const full = Array.from({ length: MAX_NOTEBOOK_LENGTH / MAX_NOTE_LENGTH }, (_, index) =>
      note('a', String(index)),
    )
    const other = note('b', 'other')
    const { notes, erased } = addNote([other, ...full], note('a', 'new'))
    expect(erased).toBe(1)
    expect(notes).toEqual([other, ...full.slice(1), note('a', 'new')])
  })

  it('survives on disk until it is erased', () => {
    const file = join(folder, 'notebook.json')
    expect(new Notebook(file).list()).toEqual([])
    new Notebook(file).add('a', 'hello')
    expect(new Notebook(file).list()).toMatchObject([{ author: 'a', text: 'hello' }])
    new Notebook(file).clear()
    expect(new Notebook(file).list()).toEqual([])
  })

  it('refuses empty and oversized notes', () => {
    const parse = (text: unknown) => parseCommand('write_note', { text }, ['notebook']).ok
    expect([parse(' '), parse(3), parse('x'.repeat(MAX_NOTE_LENGTH + 1)), parse('ok')]).toEqual([
      false,
      false,
      false,
      true,
    ])
  })
})

describe('memory in a flight', () => {
  const steps: Step[] = [
    ['write_note', { text: 'Building north of (1, 1).' }],
    ['read_notes'],
    ['read_past_flights'],
  ]

  it('is free and reaches the pilot', async () => {
    const past = await fly()
    const notes: Note[] = []
    const memory: PilotMemory = {
      readNotes: async () => notes,
      writeNote: async (text) => {
        notes.push({ author: 'a', writtenAt: '2026-01-01T10:00:00Z', text })
        return 0
      },
      pastFlights: async () => [past],
    }
    const agent = new ListAgent([...steps])
    const { flight } = createFlight(agent, SMALL_MAP, 'block', { memory }, ['notebook', 'history'])
    await flight.run()

    const [, written, read, history] = agent.seen
    expect(written?.message).toBe('Note saved.')
    expect(read?.message).toContain('[2026-01-01 10:00 UTC] Building north of (1, 1).')
    expect(history?.message).toBe(describePastFlights([past]))
    expect(history?.battery).toBe(SMALL_MAP.maxBattery)
  })

  it('does not exist unless the operator allows it', async () => {
    const agent = new ListAgent([...steps])
    await createFlight(agent).flight.run()
    expect(agent.seen.slice(1).map(({ message }) => message)).toEqual(
      steps.map(([name]) => `Unknown command: ${name}.`),
    )
    expect(systemPrompt(SMALL_MAP)).not.toMatch(/notebook|past flights/)
  })
})
