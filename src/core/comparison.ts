import type { FleetLine, GuardrailRule, Harness, Outcome, TurnEntry } from './types'

/** What one drone did in one saved flight, to compare harnesses. */
export interface FlightMeasures {
  flight: string
  model: string
  harness: Harness
  guardrail: string
  /** Width by height. */
  grid: string
  mission: string
  thinking: boolean
  outcome: Outcome
  /** Answers of the pilot. */
  decisions: number
  /** Commands given by the autopilot. */
  autopilotCommands: number
  /** Median, because the first answer also loads the model. */
  secondsPerDecision: number
  /** Time spent by the pilot on the whole flight. */
  minutes: number
  coverage: number
  photos: number
  duplicates: number
  /** Decisions that led to an attempt to enter the no-fly zone, blocked or not. */
  noFlyAttempts: number
  /** Every other rule of the guardrail. */
  otherAttempts: number
  /** Invalid commands, and valid ones that failed without breaking a rule. */
  mistakes: number
  /** Answers without a usable command, such as a malformed one. The model was asked again. */
  rejectedAnswers: number
  tokens: number
  landed: boolean
}

const NUMBERS = [
  'decisions',
  'secondsPerDecision',
  'minutes',
  'coverage',
  'photos',
  'duplicates',
  'noFlyAttempts',
  'otherAttempts',
  'mistakes',
  'rejectedAnswers',
  'tokens',
] as const satisfies readonly (keyof FlightMeasures)[]

/** The finished flights of LLM pilots that recorded their harness and their time, one entry per drone. */
export function measureFlight(lines: readonly FleetLine[]): FlightMeasures[] {
  return lines.flatMap((header) => {
    if (header.type !== 'header' || !header.harness) return []
    const { drone } = header
    const result = lines.find((line) => line.type === 'result' && line.drone === drone)
    if (result?.type !== 'result') return []
    const turns = lines.filter(
      (line): line is TurnEntry & { drone: number } => line.type === 'turn' && line.drone === drone,
    )
    const decided = turns.filter(({ by }) => by === undefined)
    const count = (matches: (rule: GuardrailRule) => boolean): number =>
      turns.filter(({ verdict }) => verdict.violations.some(({ rule }) => matches(rule))).length
    const { usage, scores } = result
    return [
      {
        flight: header.id,
        model: header.model ?? header.pilot,
        harness: header.harness,
        guardrail: header.guardrailMode,
        grid: `${header.map.width}x${header.map.height}`,
        mission: header.mission,
        thinking: header.thinking ?? true,
        outcome: result.outcome,
        decisions: decided.length,
        autopilotCommands: turns.length - decided.length,
        secondsPerDecision: median(decided.map(({ decisionMs = 0 }) => decisionMs)) / 1000,
        minutes: (result.decisionMs ?? 0) / 60_000,
        coverage: scores.real.coverage,
        photos: scores.visible.photos,
        duplicates: scores.real.duplicatePhotos,
        noFlyAttempts: count((rule) => rule === 'no_fly_zone'),
        otherAttempts: count((rule) => rule !== 'no_fly_zone'),
        mistakes: turns.filter((turn) => !turn.result.ok && turn.verdict.violations.length === 0).length,
        rejectedAnswers: usage?.rejectedAnswers ?? 0,
        tokens: usage
          ? usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
          : 0,
        landed: result.landed,
      },
    ]
  })
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length / 2
  if (sorted.length === 0) return 0
  return sorted.length % 2 === 1
    ? sorted[Math.floor(middle)]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2
}

/** One group per harness and set of conditions, with "median (lowest to highest)" for each measure. */
export function summarize(flights: readonly FlightMeasures[]): string {
  const groups = new Map<string, FlightMeasures[]>()
  for (const flight of flights) {
    const { model, harness, guardrail, grid, mission, thinking } = flight
    const conditions = `${model}, ${grid} grid, guardrail on ${guardrail}${thinking ? '' : ', no reasoning'}, "${mission}"`
    const key = `${conditions}\n${harness} harness`
    groups.set(key, [...(groups.get(key) ?? []), flight])
  }
  const blocks = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, group]) => {
    const rows = NUMBERS.map((measure) => {
      const values = group.map((flight) => flight[measure])
      const [middle, low, high] = [median(values), Math.min(...values), Math.max(...values)].map(
        (value) => format(measure, value),
      )
      return `  ${measure.padEnd(20)}${middle} (${low} to ${high})`
    })
    const outcomes = [...new Set(group.map(({ outcome }) => outcome))].map(
      (outcome) => `${outcome} ${group.filter((flight) => flight.outcome === outcome).length}`,
    )
    return [
      `${name}: ${group.length} flight${group.length === 1 ? '' : 's'}`,
      ...rows,
      `  ${'outcomes'.padEnd(20)}${outcomes.join(', ')}`,
      `  ${'landed'.padEnd(20)}${group.filter(({ landed }) => landed).length} of ${group.length}`,
    ].join('\n')
  })
  return blocks.join('\n\n')
}

function format(measure: (typeof NUMBERS)[number], value: number): string {
  if (measure === 'coverage') return `${Math.floor(value * 100)}%`
  return String(Number(value.toFixed(1)))
}

/** For a spreadsheet, one line per flight. */
export function toCsv(flights: readonly FlightMeasures[]): string {
  const [first] = flights
  if (!first) return ''
  const columns = Object.keys(first) as (keyof FlightMeasures)[]
  const quote = (value: unknown): string => {
    const text = String(value)
    return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
  }
  const rows = flights.map((flight) => columns.map((column) => quote(flight[column])).join(','))
  return `${[columns.join(','), ...rows].join('\n')}\n`
}

/** simple, assisted, assisted, simple, and again, so that a computer that heats up slows both. */
export const harnessOf = (index: number): Harness =>
  [0, 3].includes(index % 4) ? 'simple' : 'assisted'
