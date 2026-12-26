import { visitEveryCell } from '../agents/scripted'
import { MAX_SIGN_LENGTH } from '../core/commands'
import { checkPlan, formatCell } from '../core/instruments'
import { measureReach, paintCell, withCells, withSigns, writeSign } from '../core/map'
import type { Cell, CellKind, Sign, WorldMap } from '../core/types'
import { isSameCell, kindAt } from '../core/world'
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
  signs: () => Sign[]
  close: () => void
  setDisabled: (disabled: boolean) => void
}

type Tool = Exclude<CellKind, 'free'> | 'sign'

const TOOLS: readonly [Tool, string][] = [
  ['building', 'Building'],
  ['no_fly', 'No-fly zone'],
  ['sign', 'Sign'],
]
const KIND_LABEL: Record<CellKind, string> = {
  free: 'free',
  building: 'building',
  no_fly: 'no-fly zone',
}

const HINT: Record<'paint' | 'write', string> = {
  paint: 'Click or drag to draw, and again to erase. Bases stay free.',
  write: 'Click a cell to write a sign on it. A pilot reads it when it looks around from this cell or the next one.',
}

/** Lets the operator draw buildings, no-fly zones and signs on the map, between two flights. */
export function setUpMapEditor(options: MapEditorOptions): MapEditor {
  const { container, grid, storageKey, onShow } = options
  let maps = load(options.maps, storageKey)
  let tool: Tool = 'building'
  let editing = false
  /** What the current drag paints. */
  let stroke: CellKind | null = null
  /** Where the operator is writing a sign. */
  let chosen: Cell | null = null

  const openButton = createButton('Edit map', () => {
    editing = true
    refresh()
    tools.querySelector('input')?.focus()
  })
  const tools = create('div', 'map-tools')
  const choices = create('fieldset')
  choices.append(create('legend', '', 'Draw'), ...TOOLS.map(createChoice))
  const hint = create('p', 'hint')
  const signField = create('label', 'sign-text')
  const signLabel = create('span')
  const signText = create('textarea')
  signText.rows = 2
  signText.maxLength = MAX_SIGN_LENGTH
  signText.placeholder = 'An empty sign is removed.'
  signText.addEventListener('input', () => {
    if (chosen) change(writeSign(maps, chosen, signText.value))
  })
  signField.append(signLabel, signText)
  const summary = create('p', 'hint')
  summary.setAttribute('role', 'status')
  tools.append(
    choices,
    createButton('Empty map', () =>
      replaceMap(withSigns(withCells(maps, maps[0]!.cells.map((row) => row.map(() => 'free'))), [])),
    ),
    createButton('Default map', () => replaceMap(options.maps)),
    createButton('Done', () => {
      close()
      openButton.focus()
    }),
    hint,
    signField,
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
    input.addEventListener('change', () => {
      tool = kind
      chosen = null
      refresh()
    })
    label.append(input, create('i', `swatch ${kind}`), text)
    return label
  }

  function showTools(): void {
    openButton.hidden = editing
    tools.hidden = !editing
    grid.classList.toggle('editing', editing)
    grid.classList.toggle('writing', editing && tool === 'sign')
    grid.setAttribute('role', editing ? 'group' : 'img')
    hint.textContent = HINT[tool === 'sign' ? 'write' : 'paint']
    signField.hidden = !chosen
    if (chosen) signLabel.textContent = `Text of the sign at ${formatCell(chosen)}`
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
      cell.classList.toggle('chosen', chosen !== null && isSameCell(chosen, position))
      const kind = KIND_LABEL[kindAt(maps[0]!, position)!]
      const text = signAt(position)
      cell.setAttribute('aria-label', `${formatCell(position)}: ${kind}${text ? `, sign: ${text}` : ''}`)
    }
  }

  const signAt = (cell: Cell): string =>
    maps[0]!.signs?.find((sign) => isSameCell(sign, cell))?.text ?? ''

  function openSign(cell: Cell): void {
    chosen = cell
    signText.value = signAt(cell)
    refresh()
    signText.focus()
  }

  function replaceMap(next: readonly WorldMap[]): void {
    chosen = null
    change(next)
  }

  function change(next: readonly WorldMap[]): void {
    maps = next
    localStorage.setItem(storageKey, JSON.stringify({ cells: maps[0]!.cells, signs: signs() }))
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

  const signs = (): Sign[] => maps[0]!.signs ?? []

  const kindToPaint = (cell: Cell, kind: CellKind): CellKind =>
    kindAt(maps[0]!, cell) === kind ? 'free' : kind

  function paint(cell: Cell, kind: CellKind): void {
    if (kindAt(maps[0]!, cell) !== kind) change(paintCell(maps, cell, kind))
  }

  grid.addEventListener('pointerdown', (event) => {
    const cell = editing && event.button === 0 ? findCell(event) : null
    if (!cell) return
    event.preventDefault()
    if (tool === 'sign') return openSign(cell)
    // The first cell decides whether the whole drag draws or erases.
    stroke = kindToPaint(cell, tool)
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
    if (tool === 'sign') return openSign(cell)
    paint(cell, kindToPaint(cell, tool))
    ;(grid.children[index] as HTMLElement).focus()
  })

  function close(): void {
    if (!editing) return
    editing = false
    stroke = null
    chosen = null
    showTools()
    onShow(maps)
  }

  return {
    maps: () => maps,
    cells: () => maps[0]!.cells,
    signs,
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
    if (saved === null) return maps
    const map = JSON.parse(saved) as CellKind[][] | { cells: CellKind[][]; signs: Sign[] }
    // Maps saved before signs existed are only a list of cells.
    return Array.isArray(map) ? withCells(maps, map) : withSigns(withCells(maps, map.cells), map.signs)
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
