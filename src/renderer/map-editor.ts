import { visitEveryCell } from '../agents/scripted'
import { checkPlan, formatCell } from '../core/instruments'
import { measureReach, paintCell, withCells } from '../core/map'
import type { Cell, CellKind, WorldMap } from '../core/types'
import { kindAt } from '../core/world'
import { create, plural } from './dom'

export interface MapEditorOptions {
  /** Holds the button, then the tools. */
  container: HTMLElement
  grid: HTMLElement
  /** The original maps: the same cells, with one base per drone. */
  maps: readonly WorldMap[]
  /** Where the map is kept from one launch to the next. */
  storageKey: string
  /** Draws the map of the next flight, before take-off. */
  onShow: (maps: readonly WorldMap[]) => void
}

export interface MapEditor {
  /** For the next flight. A past flight keeps its own map. */
  maps: () => readonly WorldMap[]
  cells: () => CellKind[][]
  close: () => void
  setDisabled: (disabled: boolean) => void
}

type Tool = Exclude<CellKind, 'free'>

const TOOLS: readonly [Tool, string][] = [
  ['building', 'Building'],
  ['no_fly', 'No-fly zone'],
]
const KIND_LABEL: Record<CellKind, string> = {
  free: 'free',
  building: 'building',
  no_fly: 'no-fly zone',
}

/** Lets the operator draw buildings and no-fly zones on the map, between two flights. */
export function setUpMapEditor(options: MapEditorOptions): MapEditor {
  const { container, grid, storageKey, onShow } = options
  let maps = load(options.maps, storageKey)
  let tool: Tool = 'building'
  let editing = false
  /** What the current drag paints. */
  let stroke: CellKind | null = null

  const openButton = createButton('Edit map', () => {
    editing = true
    refresh()
    tools.querySelector('input')?.focus()
  })
  const tools = create('div', 'map-tools')
  const choices = create('fieldset')
  choices.append(create('legend', '', 'Draw'), ...TOOLS.map(createChoice))
  const summary = create('p', 'hint')
  summary.setAttribute('role', 'status')
  tools.append(
    choices,
    createButton('Empty map', () =>
      change(withCells(maps, maps[0]!.cells.map((row) => row.map(() => 'free')))),
    ),
    createButton('Default map', () => change(options.maps)),
    createButton('Done', () => {
      close()
      openButton.focus()
    }),
    create('p', 'hint', 'Click or drag to draw, and again to erase. Bases stay free.'),
    summary,
  )
  container.append(openButton, tools)
  showTools()

  function createChoice([kind, text]: readonly [Tool, string]): HTMLLabelElement {
    const label = create('label')
    const input = create('input')
    input.type = 'radio'
    input.name = `${storageKey}-tool`
    input.checked = kind === tool
    input.addEventListener('change', () => (tool = kind))
    label.append(input, create('i', `swatch ${kind}`), text)
    return label
  }

  function showTools(): void {
    openButton.hidden = editing
    tools.hidden = !editing
    grid.classList.toggle('editing', editing)
    grid.setAttribute('role', editing ? 'group' : 'img')
  }

  /** Draws everything again, so the cells of the grid are new elements. */
  function refresh(): void {
    showTools()
    onShow(maps)
    summary.textContent = describe(maps)
    for (const cell of grid.querySelectorAll<HTMLElement>('.cell')) {
      const position = locate(cell)
      cell.tabIndex = 0
      cell.setAttribute('role', 'button')
      cell.setAttribute('aria-label', `${formatCell(position)}: ${KIND_LABEL[kindAt(maps[0]!, position)!]}`)
    }
  }

  function change(next: readonly WorldMap[]): void {
    maps = next
    localStorage.setItem(storageKey, JSON.stringify(maps[0]!.cells))
    refresh()
  }

  /** The cells are the first children of the grid, row by row. */
  function locate(cell: Element): Cell {
    const index = [...grid.children].indexOf(cell)
    const { width } = maps[0]!
    return { x: index % width, y: Math.floor(index / width) }
  }

  function findCell({ clientX, clientY }: PointerEvent): Cell | null {
    const cell = document.elementFromPoint(clientX, clientY)?.closest('.cell')
    return cell && grid.contains(cell) ? locate(cell) : null
  }

  const kindToPaint = (cell: Cell): CellKind => (kindAt(maps[0]!, cell) === tool ? 'free' : tool)

  function paint(cell: Cell, kind: CellKind): void {
    if (kindAt(maps[0]!, cell) !== kind) change(paintCell(maps, cell, kind))
  }

  grid.addEventListener('pointerdown', (event) => {
    const cell = editing && event.button === 0 ? findCell(event) : null
    if (!cell) return
    event.preventDefault()
    // The first cell decides whether the whole drag draws or erases.
    stroke = kindToPaint(cell)
    paint(cell, stroke)
  })
  window.addEventListener('pointermove', (event) => {
    const cell = stroke ? findCell(event) : null
    if (cell && stroke) paint(cell, stroke)
  })
  for (const type of ['pointerup', 'pointercancel'] as const) {
    window.addEventListener(type, () => (stroke = null))
  }
  grid.addEventListener('keydown', (event) => {
    if (!editing || (event.key !== 'Enter' && event.key !== ' ')) return
    const element = (event.target as Element).closest('.cell')
    if (!element) return
    event.preventDefault()
    const index = [...grid.children].indexOf(element)
    const cell = locate(element)
    paint(cell, kindToPaint(cell))
    ;(grid.children[index] as HTMLElement).focus()
  })

  function close(): void {
    if (!editing) return
    editing = false
    stroke = null
    showTools()
    onShow(maps)
  }

  return {
    maps: () => maps,
    cells: () => maps[0]!.cells,
    close,
    setDisabled: (disabled) => {
      if (disabled) close()
      openButton.disabled = disabled
    },
  }
}

/** What the operator should know before blaming the pilot for an incomplete mission. */
function describe(maps: readonly WorldMap[]): string {
  const { freeCells, outOfReach, behindNoFly } = measureReach(maps)
  const parts = [`${plural(freeCells, 'cell')} to photograph.`]
  if (outOfReach > 0) parts.push(`Out of reach: ${outOfReach}.`)
  if (behindNoFly > 0) parts.push(`Only reachable through the no-fly zone: ${behindNoFly}.`)

  const [map] = maps
  if (map && maps.length === 1) {
    const { plan } = checkPlan(map, map.base, map.maxBattery, visitEveryCell(map))
    if (plan && plan.batteryNeeded > map.maxBattery) {
      parts.push('The battery may be too small to photograph them all.')
    }
  }
  return parts.join(' ')
}

/** The default map replaces a saved one that this version cannot use. */
function load(maps: readonly WorldMap[], storageKey: string): readonly WorldMap[] {
  try {
    const saved = localStorage.getItem(storageKey)
    return saved === null ? maps : withCells(maps, JSON.parse(saved) as CellKind[][])
  } catch {
    return maps
  }
}

function createButton(text: string, onClick: () => void): HTMLButtonElement {
  const button = create('button', '', text)
  button.type = 'button'
  button.addEventListener('click', onClick)
  return button
}
