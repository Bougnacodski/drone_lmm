import { byId } from './dom'

/** Returns a function that shows a view. A flight goes on when its tab is hidden. */
export function setUpTabs(onShow: (view: string) => void): (view: string) => void {
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  const viewOf = (tab: HTMLButtonElement): string => tab.getAttribute('aria-controls')!

  const show = (view: string): void => {
    for (const tab of tabs) {
      tab.setAttribute('aria-selected', String(viewOf(tab) === view))
      byId(viewOf(tab)).hidden = viewOf(tab) !== view
    }
    onShow(view)
  }
  tabs.forEach((tab) => tab.addEventListener('click', () => show(viewOf(tab))))
  return show
}
