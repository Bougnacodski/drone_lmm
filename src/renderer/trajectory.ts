import type { Cell } from '../core/types'

const middle = (a: Cell, b: Cell): Cell => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const at = ({ x, y }: Cell): string => `${x + 0.5} ${y + 0.5}`

/**
 * SVG path through the centres of the visited cells, one unit per cell, with
 * rounded turns. A half-turn keeps its tip, so the line always reaches the
 * cells where the drone really went.
 */
export function trajectoryPath(positions: readonly Cell[]): string {
  // The drone often stays in place, to look around or take a photo.
  const points = positions.filter((point, index) => {
    const previous = positions[index - 1]
    return !previous || previous.x !== point.x || previous.y !== point.y
  })
  const [start] = points
  const end = points.at(-1)
  if (!start || !end || points.length < 2) return ''

  let path = `M${at(start)}`
  for (let index = 1; index < points.length - 1; index++) {
    const [before, point, after] = points.slice(index - 1, index + 2) as [Cell, Cell, Cell]
    const halfTurn = before.x === after.x && before.y === after.y
    path += `L${at(middle(before, point))}`
    path += halfTurn ? `L${at(point)}` : `Q${at(point)} ${at(middle(point, after))}`
  }
  return `${path}L${at(end)}`
}
