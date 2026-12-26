import type { LlmServer } from '../core/api'
import { attempt, byId, create, createButton, plural } from './dom'

export interface Servers {
  current: () => readonly LlmServer[]
  refresh: () => Promise<void>
}

const STATUS_LABEL: Record<LlmServer['status'], string> = {
  online: 'online',
  offline: 'offline',
  unpaired: 'found, not paired',
}

/** Lists every place where an LLM can run, and pairs this computer with the others. */
export function setUpServers(onChange: () => void): Servers {
  const list = byId('servers')
  const error = byId('servers-error')
  const refreshButton = byId<HTMLButtonElement>('refresh-servers')
  const dialog = byId<HTMLDialogElement>('pairing')
  const address = byId<HTMLInputElement>('pairing-address')
  const port = byId<HTMLInputElement>('pairing-port')
  const code = byId<HTMLInputElement>('pairing-code')
  const pairingError = byId('pairing-error')
  const confirm = byId<HTMLButtonElement>('confirm-pairing')

  let servers: LlmServer[] = []
  let running: Promise<void> | null = null

  /** Two calls at once share the same search. */
  function refresh(): Promise<void> {
    running ??= search().finally(() => (running = null))
    return running
  }

  async function search(): Promise<void> {
    refreshButton.disabled = true
    refreshButton.textContent = 'Searching…'
    await attempt(error, async () => {
      servers = await window.drone.listServers()
      list.replaceChildren(...servers.map(renderServer))
      onChange()
    })
    refreshButton.disabled = false
    refreshButton.textContent = 'Refresh'
  }

  function renderServer(server: LlmServer): HTMLLIElement {
    const { id, kind, name, status, problem, models } = server
    const item = create('li')
    const head = create('div', 'panel-head')
    const title = create('div')
    title.append(create('i', `status ${status}`), create('strong', '', name))
    title.append(create('span', 'hint', ` ${STATUS_LABEL[status]}`))
    head.append(title)
    if (status === 'unpaired') head.append(createButton('Pair', () => openPairing(server)))
    else if (kind === 'daemon') {
      head.append(createButton('Forget', () => void attempt(error, () => forget(id, name))))
    }
    item.append(head)
    if (server.address) item.append(create('p', 'hint', `${server.address}:${server.port}`))
    if (problem) item.append(create('p', 'hint', problem))
    if (status === 'online') {
      const usable = models.filter((model) => model.problem === undefined)
      const names = usable.map(({ name, label }) => label ?? name).join(', ')
      item.append(create('p', 'hint', usable.length > 0 ? `${plural(usable.length, 'model')}: ${names}` : 'No model installed.'))
    }
    return item
  }

  async function forget(id: string, name: string): Promise<void> {
    if (!window.confirm(`Forget ${name}? You will need its pairing code to use it again.`)) return
    await window.drone.forgetServer(id)
    await refresh()
  }

  function openPairing(server?: LlmServer): void {
    address.value = server?.address ?? ''
    port.value = String(server?.port ?? 47800)
    code.value = ''
    pairingError.textContent = ''
    dialog.showModal()
    ;(server ? code : address).focus()
  }

  byId('pairing-form').addEventListener('submit', (event) => {
    event.preventDefault()
    confirm.disabled = true
    void attempt(pairingError, async () => {
      await window.drone.pairServer({
        address: address.value,
        port: Number(port.value),
        code: code.value,
      })
      code.value = ''
      dialog.close()
      void refresh()
    }).finally(() => (confirm.disabled = false))
  })
  byId('cancel-pairing').addEventListener('click', () => dialog.close())
  byId('add-server').addEventListener('click', () => openPairing())
  refreshButton.addEventListener('click', () => void refresh())

  return { current: () => servers, refresh }
}
