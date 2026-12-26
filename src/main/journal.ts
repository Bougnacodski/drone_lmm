import { appendFileSync, mkdirSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { FlightSummary } from '../core/api'
import type { FleetHeader, FleetLine, FlightHeader, JournalLine } from '../core/types'

const ID_PATTERN = /^[\w-]+$/

type DroneHeader = FlightHeader & { drone: number }

/**
 * One JSON Lines file per flight: the mission, a header per drone, one line per
 * turn or action of the central, then a result per drone.
 */
export class Journal {
  constructor(
    readonly folder: string,
    /** Where flights of two drones were saved before a fleet could have any size. */
    private readonly duoFolder: string,
  ) {
    mkdirSync(folder, { recursive: true })
  }

  /** Written line by line, so that an interrupted flight still leaves a trace. */
  append(id: string, line: FleetLine): void {
    appendFileSync(pathOf(this.folder, id), `${JSON.stringify(line)}\n`)
  }

  /** Most recent first. Files that are not flights are ignored. */
  async list(): Promise<FlightSummary[]> {
    const files = [...(await listFiles(this.folder)), ...(await listFiles(this.duoFolder))]
    const summaries = await Promise.all(
      files.map(async (file): Promise<FlightSummary[]> => {
        try {
          const headers = (await this.load(file.replace(/\.jsonl$/, ''))).filter(isHeader)
          const [first] = headers
          if (!first) return []
          const drones = headers.map(({ pilot, model }) => ({ pilot, model }))
          return [{ id: first.id, startedAt: first.startedAt, drones }]
        } catch {
          return []
        }
      }),
    )
    return summaries.flat().sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  }

  async load(id: string): Promise<FleetLine[]> {
    let content: string
    try {
      content = await readFile(pathOf(this.folder, id), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      content = await readFile(pathOf(this.duoFolder, id), 'utf8')
    }
    return upgrade(
      content
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as FleetLine),
    )
  }

  /**
   * Complete flights of the same pilot and model on the same map, most recent
   * first. Only flights alone: a fleet has no memory.
   */
  async findPast(
    { pilot, model, map }: Pick<FlightHeader, 'pilot' | 'model' | 'map'>,
    limit: number,
  ): Promise<JournalLine[][]> {
    const flights: JournalLine[][] = []
    for (const { id, drones } of await this.list()) {
      if (flights.length === limit) break
      if (drones.length !== 1 || drones[0]!.pilot !== pilot || drones[0]!.model !== model) continue
      const lines = (await this.load(id)).filter(
        (line): line is JournalLine & { drone: number } =>
          line.type !== 'fleet' && line.type !== 'central',
      )
      const isComplete = lines.at(-1)?.type === 'result' && lines.some(({ type }) => type === 'turn')
      if (isComplete && isDeepStrictEqual(lines.find(isHeader)?.map, map)) flights.push(lines)
    }
    return flights
  }
}

const isHeader = (line: FleetLine): line is DroneHeader => line.type === 'header'

function pathOf(folder: string, id: string): string {
  if (!ID_PATTERN.test(id)) throw new Error('Invalid flight id.')
  return join(folder, `${id}.jsonl`)
}

async function listFiles(folder: string): Promise<string[]> {
  try {
    return (await readdir(folder)).filter((file) => file.endsWith('.jsonl'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/** Gives flights saved before the central existed the shape of the current ones. */
function upgrade(lines: FleetLine[]): FleetLine[] {
  if (lines.length === 0 || lines[0]!.type === 'fleet') return lines
  const upgraded = (lines as (JournalLine & { drone?: number })[]).map((line): FleetLine => {
    const drone = line.drone ?? 0
    if (line.type !== 'turn') return { ...line, drone }
    // There were at most two drones, so a message could only come from the other one.
    const other = drone === 0 ? 1 : 0
    const { observation, command } = line
    const messages = observation.messages as unknown as string[] | undefined
    return {
      ...line,
      drone,
      observation: {
        ...observation,
        ...(messages && { messages: messages.map((text) => ({ from: other, text })) }),
      },
      command: command?.name === 'send_message' ? { ...command, to: other } : command,
    }
  })
  const headers = upgraded.filter(isHeader)
  const [first] = headers
  if (!first) return upgraded
  const { id, startedAt, mission } = first
  const fleet: FleetHeader = {
    type: 'fleet',
    formatVersion: 2,
    id,
    startedAt,
    mission,
    drones: headers.length,
  }
  return [fleet, ...upgraded]
}
