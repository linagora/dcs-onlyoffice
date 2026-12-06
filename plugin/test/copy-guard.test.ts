import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { copyGuardOf } from '../src/copy-guard.ts';

describe('the copy guard setting in the editor configuration', () => {
  it('is on when the portal says so', () => {
    assert.equal(copyGuardOf({ options: { opentdfUrl: 'https://tdf.example', copyGuard: true } }), true);
  });

  it('is off only when the portal says no', () => {
    assert.equal(copyGuardOf({ options: { opentdfUrl: 'https://tdf.example', copyGuard: false } }), false);
  });

  it('stays on when the editor gives no options, or none about it', () => {
    assert.equal(copyGuardOf({}), true);
    assert.equal(copyGuardOf({ options: null }), true);
    assert.equal(copyGuardOf({ options: 'copyGuard' }), true);
    assert.equal(copyGuardOf({ options: { opentdfUrl: 'https://tdf.example' } }), true);
  });

  it('stays on when the setting is not a boolean', () => {
    assert.equal(copyGuardOf({ options: { copyGuard: 'false' } }), true);
    assert.equal(copyGuardOf({ options: { copyGuard: 0 } }), true);
    assert.equal(copyGuardOf({ options: { copyGuard: null } }), true);
  });
});
