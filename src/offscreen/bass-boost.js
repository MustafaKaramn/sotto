/**
 * Bass boost: a low shelf that lifts everything below about 120 Hz by 6 dB,
 * for small speakers and laptops that lose the low end. The shared limiter
 * catches the extra peaks, so boosted bass never clips.
 *
 * One native node: negligible CPU, and it is out of the path while off.
 */

/** How much the low end is lifted, in dB. */
export const BASS_GAIN_DB = 6;
const BASS_FREQUENCY = 120;

/**
 * @param {BaseAudioContext} context
 * @returns {BiquadFilterNode}
 */
export function createBassBoost(context) {
  return new BiquadFilterNode(context, {
    type: 'lowshelf',
    frequency: BASS_FREQUENCY,
    gain: BASS_GAIN_DB,
  });
}
