import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GATE_DB, Leveler, MAX_BOOST_DB, MAX_CUT_DB, TARGET_DB } from '../src/offscreen/leveler.js';

const RATE = 48000;
const BLOCK = 128;

/**
 * Feeds a 1 kHz sine of the given RMS level through the leveler.
 * @param {Leveler} leveler
 * @param {number} rmsDb
 * @param {number} seconds
 * @returns {number} The output's RMS over the last block, in dBFS.
 */
function play(leveler, rmsDb, seconds) {
  const amplitude = 10 ** (rmsDb / 20) * Math.SQRT2;
  const blocks = Math.round((seconds * RATE) / BLOCK);
  let sum = 0;
  for (let b = 0; b < blocks; b++) {
    const input = new Float32Array(BLOCK);
    for (let n = 0; n < BLOCK; n++) {
      input[n] = amplitude * Math.sin((2 * Math.PI * 1000 * leveler.clock++) / RATE);
    }
    const output = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
    leveler.process([input, input], output);
    if (b === blocks - 1) sum = output[0].reduce((total, x) => total + x * x, 0) / BLOCK;
  }
  return 10 * Math.log10(sum || 1e-12);
}

/** @returns {Leveler & { clock: number }} */
const create = () => Object.assign(new Leveler(RATE, BLOCK), { clock: 0 });

test('a quiet tab is brought up towards the target', () => {
  const leveler = create();
  const out = play(leveler, TARGET_DB - 8, 20);
  assert.ok(Math.abs(out - TARGET_DB) < 1, `got ${out.toFixed(2)} dB`);
});

test('a loud tab is brought down quickly', () => {
  const leveler = create();
  play(leveler, TARGET_DB, 10);
  const out = play(leveler, TARGET_DB + 10, 2);
  assert.ok(out < TARGET_DB + 3, `still ${out.toFixed(2)} dB after 2 s`);
});

test('quiet parts rise slowly, so speech pauses do not pump', () => {
  const leveler = create();
  play(leveler, TARGET_DB, 10);
  play(leveler, TARGET_DB - 10, 0.5);
  assert.ok(leveler.gainDb < 3, `gain jumped to ${leveler.gainDb.toFixed(2)} dB in 0.5 s`);
});

test('silence and room noise are never pulled up', () => {
  const leveler = create();
  play(leveler, TARGET_DB, 5);
  const before = leveler.gainDb;
  play(leveler, GATE_DB - 15, 10);
  assert.ok(Math.abs(leveler.gainDb - before) < 0.5);
});

test('the gain stays within its limits', () => {
  const quiet = create();
  play(quiet, GATE_DB + 2, 60);
  assert.ok(quiet.gainDb <= MAX_BOOST_DB + 1e-9);
  const loud = create();
  play(loud, 0, 20);
  assert.ok(loud.gainDb >= -MAX_CUT_DB - 1e-9);
});

test('the gain is ramped within each block, never stepped', () => {
  const leveler = create();
  const input = new Float32Array(BLOCK).fill(0.5);
  let previous = null;
  for (let b = 0; b < 400; b++) {
    const output = [new Float32Array(BLOCK)];
    leveler.process([input], output);
    for (const sample of output[0]) {
      if (previous !== null) assert.ok(Math.abs(sample - previous) < 0.01);
      previous = sample;
    }
  }
});
