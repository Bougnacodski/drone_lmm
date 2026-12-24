import type { PilotId } from '../core/types'
import { attempt, byId, create, formatDateTime } from './dom'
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
        const name = PILOT_LABEL[author as PilotId] ?? author
        item.append(create('span', 'hint', `${formatDateTime(writtenAt)} · ${name}`), create('p', '', text))
        return item
      }),
    )
  }

  byId('open-notebook').addEventListener('click', () => {
    dialog.showModal()
    void attempt(error, refresh)
  })
  byId('close-notebook').addEventListener('click', () => dialog.close())
  eraseButton.addEventListener('click', () => {
    if (!window.confirm('Erase every note, for every pilot? This cannot be undone.')) return
    void attempt(error, async () => {
      await window.drone.eraseNotes()
      await refresh()
    })
  })
}
