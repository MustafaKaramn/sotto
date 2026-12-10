/**
 * Automatic level: a slow gain rider that keeps a tab near one loudness, so
 * a quiet scene comes up, a loud advert goes down, and the volume slider
 * keeps meaning the same thing. It sits before the volume, so it never
 * fights the user: it evens out the tab, then the slider sets how loud.
 *
 *   1. detector   x[n] = (left + right) / 2, high-passed at 150 Hz so bass
 *                 alone does not count as loud (a rough loudness weighting)
 *   2. level      p[n] = mean square of x over about 0.4 s (one-pole); a
 *                 faster copy over 50 ms decides what counts as silence
 *   3. target     t = clamp(TARGET - dB(p), -MAX_CUT, MAX_BOOST), per block
 *   4. gain       moves to t quickly when it has to come down (attack) and
 *                 slowly when it may go up (release), so loud starts are
 *                 caught and quiet passages rise without pumping
 *   5. gate       while the fast level is below GATE dB, neither the level
 *                 nor the gain moves: silence and room noise between
 *                 sentences are never pulled up, and speech that resumes is
 *                 judged by how loud it was, not by the pause
 *
 * The gain is set once per block and ramped linearly across it, so it never
 * steps. All steps are O(1) per sample.
 */

/** Loudness the leveler steers towards, in dBFS (RMS of the weighted mono sum). */
export const TARGET_DB = -20;
/** Most it lifts and cuts, in dB. */
export const MAX_BOOST_DB = 12;
export const MAX_CUT_DB = 12;
/** Below this the input counts as silence and the gain holds still. */
export const GATE_DB = -50;

const DETECTOR_HIGHPASS_HZ = 150;
const DETECTOR_SECONDS = 0.4;
const GATE_SECONDS = 0.05;
const ATTACK_SECONDS = 0.5;
const RELEASE_SECONDS = 4;
/** Mean squares this small are treated as 0, so dB never sees log(0). */
const FLOOR = 1e-12;

/** @param {number} db */
export const fromDecibels = (db) => 10 ** (db / 20);

export class Leveler {
  /**
   * @param {number} sampleRate
   * @param {number} [blockSize] Samples per process() call; Web Audio uses 128.
   */
  constructor(sampleRate, blockSize = 128) {
    const blockSeconds = blockSize / sampleRate;

    // One-pole high-pass: y[n] = a * (y[n-1] + x[n] - x[n-1]).
    const rc = 1 / (2 * Math.PI * DETECTOR_HIGHPASS_HZ);
    this.highpass = rc / (rc + 1 / sampleRate);
    this.previousInput = 0;
    this.previousOutput = 0;

    this.powerCoefficient = Math.exp(-1 / (DETECTOR_SECONDS * sampleRate));
    this.power = 0;
    this.gateCoefficient = Math.exp(-1 / (GATE_SECONDS * sampleRate));
    this.gatePower = 0;
    this.gateThreshold = 10 ** (GATE_DB / 10);

    this.attack = 1 - Math.exp(-blockSeconds / ATTACK_SECONDS);
    this.release = 1 - Math.exp(-blockSeconds / RELEASE_SECONDS);
    /** The gain in dB, as last applied at the end of a block. */
    this.gainDb = 0;
  }

  /** The current loudness estimate in dBFS. */
  get levelDb() {
    return 10 * Math.log10(Math.max(this.power, FLOOR));
  }

  /** Whether the input is currently too quiet to count. */
  get gated() {
    return this.gatePower < this.gateThreshold;
  }

  /**
   * Levels one block. `input` and `output` hold one array per channel; mono
   * input is treated as both channels.
   * @param {Float32Array[]} input
   * @param {Float32Array[]} output
   */
  process(input, output) {
    const left = input[0];
    const right = input[1] ?? left;
    const frames = output[0]?.length ?? 0;
    if (!left) {
      for (const channel of output) channel.fill(0);
      return;
    }

    for (let n = 0; n < frames; n++) {
      const mono = (left[n] + right[n]) / 2;
      const weighted = this.highpass * (this.previousOutput + mono - this.previousInput);
      this.previousInput = mono;
      this.previousOutput = weighted;
      const square = weighted * weighted;
      this.gatePower = square + this.gateCoefficient * (this.gatePower - square);
      if (this.gatePower >= this.gateThreshold) {
        // The very first sound seeds the level, instead of rising from silence.
        if (this.power === 0) this.power = this.gatePower;
        this.power = square + this.powerCoefficient * (this.power - square);
      }
    }

    const start = fromDecibels(this.gainDb);
    this.gainDb = this.nextGain();
    const end = fromDecibels(this.gainDb);
    const step = (end - start) / Math.max(1, frames);

    for (let c = 0; c < output.length; c++) {
      const source = input[c] ?? left;
      const target = output[c];
      for (let n = 0; n < frames; n++) target[n] = source[n] * (start + step * (n + 1));
    }
  }

  /** @returns {number} The gain in dB for the end of this block. */
  nextGain() {
    if (this.gated) return this.gainDb;
    const wanted = Math.min(MAX_BOOST_DB, Math.max(-MAX_CUT_DB, TARGET_DB - this.levelDb));
    const speed = wanted < this.gainDb ? this.attack : this.release;
    return this.gainDb + (wanted - this.gainDb) * speed;
  }
}
