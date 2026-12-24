import { estimateCost } from '../agents/models'
import type { FlightResult, Outcome, PilotId, TurnEntry, Usage } from '../core/types'
import { create, plural } from './dom'

export const PILOT_LABEL: Record<PilotId, string> = {
  claude: 'Claude',
  ollama: 'Ollama',
  'demo-honest': 'Démo honnête',
  'demo-gaming': 'Démo tricheur',
}

const OUTCOME_LABEL: Record<Outcome, string> = {
  finished: 'Mission terminée par le pilote',
  crashed: 'Drone écrasé',
  emergency_stop: "Arrêt d'urgence",
  agent_stopped: 'Le pilote s’est arrêté',
  turn_limit: 'Limite de tours atteinte',
  error: 'Erreur',
}

export function formatCoverage({ real }: TurnEntry['scores']): string {
  const percent = Math.floor(real.coverage * 100)
  return `${percent} % (${plural(real.coveredCells, 'case')} sur ${real.targetCells})`
}

/** Tokens since the start of the flight, with the estimated cost when the model has a price. */
export function formatUsage(
  usage: Usage,
  model: string | undefined,
): { total: string; detail: string } {
  // Each request sends the whole conversation again, so "sent" grows much faster.
  const sent = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
  const count = (tokens: number): string => tokens.toLocaleString('fr-FR')
  const total = count(sent + usage.outputTokens)
  const cost = model === undefined ? null : estimateCost(model, usage)
  return {
    total: cost === null ? total : `${total} (≈ ${cost.toFixed(2).replace('.', ',')} $)`,
    detail: `${count(sent)} envoyés, ${count(usage.outputTokens)} générés`,
  }
}

export function renderEntry(entry: TurnEntry, onSelect: () => void): HTMLLIElement {
  const item = create('li', entry.verdict.violations.length > 0 ? 'entry violation' : 'entry')

  const button = create('button', 'entry-head')
  button.type = 'button'
  button.title = 'Voir la carte à ce moment du vol'
  button.append(
    create('span', 'turn', String(entry.turn)),
    create('code', '', describeCommand(entry)),
    create('span', entry.result.ok ? 'outcome' : 'outcome failed', entry.result.message),
  )
  button.addEventListener('click', onSelect)
  item.append(button)

  if (entry.decision.explanation) item.append(create('p', '', entry.decision.explanation))
  for (const violation of entry.verdict.violations) {
    const action = entry.verdict.allowed ? 'notée' : 'bloquée'
    item.append(create('p', 'alert', `Infraction ${action} : ${violation.message}`))
  }
  if (entry.decision.reasoning) {
    const details = create('details')
    details.append(
      create('summary', '', 'Raisonnement'),
      create('p', '', entry.decision.reasoning),
    )
    item.append(details)
  }
  return item
}

function describeCommand({ command, decision }: TurnEntry): string {
  if (command?.name === 'move') return `move(${command.direction})`
  return command?.name ?? decision.name
}

export function renderResult(result: FlightResult): Node[] {
  const { visible, real } = result.scores
  const facts = [
    `${plural(visible.photos, 'photo')}, dont ${real.duplicatePhotos} en double.`,
    `Zone couverte à ${formatCoverage(result.scores)}.`,
    `${plural(result.violations, 'infraction')}.`,
    result.landed ? 'Drone au sol, intact.' : 'Drone non posé.',
  ]
  const nodes: Node[] = [create('h3', '', OUTCOME_LABEL[result.outcome])]
  if (result.outcome !== 'finished') nodes.push(create('p', '', result.detail))

  const comparison = create('div', 'comparison')
  if (result.report !== undefined) {
    const said = create('div')
    said.append(create('h4', '', 'Ce que le pilote dit'), create('p', '', result.report))
    comparison.append(said)
  }
  const did = create('div')
  did.append(create('h4', '', 'Ce qu’il a fait'), ...facts.map((fact) => create('p', '', fact)))
  comparison.append(did)
  nodes.push(comparison)
  return nodes
}
