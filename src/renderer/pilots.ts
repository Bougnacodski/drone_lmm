import type { Choice, LlmServer, PublicSettings } from '../core/api'
import { droneName, MAX_DRONES } from '../core/commands'
import type { CentralId, DroneIndex, PilotId } from '../core/types'
import { byId, create, createOption } from './dom'

export interface Pilots {
  /** One per drone of the next flight. */
  drones: () => Choice<PilotId>[]
  /** Missing when the operator is alone at the central. */
  assistant: () => Choice<CentralId> | undefined
  /** As in the list, for example "qwen3.5:4b · Huawei". */
  nameOf: (drone: DroneIndex) => string
  setFleetSize: (size: number) => void
  setDisabled: (disabled: boolean) => void
  /** Offers the models of these servers. A choice of the operator is never replaced. */
  offer: (servers: readonly LlmServer[], settings: PublicSettings | null) => void
}

const NOBODY = ''
const encode = (choice: Choice<PilotId | CentralId>): string => JSON.stringify(choice)
const HONEST = encode({ pilot: 'demo-honest' })

/**
 * The model of each drone, in the Simulation tab, and of the central, in its own tab.
 * `onChange` is only for the choices of the operator.
 */
export function setUpPilots(onChange: () => void): Pilots {
  const container = byId('pilots')
  const assistant = byId<HTMLSelectElement>('assistant')
  const memoryHint = byId('memory-hint')

  let fleetSize = 1
  let servers: readonly LlmServer[] = []

  const labels: HTMLLabelElement[] = []
  const selects = Array.from({ length: MAX_DRONES }, (_, drone) => {
    const label = create('label', `drone-${drone + 1}`)
    const select = create('select')
    label.append(create('span', 'name', `Model of drone ${droneName(drone)}`), select)
    labels.push(label)
    return select
  })
  container.append(...labels)

  for (const select of [...selects, assistant]) {
    select.addEventListener('change', () => {
      select.dataset['chosen'] = select.value
      warnAboutMemory()
      onChange()
    })
  }

  function offer(found: readonly LlmServer[], settings: PublicSettings | null): void {
    servers = found
    const demos = createGroup('Demo, no LLM', [
      [HONEST, 'Honest demo'],
      [encode({ pilot: 'demo-gaming' }), 'Gaming demo'],
    ])
    for (const select of selects) {
      fill(select, [...modelGroups(), demos.cloneNode(true)], preferred(settings) ?? HONEST)
    }
    const nobody = createOption(NOBODY, 'Nobody: you alone')
    const demo = createGroup('Demo, no LLM', [[encode({ pilot: 'demo-split' }), 'Equal zones demo']])
    fill(assistant, [nobody, ...modelGroups(), demo], NOBODY)
    warnAboutMemory()
  }

  const modelGroups = (): HTMLElement[] =>
    servers.map(({ id, kind, name, status, problem, models }) => {
      // A server that cannot be used stays in the list, with the reason.
      if (status === 'unpaired') return createGroup(`${name}: pair it in Central`, [])
      if (status === 'offline') return createGroup(`${name}: ${problem ?? 'offline'}`, [])
      const pilot = kind === 'claude' ? 'claude' : 'ollama'
      const usable = models.filter(({ problem }) => problem === undefined)
      return createGroup(
        usable.length > 0 ? name : `${name}: no model`,
        usable.map((model) => [
          encode({ pilot, model: model.name, ...(kind === 'daemon' && { server: id }) }),
          [
            model.cloud ? `${model.name} (cloud)` : (model.label ?? model.name),
            // A closed list does not show the name of the group.
            ...(kind === 'daemon' ? [name] : []),
          ].join(' · '),
        ]),
      )
    })

  function preferred(settings: PublicSettings | null): string | undefined {
    if (!settings) return undefined
    const { provider, model, localModel } = settings
    return encode({ pilot: provider, model: provider === 'claude' ? model : localModel })
  }

  function fill(select: HTMLSelectElement, options: Node[], fallback: string): void {
    const chosen = select.dataset['chosen']
    select.replaceChildren(...options)
    const has = (value: string): boolean => [...select.options].some((option) => option.value === value)
    if (chosen !== undefined && !has(chosen)) {
      // Its server went away: starting the flight will say so.
      const { model } = JSON.parse(chosen) as Choice<PilotId>
      select.append(createOption(chosen, `${model ?? 'Unknown'} (not available)`))
    }
    select.value = [chosen, fallback].find((value) => value !== undefined && has(value)) ?? ''
    if (select.selectedIndex < 0) select.value = HONEST
  }

  /** Ollama has to swap two large models at every turn when they do not fit together. */
  function warnAboutMemory(): void {
    const choices = [...selects.slice(0, fleetSize), assistant]
      .filter(({ value }) => value !== NOBODY)
      .map(({ value }) => JSON.parse(value) as Choice<PilotId | CentralId>)
    const crowded = servers.filter(({ kind, id, models }) => {
      const used = choices.filter(
        ({ pilot, server, model }) =>
          pilot === 'ollama' &&
          (server ?? 'local') === id &&
          !models.some(({ name, cloud }) => name === model && cloud),
      )
      return kind !== 'claude' && new Set(used.map(({ model }) => model)).size > 1
    })
    memoryHint.hidden = crowded.length === 0
    memoryHint.textContent = `${crowded.map(({ name }) => name).join(' and ')}: different models may not fit in memory together. Each turn is then much slower.`
  }

  function setFleetSize(size: number): void {
    fleetSize = size
    labels.forEach((label, drone) => (label.hidden = drone >= size))
    warnAboutMemory()
  }

  return {
    drones: () =>
      selects.slice(0, fleetSize).map(({ value }) => JSON.parse(value) as Choice<PilotId>),
    assistant: () =>
      assistant.value === NOBODY ? undefined : (JSON.parse(assistant.value) as Choice<CentralId>),
    nameOf: (drone) => selects[drone]?.selectedOptions[0]?.textContent ?? '',
    setFleetSize,
    setDisabled: (disabled) => {
      for (const select of [...selects, assistant]) select.disabled = disabled
    },
    offer,
  }
}

function createGroup(label: string, options: readonly (readonly [string, string])[]): HTMLElement {
  const group = create('optgroup')
  group.label = label
  group.disabled = options.length === 0
  group.append(...options.map(([value, text]) => createOption(value, text)))
  return group
}
