/**
 * AudioWorklet wrapper around the automatic level (see leveler.js).
 */
import { Leveler } from './leveler.js';

class LevelerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.leveler = new Leveler(sampleRate);
  }

  /**
   * @param {Float32Array[][]} inputs
   * @param {Float32Array[][]} outputs
   */
  process(inputs, outputs) {
    this.leveler.process(inputs[0] ?? [], outputs[0]);
    return true;
  }
}

registerProcessor('sotto-leveler', LevelerProcessor);
