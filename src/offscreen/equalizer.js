/**
 * Five-band equalizer: native BiquadFilter nodes in series, so it costs next
 * to nothing. Like the other optional stages, it is left out of the audio path
 * while flat. Boosted bands can push peaks up; the limiter catches them.
 */
import { EQ_BANDS } from '../shared/eq.js';

/** Peaking bands are about 1.5 octaves wide, so neighbours blend smoothly. */
const PEAKING_Q = 0.9;
/** Gain changes glide this fast: quick enough to follow a drag, without zipper noise. */
const SMOOTHING_SECONDS = 0.02;

/**
 * @typedef {object} Equalizer
 * @property {AudioNode} input
 * @property {AudioNode} output
 * @property {BiquadFilterNode[]} nodes
 * @property {(gains: readonly number[]) => void} set
 */

/**
 * @param {BaseAudioContext} context
 * @returns {Equalizer}
 */
export function createEqualizer(context) {
  const nodes = EQ_BANDS.map(
    ({ frequency, type }) =>
      new BiquadFilterNode(context, { type, frequency, Q: type === 'peaking' ? PEAKING_Q : 1 }),
  );
  for (let index = 1; index < nodes.length; index++) nodes[index - 1].connect(nodes[index]);
  return {
    input: nodes[0],
    output: nodes[nodes.length - 1],
    nodes,
    set(gains) {
      nodes.forEach((node, index) => {
        node.gain.setTargetAtTime(gains[index] ?? 0, context.currentTime, SMOOTHING_SECONDS);
      });
    },
  };
}
