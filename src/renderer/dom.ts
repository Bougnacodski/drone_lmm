/** Fails loudly when the HTML and the code disagree. */
export function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id)
  if (!element) throw new Error(`Missing element #${id}`)
  return element as T
}

/** Text always goes through textContent: part of it is written by a model. */
export function create<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text) element.textContent = text
  return element
}

export function createOption(value: string, label = value): HTMLOptionElement {
  const option = create('option', '', label)
  option.value = value
  return option
}

export function createButton(text: string, onClick: () => void): HTMLButtonElement {
  const button = create('button', '', text)
  button.type = 'button'
  button.addEventListener('click', onClick)
  return button
}

export function plural(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? '' : 's'}`
}

/** Runs an action and shows its failure instead of losing it. */
export async function attempt(errorBox: HTMLElement, action: () => Promise<void>): Promise<void> {
  errorBox.textContent = ''
  try {
    await action()
  } catch (cause) {
    errorBox.textContent = errorMessage(cause)
  }
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'medium' })
}

/** Electron wraps errors from the main process in a technical prefix. */
export function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}
