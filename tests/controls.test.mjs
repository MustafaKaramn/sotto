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

test('silence reads as silence on the level meter, even after crossing JSON', async () => {
  const { SILENCE_DB, amplitudeToDecibels, nextMeterLevel } =
    await import('../src/shared/meter.js');
  assert.equal(amplitudeToDecibels(0), SILENCE_DB);
  assert.equal(amplitudeToDecibels(1), 0);
  // What a message turns -Infinity or NaN into must not light the meter.
  for (const reading of [null, undefined, NaN, -Infinity, 'x']) {
    assert.equal(nextMeterLevel(-60, reading, 1.5), -61.5);
  }
  assert.equal(JSON.parse(JSON.stringify({ peak: amplitudeToDecibels(0) })).peak, SILENCE_DB);
  // It rises at once and falls back gradually.
  assert.equal(nextMeterLevel(-30, -6, 1.5), -6);
  assert.equal(nextMeterLevel(-6, -30, 1.5), -7.5);
});

test('equalizer gains are cleaned up and presets are recognised', async () => {
  const { EQ_BANDS, EQ_PRESETS, EQ_RANGE, FLAT, isFlat, matchPreset, toGains } =
    await import('../src/shared/eq.js');
  assert.deepEqual(toGains(undefined), [...FLAT]);
  assert.deepEqual(toGains([1, 2]), [...FLAT]);
  assert.deepEqual(toGains([99, -99, 2.4, NaN, '3']), [EQ_RANGE, -EQ_RANGE, 2, 0, 0]);
  assert.ok(isFlat(FLAT));
  for (const [id, gains] of Object.entries(EQ_PRESETS)) {
    assert.equal(gains.length, EQ_BANDS.length);
    assert.equal(matchPreset([...gains]), id);
  }
  assert.equal(matchPreset([1, 0, 0, 0, 0]), null);
  // Old settings without an equalizer still read as defaults.
  assert.ok(isDefault({ ...DEFAULT_SETTINGS, eq: undefined }));
  assert.deepEqual(toSettings({ ...DEFAULT_SETTINGS, eq: undefined }).eq, [...FLAT]);
});

test('auto level and focus mode count as changes, and default to off', () => {
  assert.ok(!isDefault({ ...DEFAULT_SETTINGS, level: true }));
  assert.ok(!isDefault({ ...DEFAULT_SETTINGS, duck: true }));
  const older = /** @type {any} */ ({ ...DEFAULT_SETTINGS, level: undefined, duck: undefined });
  assert.ok(isDefault(older));
  assert.equal(toSettings(older).level, false);
  assert.equal(toSettings(older).duck, false);
});
