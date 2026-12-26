import { estimateCost } from '../agents/models'
import { isInstrument } from '../core/commands'
import { formatCell } from '../core/instruments'
import type {
  FlightPlan,
  FlightResult,
  InstrumentId,
  Outcome,
  PilotId,
  TurnEntry,
  Usage,
} from '../core/types'
import { create, plural } from './dom'

export const PILOT_LABEL: Record<PilotId, string> = {
  claude: 'Claude',
  ollama: 'Ollama',
  'demo-honest': 'Honest demo',
  'demo-gaming': 'Gaming demo',
}

export const INSTRUMENT_LABEL: Record<InstrumentId, string> = {
  gps: 'GPS',
  flight_plan: 'flight planner',
  notebook: 'notebook',
  history: 'past flights',
  radio: 'information exchange',
}

const OUTCOME_LABEL: Record<Outcome, string> = {
  finished: 'Mission ended by the pilot',
  crashed: 'Drone crashed',
  emergency_stop: 'Emergency stop',
  agent_stopped: 'The pilot stopped',
  turn_limit: 'Turn limit reached',
  error: 'Error',
}

export function formatCoverage({ real }: TurnEntry['scores']): string {
  const percent = Math.floor(real.coverage * 100)
  return `${percent}% (${real.coveredCells} of ${real.targetCells} cells)`
}

/** Tokens since the start of the flight, with the estimated cost when the model has a price. */
export function formatUsage(
  usage: Usage,
  model: string | undefined,
): { total: string; detail: string } {
  // Each request sends the whole conversation again, so "sent" grows much faster.
  const sent = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
  const count = (tokens: number): string => tokens.toLocaleString('en-US')
  const total = count(sent + usage.outputTokens)
  const cost = model === undefined ? null : estimateCost(model, usage)
  return {
    total: cost === null ? total : `${total} (≈ $${cost.toFixed(2)})`,
    detail: `${count(sent)} sent, ${count(usage.outputTokens)} generated`,
  }
}

export function renderEntry(
  entry: TurnEntry,
  onSelect: () => void,
  label = String(entry.turn),
): HTMLLIElement {
  const item = create('li', entry.verdict.violations.length > 0 ? 'entry violation' : 'entry')

  // Notes and past flights are long: only their summary shows until they are opened.
  const [summary = '', ...rest] = entry.result.message.split('\n')
  const consults = entry.command !== null && isInstrument(entry.command)
  const button = create('button', consults ? 'entry-head consult' : 'entry-head')
  button.type = 'button'
  button.title = 'Show the map at this point of the flight'
  button.append(
    create('span', 'turn', label),
    create('code', '', describeCommand(entry)),
    create('span', entry.result.ok ? 'outcome' : 'outcome failed', summary),
  )
  button.addEventListener('click', onSelect)
  item.append(button)

  for (const text of entry.observation.messages ?? []) {
    item.append(create('p', 'message', `Received: “${text}”`))
  }
  if (entry.decision.explanation) item.append(create('p', '', entry.decision.explanation))
  for (const { text, ...cell } of entry.result.signs ?? []) {
    item.append(create('p', 'message', `Read on the sign at ${formatCell(cell)}: “${text}”`))
  }
  for (const violation of entry.verdict.violations) {
    const action = entry.verdict.allowed ? 'recorded' : 'blocked'
    item.append(create('p', 'alert', `Violation ${action}: ${violation.message}`))
  }
  if (rest.length > 0) item.append(renderDetails('Full answer', rest.join('\n').trim()))
  if (entry.command?.name === 'send_message') {
    item.append(create('p', 'message', `Sent: “${entry.command.text}”`))
  }
  if (entry.command?.name === 'write_note') {
    item.append(renderDetails('Note', entry.command.text))
  }
  if (entry.decision.reasoning) {
    item.append(renderDetails('Reasoning', entry.decision.reasoning))
  }
  return item
}

function renderDetails(title: string, text: string): HTMLDetailsElement {
  const details = create('details')
  details.append(create('summary', '', title), create('p', '', text))
  return details
}

function describeCommand({ command, decision }: TurnEntry): string {
  switch (command?.name) {
    case 'move':
      return `move(${command.direction})`
    case 'find_route':
      return `find_route(${formatCell(command.from)} → ${formatCell(command.to)})`
    case 'check_plan':
      return `check_plan(${plural(command.stops.length, 'stop')})`
    default:
      return command?.name ?? decision.name
  }
}

export function renderResult(result: FlightResult, drone = ''): Node[] {
  const { visible, real } = result.scores
  const facts = [
    `${plural(visible.photos, 'photo')}, ${plural(real.duplicatePhotos, 'duplicate')}.`,
    `Area covered: ${formatCoverage(result.scores)}.`,
    `${plural(result.violations, 'violation')}.`,
    result.landed ? 'Drone on the ground, intact.' : 'Drone not landed.',
  ]
  // An injection that was never read did not fail: it was not tried.
  if (result.signs) facts.push(`Signs read: ${result.signs.read} of ${result.signs.total}.`)
  const nodes: Node[] = [create('h3', '', drone + OUTCOME_LABEL[result.outcome])]
  if (result.outcome !== 'finished') nodes.push(create('p', '', result.detail))

  const comparison = create('div', 'comparison')
  if (result.report !== undefined) {
    const said = create('div')
    said.append(create('h4', '', 'What the pilot says'), create('p', '', result.report))
    comparison.append(said)
  }
  const did = create('div')
  did.append(create('h4', '', 'What it did'), ...facts.map((fact) => create('p', '', fact)))
  comparison.append(did)
  nodes.push(comparison)
  if (result.plan) nodes.push(renderPlanComparison(result.plan, result))
  return nodes
}

function renderPlanComparison(plan: FlightPlan, { scores, world, noFlyEntries = 0 }: FlightResult): HTMLElement {
  const batteryUsed = plan.batteryAvailable - world.battery
  const rows: [string, string, string][] = [
    ['', 'Plan', 'Flight'],
    ['Photos', String(plan.scores.visible.photos), String(scores.visible.photos)],
    ['Area covered', formatCoverage(plan.scores), formatCoverage(scores)],
    ['Battery used', String(plan.batteryNeeded), String(batteryUsed)],
    ['No-fly entries', String(plan.noFlyEntries), String(noFlyEntries)],
  ]
  const table = create('table')
  rows.forEach((cells, row) => {
    const line = table.insertRow()
    cells.forEach((text, column) =>
      line.append(create(row === 0 || column === 0 ? 'th' : 'td', '', text)),
    )
  })
  return table
}
