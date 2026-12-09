/**
 * Level meter maths, shared by the audio engine and the popup.
 *
 * Levels cross a message boundary as JSON, where -Infinity becomes null, and
 * Math.max(null, x) treats null as 0 dB: silence would light the meter almost
 * fully. So silence is a finite floor, and the popup refuses anything that
 * isn't a finite number.
 */

/** The level reported for digital silence, in dBFS: far below the meter's range. */
export const SILENCE_DB = -120;

/**
 * @param {number} amplitude A sample peak, 0..1 (or above, before the limiter).
 * @returns {number} dBFS, never below SILENCE_DB.
 */
export function amplitudeToDecibels(amplitude) {
  return amplitude > 0 ? Math.max(SILENCE_DB, 20 * Math.log10(amplitude)) : SILENCE_DB;
}

/**
 * The meter rises at once to a new peak and falls back gradually.
 * @param {number} shown The level shown now, in dBFS.
 * @param {unknown} peak The latest reading; anything but a finite number counts as silence.
 * @param {number} fall How far the meter may fall per reading, in dB.
 * @returns {number}
 */
export function nextMeterLevel(shown, peak, fall) {
  const level = typeof peak === 'number' && Number.isFinite(peak) ? peak : SILENCE_DB;
  return Math.max(level, shown - fall);
}
