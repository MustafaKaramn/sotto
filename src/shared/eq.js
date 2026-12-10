/**
 * The equalizer: five bands an octave or two apart, from deep bass to air,
 * and the presets the popup offers. Gains are whole decibels.
 */

/**
 * @typedef {object} Band
 * @property {number} frequency Hz.
 * @property {BiquadFilterType} type
 * @property {string} label Shown under the band's fader.
 */

/** @type {readonly Band[]} */
export const EQ_BANDS = Object.freeze([
  { frequency: 60, type: 'lowshelf', label: '60' },
  { frequency: 230, type: 'peaking', label: '230' },
  { frequency: 910, type: 'peaking', label: '910' },
  { frequency: 3600, type: 'peaking', label: '3.6k' },
  { frequency: 14000, type: 'highshelf', label: '14k' },
]);

/** Each band's range, in dB either way. */
export const EQ_RANGE = 12;

/** @typedef {readonly number[]} Gains One gain per band, in dB. */

/** @type {Gains} */
export const FLAT = Object.freeze(EQ_BANDS.map(() => 0));

/**
 * Presets, in the order the popup lists them. Their names come from the
 * messages `eq<Id>`, for example `eqMusic`.
 * @type {Readonly<Record<string, Gains>>}
 */
export const EQ_PRESETS = Object.freeze({
  flat: FLAT,
  // Fuller lows and a little air, a slight dip in the boxy mids.
  music: Object.freeze([4, 1, -1, 1, 3]),
  // Weight for effects and score, presence for voices.
  movie: Object.freeze([3, 1, 0, 2, 1]),
  // Less rumble, more of the range speech lives in.
  voice: Object.freeze([-3, -1, 2, 4, 1]),
  // Calls: cut what isn't voice, which also hides much of the background noise.
  meeting: Object.freeze([-6, -2, 3, 4, -3]),
});

/**
 * Cleans up gains from storage or a message: always one whole number per
 * band, within range. Anything unusable becomes flat.
 * @param {unknown} gains
 * @returns {number[]}
 */
export function toGains(gains) {
  if (!Array.isArray(gains) || gains.length !== EQ_BANDS.length) return [...FLAT];
  return gains.map((gain) =>
    Number.isFinite(gain) ? Math.max(-EQ_RANGE, Math.min(EQ_RANGE, Math.round(gain))) : 0,
  );
}

/** @param {Gains} gains */
export function isFlat(gains) {
  return gains.every((gain) => gain === 0);
}

/**
 * @param {Gains} gains
 * @returns {string | null} The preset these gains match, or null for a custom curve.
 */
export function matchPreset(gains) {
  for (const [id, preset] of Object.entries(EQ_PRESETS)) {
    if (preset.every((gain, index) => gain === gains[index])) return id;
  }
  return null;
}
