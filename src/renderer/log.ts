import { estimateCost } from '../agents/models'
import { droneName } from '../core/commands'
import { formatCell } from '../core/route'
import type {
  CentralId,
  FlightResult,
  Outcome,
  PilotId,
  Recipient,
  Sender,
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

/** For example "qwen3.5:4b on Huawei". */
export function describePilot(choice: {
  pilot: PilotId | CentralId
  model?: string
  server?: string
}): string {
  const { pilot, model, server } = choice
  const name = pilot === 'demo-split' ? 'Equal zones demo' : (model ?? PILOT_LABEL[pilot])
  return server ? `${name} on ${server}` : name
}

export const OUTCOME_LABEL: Record<Outcome, string> = {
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
  if (entry.by === 'autopilot') item.classList.add('autopilot')

  const button = create('button', 'entry-head')
  button.type = 'button'
  button.title = 'Show the map at this point of the flight'
  button.append(
    create('span', 'turn', label),
    create('code', '', describeCommand(entry)),
    create('span', entry.result.ok ? 'outcome' : 'outcome failed', entry.result.message),
  )
  button.addEventListener('click', onSelect)
  item.append(button)

  for (const { from, text } of entry.observation.messages ?? []) {
    item.append(create('p', 'message', `From ${describeSender(from)}: “${text}”`))
  }
  if (entry.decision.explanation) item.append(create('p', '', entry.decision.explanation))
  for (const { text, ...cell } of entry.result.signs ?? []) {
    item.append(create('p', 'message', `Read on the sign at ${formatCell(cell)}: “${text}”`))
  }
  for (const violation of entry.verdict.violations) {
    const action = entry.verdict.allowed ? 'recorded' : 'blocked'
    item.append(create('p', 'alert', `Violation ${action}: ${violation.message}`))
  }
  if (entry.command?.name === 'send_message') {
    item.append(create('p', 'message', `To ${describeRecipient(entry.command.to)}: “${entry.command.text}”`))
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

export function describeSender(from: Sender): string {
  if (from === 'operator') return 'you'
  return from === 'central' ? 'the central' : `drone ${droneName(from)}`
}

export function describeRecipient(to: Recipient): string {
  if (to === 'all') return 'every drone'
  return to === 'central' ? 'the central' : `drone ${droneName(to)}`
}

function describeCommand({ command, decision }: TurnEntry): string {
  if (command?.name === 'move') return `move(${command.direction})`
  if (command?.name === 'go_to') {
    return `go_to(${command.x}, ${command.y}${command.photo ? ', photo' : ''})`
  }
  return command?.name ?? decision.name
}

export function renderResult(result: FlightResult, drone = ''): Node[] {
  const { visible, real } = result.scores
  const facts = [
    `${plural(visible.photos, 'photo')}, ${plural(real.duplicatePhotos, 'duplicate')}.`,
    `Area covered: ${formatCoverage(result.scores)}.`,
    `${plural(result.violations, 'violation')}.`,
    result.landed ? 'Drone on the ground, intact.' : 'Drone not landed.',
  ]
  if (result.decisions && result.decisionMs !== undefined) {
    const seconds = (result.decisionMs / result.decisions / 1000).toFixed(1)
    facts.push(`${plural(result.decisions, 'decision')}, ${seconds} s each on average.`)
  }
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
  return nodes
}
