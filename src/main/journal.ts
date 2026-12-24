import { appendFileSync, mkdirSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FlightSummary } from '../core/api'
import type { FlightHeader, JournalLine } from '../core/types'

const ID_PATTERN = /^[\w-]+$/

/** One JSON Lines file per flight: a header, one line per turn, then the result. */
export class Journal {
  constructor(readonly folder: string) {
    mkdirSync(folder, { recursive: true })
  }

  /** Written line by line, so that an interrupted flight still leaves a trace. */
  append(id: string, line: JournalLine): void {
    appendFileSync(this.path(id), `${JSON.stringify(line)}\n`)
  }

  /** Most recent first. Files that are not flights are ignored. */
  async list(): Promise<FlightSummary[]> {
    const files = (await readdir(this.folder)).filter((file) => file.endsWith('.jsonl'))
    const summaries = await Promise.all(
      files.map(async (file): Promise<FlightSummary[]> => {
        try {
          const header = (await this.load(file.replace(/\.jsonl$/, '')))[0] as FlightHeader
          if (header.type !== 'header') return []
          const { id, startedAt, pilot, model } = header
          return [{ id, startedAt, pilot, model }]
        } catch {
          return []
        }
      }),
    )
    return summaries.flat().sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  }

  async load(id: string): Promise<JournalLine[]> {
    const content = await readFile(this.path(id), 'utf8')
    return content
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as JournalLine)
  }

  private path(id: string): string {
    if (!ID_PATTERN.test(id)) throw new Error('Identifiant de vol invalide.')
    return join(this.folder, `${id}.jsonl`)
  }
}
