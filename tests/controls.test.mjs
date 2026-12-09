import assert from 'node:assert/strict';
import { test } from 'node:test';
import { balanceGains } from '../src/offscreen/balance.js';
import {
  DEFAULT_SETTINGS,
  VOLUME_PRESETS,
  Volume,
  clampVolume,
  isDefault,
  toSettings,
} from '../src/shared/protocol.js';
import { UNITY_POSITION, positionToVolume, volumeToPosition } from '../src/shared/volume-scale.js';

test('the slider puts 100% in the middle and covers the whole range', () => {
  assert.equal(volumeToPosition(Volume.MIN), 0);
  assert.equal(volumeToPosition(Volume.DEFAULT), UNITY_POSITION);
  assert.equal(volumeToPosition(Volume.MAX), 1);
  assert.equal(positionToVolume(0), Volume.MIN);
  assert.equal(positionToVolume(UNITY_POSITION), Volume.DEFAULT);
  assert.equal(positionToVolume(1), Volume.MAX);
});

test('every whole percent survives a round trip through the slider', () => {
  for (let volume = Volume.MIN; volume <= Volume.MAX; volume++) {
    assert.equal(positionToVolume(volumeToPosition(volume)), volume);
  }
});

test('quick levels are valid volumes', () => {
  for (const volume of VOLUME_PRESETS) assert.equal(clampVolume(volume), volume);
  assert.ok(VOLUME_PRESETS.includes(Volume.DEFAULT));
});

test('balance only ever turns one side down', () => {
  assert.deepEqual(balanceGains(0), { left: 1, right: 1 });
  assert.deepEqual(balanceGains(-100), { left: 1, right: 0 });
  assert.deepEqual(balanceGains(100), { left: 0, right: 1 });
  assert.deepEqual(balanceGains(-25), { left: 1, right: 0.75 });
  assert.deepEqual(balanceGains(40), { left: 0.6, right: 1 });
});

test('bass boost counts as a change from the defaults', () => {
  assert.ok(isDefault(DEFAULT_SETTINGS));
  assert.ok(!isDefault({ ...DEFAULT_SETTINGS, bass: true }));
});

test('settings from an older version get bass boost off', () => {
  const older = { ...DEFAULT_SETTINGS, bass: undefined };
  assert.equal(toSettings(/** @type {any} */ (older)).bass, false);
});
