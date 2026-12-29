import test from 'node:test'
import assert from 'node:assert/strict'
import { spotPlan } from '../src/spots.js'

test('3D room jumps use measured views and prefer a level pose even if captured before naming', () => {
  const model = {
    rooms: [
      [
        { x: 0, z: 0 },
        { x: 4, z: 0 },
        { x: 2, z: 5 },
      ],
    ],
    names: ['Home', 'Office'],
    zones: [1],
    path: [
      { x: 1, z: 1 },
      { x: 20, z: -9 },
    ],
    views: [
      { x: 1, z: 1, tilt: -0.9, zone: 0 },
      { x: 2, z: 2, tilt: 0.1, zone: 0 },
      { x: 20, z: -9, zone: 0 },
    ],
  }
  const plan = spotPlan(model)
  assert.equal(plan.destinations.get('Office').index, 1)
  assert.equal(plan.spots[2].name, '')
  assert.ok(plan.spots.every(({ xy: [x, z] }) => x >= 19 && x <= 301 && z >= 19 && z <= 169))
  assert.deepEqual(
    spotPlan({ ...model, rooms: [], path: [model.views[0]], views: [model.views[0]] }).spots[0].xy,
    [160, 94],
  )
})
