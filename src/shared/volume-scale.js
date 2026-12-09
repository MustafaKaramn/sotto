/**
 * Maps the volume slider's position to a volume and back. The slider is two
 * linear zones: the left half is 0–100%, the right half the boost range up to
 * Volume.MAX, so everyday levels keep their precision.
 */
import { Volume } from './protocol.js';

/** Where 100% sits on the slider, as a 0..1 ratio. */
export const UNITY_POSITION = 0.5;

/**
 * @param {number} volume
 * @returns {number} Slider position, 0..1.
 */
export function volumeToPosition(volume) {
  if (volume <= Volume.DEFAULT) {
    return ((volume - Volume.MIN) / (Volume.DEFAULT - Volume.MIN)) * UNITY_POSITION;
  }
  const boost = (volume - Volume.DEFAULT) / (Volume.MAX - Volume.DEFAULT);
  return UNITY_POSITION + boost * (1 - UNITY_POSITION);
}

/**
 * @param {number} position Slider position, 0..1.
 * @returns {number} Volume in whole percents.
 */
export function positionToVolume(position) {
  const volume =
    position <= UNITY_POSITION
      ? Volume.MIN + (position / UNITY_POSITION) * (Volume.DEFAULT - Volume.MIN)
      : Volume.DEFAULT +
        ((position - UNITY_POSITION) / (1 - UNITY_POSITION)) * (Volume.MAX - Volume.DEFAULT);
  return Math.round(volume);
}
