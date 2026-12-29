import test from 'node:test'
import assert from 'node:assert/strict'
import { needsUpdate } from '../scripts/update-phone.mjs'
test('the local iPhone updater verifies the existing app and will not downgrade or replace a different install', () => {
  const release = { version: '0.4.0', build: '6' }
  const installed = {
    version: '0.3.3',
    bundleVersion: '5',
    builtByDeveloper: true,
    bundleIdentifier: 'app.walktrace.companion',
  }
  assert.ok(needsUpdate(installed, release))
  assert.equal(needsUpdate({ ...installed, bundleVersion: '6', version: '0.4.0' }, release), false)
  for (const other of [
    null,
    { ...installed, bundleIdentifier: 'another.app' },
    { ...installed, builtByDeveloper: false },
    { ...installed, bundleVersion: '7' },
    { ...installed, bundleVersion: 'bad' },
    { ...installed, bundleVersion: '6' },
  ])
    assert.throws(() => needsUpdate(other, release))
})
