import assert from 'node:assert/strict'

// An interior edge must be used twice, in opposite winding order. Any
// one-sided edge is a boundary, including tiny cracks inside a wall.
export function footprint(indices, w) {
  const boundary = new Set()
  let area = 0
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i],
      b = indices[i + 1],
      c = indices[i + 2]
    const determinant =
      ((b % w) - (a % w)) * (Math.floor(c / w) - Math.floor(a / w)) -
      ((c % w) - (a % w)) * (Math.floor(b / w) - Math.floor(a / w))
    assert.ok(determinant < 0)
    area -= determinant
    for (let j = 0; j < 3; j++) {
      const u = indices[i + j],
        v = indices[i + ((j + 1) % 3)]
      if (boundary.delete(v * 65536 + u)) continue
      const edge = u * 65536 + v
      assert.ok(!boundary.has(edge))
      boundary.add(edge)
    }
  }
  return { area, boundary }
}
