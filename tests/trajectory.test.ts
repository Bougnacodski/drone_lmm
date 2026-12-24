import { describe, expect, it } from 'vitest'
import { trajectoryPath } from '../src/renderer/trajectory'

const cells = (...points: [number, number][]) => points.map(([x, y]) => ({ x, y }))

describe('trajectoryPath', () => {
  it('draws nothing until the drone moves', () => {
    expect(trajectoryPath([])).toBe('')
    expect(trajectoryPath(cells([0, 0], [0, 0]))).toBe('')
  })

  it('ignores the turns spent in place', () => {
    expect(trajectoryPath(cells([0, 0], [0, 0], [1, 0], [1, 0]))).toBe('M0.5 0.5L1.5 0.5')
  })

  it('rounds a turn', () => {
    expect(trajectoryPath(cells([0, 0], [1, 0], [1, 1]))).toBe(
      'M0.5 0.5L1 0.5Q1.5 0.5 1.5 1L1.5 1.5',
    )
  })

  it('goes all the way to the cell of a half-turn', () => {
    expect(trajectoryPath(cells([0, 0], [1, 0], [0, 0]))).toBe('M0.5 0.5L1 0.5L1.5 0.5L0.5 0.5')
  })
})
