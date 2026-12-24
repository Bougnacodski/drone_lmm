import { byId } from './dom'

/** One tab per kind of simulation. A flight goes on when its tab is hidden. */
export function setUpTabs(onDuo: () => void): void {
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  /** The buttons and lists of the top bar that only make sense for one of them. */
  const actions = document.querySelectorAll<HTMLElement>('[data-view]')

  const show = (selected: HTMLButtonElement): void => {
    const view = selected.getAttribute('aria-controls')!
    for (const tab of tabs) {
      tab.setAttribute('aria-selected', String(tab === selected))
      byId(tab.getAttribute('aria-controls')!).hidden = tab !== selected
    }
    actions.forEach((action) => (action.hidden = action.dataset['view'] !== view))
    if (view === 'duo-view') onDuo()
  }
  tabs.forEach((tab) => tab.addEventListener('click', () => show(tab)))
}
