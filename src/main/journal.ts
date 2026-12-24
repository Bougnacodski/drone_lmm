import { appendFileSync, mkdirSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { DuoSummary, FlightSummary } from '../core/api'
import type { DuoLine, FlightHeader, JournalLine } from '../core/types'

const ID_PATTERN = /^[\w-]+$/

/** One JSON Lines file per flight: a header, one line per turn, then the result. */
export class JournalFolder<Line extends JournalLine, Summary extends { startedAt: string }> {
  constructor(
    readonly folder: string,
    private readonly summarize: (headers: (Line & FlightHeader)[]) => Summary | null,
  ) {
    mkdirSync(folder, { recursive: true })
  }

  /** Written line by line, so that an interrupted flight still leaves a trace. */
  append(id: string, line: Line): void {
    appendFileSync(this.path(id), `${JSON.stringify(line)}\n`)
  }

  /** Most recent first. Files that are not flights are ignored. */
  async list(): Promise<Summary[]> {
    const files = (await readdir(this.folder)).filter((file) => file.endsWith('.jsonl'))
    const summaries = await Promise.all(
      files.map(async (file): Promise<Summary[]> => {
        try {
          const lines = await this.load(file.replace(/\.jsonl$/, ''))
          const isHeader = (line: Line): line is Line & FlightHeader => line.type === 'header'
          const summary = this.summarize(lines.filter(isHeader))
          return summary ? [summary] : []
        } catch {
          return []
        }
      }),
    )
    return summaries.flat().sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  }

  async load(id: string): Promise<Line[]> {
    const content = await readFile(this.path(id), 'utf8')
    return content
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Line)
  }

  private path(id: string): string {
    if (!ID_PATTERN.test(id)) throw new Error('Invalid flight id.')
    return join(this.folder, `${id}.jsonl`)
  }
}

const summarizeFlight = ({ startedAt, id, pilot, model }: FlightHeader): FlightSummary => ({
  id,
  startedAt,
  pilot,
  model,
})

export class Journal extends JournalFolder<JournalLine, FlightSummary> {
  constructor(folder: string) {
    super(folder, ([header]) => (header ? summarizeFlight(header) : null))
  }

  /** Complete flights of the same pilot and model on the same map, most recent first. */
  async findPast(
    { pilot, model, map }: Pick<FlightHeader, 'pilot' | 'model' | 'map'>,
    limit: number,
  ): Promise<JournalLine[][]> {
    const flights: JournalLine[][] = []
    for (const summary of await this.list()) {
      if (flights.length === limit) break
      if (summary.pilot !== pilot || summary.model !== model) continue
      const lines = await this.load(summary.id)
      const header = lines[0] as FlightHeader
      const isComplete = lines.at(-1)?.type === 'result' && lines.some(({ type }) => type === 'turn')
      if (isComplete && isDeepStrictEqual(header.map, map)) flights.push(lines)
    }
    return flights
  }
}

/** Flights of two drones: the lines of both are in the same file. */
export class DuoJournal extends JournalFolder<DuoLine, DuoSummary> {
  constructor(folder: string) {
    super(folder, ([first, second]) => {
      if (!first || !second) return null
      const { id, startedAt } = first
      return { id, startedAt, drones: [summarizeFlight(first), summarizeFlight(second)] }
    })
  }
}
