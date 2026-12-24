import { estimateCost } from '../agents/models'
import type { FlightHeader, FlightResult, Outcome, PilotId, TurnEntry } from '../core/types'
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

export function renderResult(result: FlightResult, header: FlightHeader): Node[] {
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

  if (result.usage && header.model) {
    const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = result.usage
    const total = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens
    const cost = estimateCost(header.model, result.usage)
    const price = cost === null ? '' : `, environ ${cost.toFixed(2).replace('.', ',')} $`
    nodes.push(create('p', 'hint', `${total.toLocaleString('fr-FR')} jetons${price}.`))
  }
  return nodes
}
