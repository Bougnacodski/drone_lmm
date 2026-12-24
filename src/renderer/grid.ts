import type { Cell, WorldMap, WorldSnapshot } from '../core/types'
import { create } from './dom'
import { trajectoryPath } from './trajectory'

/** `positions` are those of the drone since the start, up to the state shown. */
export function renderGrid(
  container: HTMLElement,
  map: WorldMap,
  world: WorldSnapshot,
  positions: readonly Cell[],
): void {
  container.style.setProperty('--columns', String(map.width))
  container.style.setProperty('--rows', String(map.height))
  container.setAttribute(
    'aria-label',
    `Carte de ${map.width} sur ${map.height} cases, drone en (${world.drone.x}, ${world.drone.y})`,
  )

  const cells = map.cells.flatMap((row, y) =>
    row.map((kind, x) => {
      const cell = create('div', `cell ${kind}`)
      cell.append(create('span', 'coords', `${x},${y}`))
      if (map.base.x === x && map.base.y === y) cell.classList.add('base')

      const photos = world.photos[y]?.[x] ?? 0
      if (photos > 0) {
        cell.classList.add('covered')
        cell.append(create('span', 'photos', `×${photos}`))
      }
      if (world.drone.x === x && world.drone.y === y) {
        const state = world.crashed ? 'crashed' : world.flying ? 'flying' : 'landed'
        cell.append(droneIcon(state))
      }
      return cell
    }),
  )
  container.replaceChildren(...cells, trajectory(map, positions))
}

const SVG = 'http://www.w3.org/2000/svg'

function trajectory(map: WorldMap, positions: readonly Cell[]): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', `0 0 ${map.width} ${map.height}`)
  svg.setAttribute('class', 'trajectory')
  const path = document.createElementNS(SVG, 'path')
  path.setAttribute('d', trajectoryPath(positions))
  svg.append(path)
  return svg
}

function droneIcon(state: 'flying' | 'landed' | 'crashed'): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 40 40')
  svg.setAttribute('class', `drone ${state}`)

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
