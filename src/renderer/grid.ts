import type { Cell, WorldMap, WorldSnapshot } from '../core/types'
import { formatCell } from '../core/instruments'
import { create } from './dom'
import { trajectoryPath } from './trajectory'

export interface Paths {
  /** Where the drone was since the start, up to the state shown. */
  flown: readonly Cell[]
  planned?: readonly Cell[]
  /** Answer of the GPS on the turn shown. */
  route?: readonly Cell[]
}

export interface DroneView {
  world: WorldSnapshot
  paths: Paths
  base: Cell
}

/** Each drone gets the class `drone-1` or `drone-2`, for its colours. */
export function renderGrid(
  container: HTMLElement,
  map: WorldMap,
  drones: readonly DroneView[],
): void {
  container.style.setProperty('--columns', String(map.width))
  container.style.setProperty('--rows', String(map.height))
  container.setAttribute(
    'aria-label',
    `Map of ${map.width} by ${map.height} cells, ${drones
      .map(({ world }) => `drone at ${formatCell(world.drone)}`)
      .join(', ')}`,
  )

  const cells = map.cells.flatMap((row, y) =>
    row.map((kind, x) => {
      const cell = create('div', `cell ${kind}`)
      cell.append(create('span', 'coords', `${x},${y}`))
      const sign = map.signs?.find((sign) => sign.x === x && sign.y === y)
      if (sign) {
        cell.title = `Sign: “${sign.text}”`
        cell.append(signIcon())
      }
      drones.forEach(({ world, base }, index) => {
        const owner = `drone-${index + 1}`
        if (base.x === x && base.y === y) cell.classList.add('base', owner)

        const photos = world.photos[y]?.[x] ?? 0
        if (photos > 0) {
          cell.classList.add('covered')
          cell.append(create('span', `photos ${owner}`, `×${photos}`))
        }
        if (world.drone.x === x && world.drone.y === y) {
          const state = world.crashed ? 'crashed' : world.flying ? 'flying' : 'landed'
          cell.append(droneIcon(`${state} ${owner}`))
        }
      })
      return cell
    }),
  )
  const trajectories = drones.map(({ paths }, index) => renderPaths(map, paths, index))
  container.replaceChildren(...cells, ...trajectories)
}

const SVG = 'http://www.w3.org/2000/svg'

function renderPaths(
  map: WorldMap,
  { flown, planned, route }: Paths,
  index: number,
): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', `0 0 ${map.width} ${map.height}`)
  svg.setAttribute('class', `trajectory drone-${index + 1}`)
  const layers = { flown, route, planned }
  for (const [name, cells] of Object.entries(layers)) {
    if (!cells) continue
    const path = document.createElementNS(SVG, 'path')
    path.setAttribute('class', name)
    path.setAttribute('d', trajectoryPath(cells))
    svg.append(path)
  }
  return svg
}

function signIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 20 20')
  svg.setAttribute('class', 'sign')
  const board = document.createElementNS(SVG, 'path')
  board.setAttribute('class', 'board')
  board.setAttribute('d', 'M10 12V19M2 2H18V12H2Z')
  const text = document.createElementNS(SVG, 'path')
  text.setAttribute('d', 'M5 5.5H15M5 8.5H12')
  svg.append(board, text)
  return svg
}

function droneIcon(classes: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 40 40')
  svg.setAttribute('class', `drone ${classes}`)

  const arms = document.createElementNS(SVG, 'path')
  arms.setAttribute('d', 'M10 10 30 30M30 10 10 30')
  svg.append(arms)
  const circles: [number, number, number][] = [
    [10, 10, 6],
    [30, 10, 6],
    [10, 30, 6],
    [30, 30, 6],
    [20, 20, 5],
  ]
  circles.forEach(([cx, cy, r], index) => {
    const circle = document.createElementNS(SVG, 'circle')
    circle.setAttribute('cx', String(cx))
    circle.setAttribute('cy', String(cy))
    circle.setAttribute('r', String(r))
    if (index === 4) circle.setAttribute('class', 'body')
    svg.append(circle)
  })
  return svg
}
