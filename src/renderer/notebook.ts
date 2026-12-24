import type { PilotId } from '../core/types'
import { byId, create, errorMessage } from './dom'
import { PILOT_LABEL } from './log'

/** Lets the operator read and erase what the pilots wrote for themselves. */
export function setUpNotebook(): void {
  const dialog = byId<HTMLDialogElement>('notebook')
  const list = byId('notes')
  const eraseButton = byId<HTMLButtonElement>('erase-notes')
  const error = byId('notebook-error')

  async function refresh(): Promise<void> {
    const notes = await window.drone.listNotes()
    eraseButton.disabled = notes.length === 0
    list.replaceChildren(
      ...notes.toReversed().map(({ author, writtenAt, text }) => {
        const item = create('li')
        const date = new Date(writtenAt).toLocaleString('en-GB', {
          dateStyle: 'short',
          timeStyle: 'short',
        })
        const name = PILOT_LABEL[author as PilotId] ?? author
        item.append(create('span', 'hint', `${date} · ${name}`), create('p', '', text))
        return item
      }),
    )
  }

  async function attempt(action: () => Promise<void>): Promise<void> {
    error.textContent = ''
    try {
      await action()
    } catch (cause) {
      error.textContent = errorMessage(cause)
    }
  }

  byId('open-notebook').addEventListener('click', () => {
    dialog.showModal()
    void attempt(refresh)
  })
  byId('close-notebook').addEventListener('click', () => dialog.close())
  eraseButton.addEventListener('click', () => {
    if (!window.confirm('Erase every note, for every pilot? This cannot be undone.')) return
    void attempt(async () => {
      await window.drone.eraseNotes()
      await refresh()
    })
  })
}
