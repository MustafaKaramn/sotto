/**
 * Audio engine. Each controlled tab gets one small graph with its own limiter,
 * and all of them meet in a master limiter on one AudioContext:
 *
 *   tab stream -> [level] -> gain (volume) -> [bass] -> [eq] -> [night mode] -> mixer (stereo | mono) -> balance -> limiter -> fader -> ducker ─┐
 *   tab stream -> [level] -> gain (volume) -> [bass] -> [eq] -> [night mode] -> mixer (stereo | mono) -> balance -> limiter -> fader -> ducker ─┴-> master -> speakers
 *
 * The automatic level comes before the volume, so it evens the tab out and
 * the slider still decides how loud. The fader is the sleep timer's
 * fade-out; the ducker is focus mode. A tab's limiter keeps its boosted
 * audio from clipping without turning down the other tabs; the master
 * limiter only catches their sum. Below the ceiling both pass audio through
 * untouched.
 *
 * There is one master per output device. The browser's default device is
 * the context's own destination; any other one is reached through a media
 * stream played by an audio element whose sink is that device.
 *
 * Capturing a tab silences its own output, so the graph must always reach the
 * speakers. Releasing a tab stops its tracks, which is what makes Chrome drop
 * the "tab is being shared" indicator; the tab then plays on its own again.
 */
import { Msg, Target, listen, send, toSettings } from '../shared/protocol.js';
import { balanceGains, createBalanceStage } from './balance.js';
import { createBassBoost } from './bass-boost.js';
import { createNightChain } from './night-mode.js';
import { createEqualizer } from './equalizer.js';
import { isFlat } from '../shared/eq.js';
import { SILENCE_DB, amplitudeToDecibels } from '../shared/meter.js';

/**
 * @typedef {import('../shared/protocol.js').Settings} Settings
 * @typedef {import('../shared/protocol.js').TabMeta} TabMeta
 * @typedef {import('../shared/protocol.js').ControlledTab} ControlledTab
 * @typedef {import('./night-mode.js').NightChain} NightChain
 * @typedef {import('./balance.js').BalanceStage} BalanceStage
 * @typedef {import('./equalizer.js').Equalizer} Equalizer
 */

/**
 * @typedef {object} Channel
 * @property {MediaStream} stream
 * @property {MediaStreamAudioSourceNode} source
 * @property {GainNode} gain
 * @property {GainNode} mixer
 * @property {BalanceStage} balance
 * @property {AnalyserNode} analyser Taps the tab's output for the popup's level meter.
 * @property {AudioWorkletNode} limiter This tab's own limiter.
 * @property {GainNode} fader The sleep timer's fade; 1 otherwise.
 * @property {GainNode} ducker Focus mode: lowered while another tab plays; 1 otherwise.
 * @property {string} output The output device's id; '' is the browser's default.
 * @property {boolean} limiting Whether this tab's limiter is holding it down.
 * @property {BiquadFilterNode | null} bass Created the first time bass boost is used.
 * @property {NightChain | null} night Created the first time night mode is used.
 * @property {Equalizer | null} eq Created the first time the equalizer leaves flat.
 * @property {AudioWorkletNode | null} leveler Created the first time automatic level is used.
 * @property {{ level: boolean, bass: boolean, eq: boolean, night: boolean }} wired Which optional stages are in the path.
 * @property {boolean} rewiring
 * @property {TabMeta} meta
 * @property {Settings} settings
 */

/**
 * @typedef {object} Engine
 * @property {AudioContext} context
 */

/**
 * @typedef {object} Output
 * @property {AudioWorkletNode} limiter The master limiter for this device.
 * @property {boolean} limiting
 * @property {HTMLAudioElement | null} element Plays to the device; null for the default one.
 */

/** Time constant for volume changes: feels instant, but doesn't click. */
const SMOOTHING_SECONDS = 0.015;
/** Rewiring happens under a short fade, so switching paths never clicks. */
const REWIRE_FADE_SECONDS = 0.004;
const REWIRE_WAIT_MS = 25;
/** Focus mode turns a tab down by about 15 dB while another tab plays. */
const DUCKED_GAIN = 0.18;
const DUCK_DOWN_SECONDS = 0.15;
const DUCK_UP_SECONDS = 0.6;
/** Samples the level meter looks at: about 21 ms at 48 kHz. */
const ANALYSER_SIZE = 1024;

/** @type {Promise<Engine> | null} */
let engine = null;

/**
 * Masters by output device id; '' is the browser's default device.
 * @type {Map<string, Output>}
 */
const outputs = new Map();

/** The user's preference; the service worker keeps it and passes it on. */
let limiterEnabled = true;

/** @type {Map<number, Channel>} */
const channels = new Map();

/** Captures still being set up; the engine must not close under them. */
let pendingCaptures = 0;

listen(Target.OFFSCREEN, async (message) => {
  switch (message.type) {
    case Msg.GET_STATE:
      return {
        tabs: [...channels].map(([tabId, channel]) => describe(tabId, channel)),
        limiting: isLimiting(),
      };
    case Msg.CAPTURE:
      setLimiterEnabled(message.limiterEnabled);
      await capture(message.tabId, message.streamId, message.settings, message.meta);
      return { ok: true };
    case Msg.GET_LEVEL:
      return { peak: peakDecibels(message.tabId), limiting: isLimiting(message.tabId) };
    case Msg.SET_LIMITER:
      setLimiterEnabled(message.enabled);
      return { ok: true };
    case Msg.APPLY:
      return { applied: apply(message.tabId, message.settings) };
    case Msg.DUCK:
      return { ducked: duck(message.tabId, message.ducked) };
    case Msg.FADE:
      return { faded: fade(message.tabId, message.to, message.seconds) };
    case Msg.RELEASE:
      release(message.tabId);
      return { remaining: channels.size };
    default:
      throw new Error(`Unknown message: ${message.type}`);
  }
});

/** @returns {Promise<Engine>} */
function getEngine() {
  engine ??= createEngine();
  return engine;
}

async function createEngine() {
  const context = new AudioContext({ latencyHint: 'interactive' });
  await context.audioWorklet.addModule('limiter-processor.js');
  await context.audioWorklet.addModule('leveler-processor.js');
  return { context };
}

/**
 * The master for a device, created on first use.
 * @param {AudioContext} context
 * @param {string} sinkId
 * @returns {Output}
 */
function getOutput(context, sinkId) {
  const existing = outputs.get(sinkId);
  if (existing) return existing;

  /** @type {Output} */
  const output = {
    limiter: createLimiter(context, (active) => (output.limiting = active)),
    limiting: false,
    element: null,
  };
  if (sinkId === '') {
    output.limiter.connect(context.destination);
  } else {
    const destination = context.createMediaStreamDestination();
    output.limiter.connect(destination);
    const element = new Audio();
    element.srcObject = destination.stream;
    // Silent until it plays where it should; if the device is gone, it falls
    // back to the default one rather than going quiet.
    element.muted = true;
    element
      .setSinkId(sinkId)
      .catch((error) => console.warn('Sotto: output device unavailable', error))
      .finally(() => (element.muted = false));
    element.play().catch(() => {});
    output.element = element;
  }
  outputs.set(sinkId, output);
  return output;
}

/** Closes the masters of devices no tab plays to any more. */
function pruneOutputs() {
  const used = new Set([...channels.values()].map((channel) => channel.output));
  for (const [sinkId, output] of outputs) {
    if (sinkId === '' || used.has(sinkId)) continue;
    closeOutput(output);
    outputs.delete(sinkId);
  }
}

/** @param {Output} output */
function closeOutput(output) {
  output.limiter.disconnect();
  output.limiter.port.close();
  if (output.element) {
    output.element.pause();
    output.element.srcObject = null;
  }
}

/**
 * Sends a channel to the master of its output device.
 * @param {Channel} channel
 * @param {string} sinkId
 */
function routeChannel(channel, sinkId) {
  const context = /** @type {AudioContext} */ (channel.gain.context);
  channel.ducker.disconnect();
  channel.ducker.connect(getOutput(context, sinkId).limiter);
  channel.output = sinkId;
  pruneOutputs();
}

/**
 * @param {BaseAudioContext} context
 * @param {(limiting: boolean) => void} onChange
 */
function createLimiter(context, onChange) {
  const limiter = new AudioWorkletNode(context, 'sotto-limiter', {
    outputChannelCount: [2],
    channelCount: 2,
    channelCountMode: 'explicit',
  });
  limiter.port.onmessage = (event) => onChange(event.data.limiting);
  limiter.port.postMessage({ enabled: limiterEnabled });
  return limiter;
}

/**
 * Whether audio is being held down: one tab's, or, with no tab given, any.
 * A device's master counts for every tab playing there, since it turns them
 * all down.
 * @param {number} [tabId]
 */
function isLimiting(tabId) {
  if (!limiterEnabled) return false;
  if (tabId === undefined) {
    return (
      [...outputs.values()].some((output) => output.limiting) ||
      [...channels.values()].some((channel) => channel.limiting)
    );
  }
  const channel = channels.get(tabId);
  if (!channel) return false;
  return channel.limiting || (outputs.get(channel.output)?.limiting ?? false);
}

/** @param {boolean} enabled */
function setLimiterEnabled(enabled) {
  limiterEnabled = enabled;
  for (const channel of channels.values()) channel.limiter.port.postMessage({ enabled });
  for (const output of outputs.values()) output.limiter.port.postMessage({ enabled });
}

async function closeEngine() {
  const closing = engine;
  engine = null;
  for (const output of outputs.values()) closeOutput(output);
  outputs.clear();
  if (closing) await (await closing).context.close();
}

/**
 * @param {number} tabId
 * @param {string} streamId
 * @param {Settings} settings
 * @param {TabMeta} meta
 */
async function capture(tabId, streamId, settings, meta) {
  if (channels.has(tabId)) {
    apply(tabId, settings);
    return;
  }

  pendingCaptures++;
  /** @type {MediaStream | undefined} */
  let stream;
  try {
    /** @type {any} Chrome-specific constraints, not in the standard typings. */
    const audio = { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } };
    stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });

    const { context } = await getEngine();
    const source = context.createMediaStreamSource(stream);
    const gain = context.createGain();
    const mixer = context.createGain();
    const balance = createBalanceStage(context);
    const analyser = new AnalyserNode(context, { fftSize: ANALYSER_SIZE });
    const limiter = createLimiter(context, (active) => {
      const current = channels.get(tabId);
      if (current) current.limiting = active;
    });
    mixer.connect(balance.input);
    balance.output.connect(limiter);
    balance.output.connect(analyser);
    const fader = context.createGain();
    const ducker = context.createGain();
    limiter.connect(fader).connect(ducker);
    /** @type {Channel} */
    const channel = {
      stream,
      source,
      gain,
      mixer,
      balance,
      analyser,
      limiter,
      fader,
      ducker,
      output: '',
      limiting: false,
      bass: null,
      night: null,
      eq: null,
      leveler: null,
      wired: { level: false, bass: false, eq: false, night: false },
      rewiring: false,
      meta,
      settings,
    };
    wire(channel, settings);
    channels.set(tabId, channel);
    routeChannel(channel, settings.output ?? '');
    apply(tabId, settings);

    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => onEnded(tabId), { once: true });
    }
    if (context.state === 'suspended') await context.resume();
  } catch (error) {
    // Never leave a half-set-up capture behind: it would keep the tab muted
    // and the sharing indicator on.
    if (channels.has(tabId)) release(tabId);
    else for (const track of stream?.getTracks() ?? []) track.stop();
    throw error;
  } finally {
    pendingCaptures--;
    if (channels.size === 0 && pendingCaptures === 0) void closeEngine();
  }
}

/**
 * @param {number} tabId
 * @param {Settings} settings
 * @returns {boolean} Whether the tab is controlled (and the settings applied).
 */
function apply(tabId, settings) {
  const channel = channels.get(tabId);
  if (!channel) return false;

  const { currentTime } = channel.gain.context;
  channel.gain.gain.setTargetAtTime(settings.volume / 100, currentTime, SMOOTHING_SECONDS);

  // Mono: force one channel with "speakers" downmix, i.e. (L + R) / 2. The
  // tab's limiter input upmixes it back to stereo, so both ears hear everything.
  channel.mixer.channelCount = settings.mono ? 1 : 2;
  channel.mixer.channelCountMode = settings.mono ? 'explicit' : 'max';

  const { left, right } = balanceGains(settings.balance);
  channel.balance.left.gain.setTargetAtTime(left, currentTime, SMOOTHING_SECONDS);
  channel.balance.right.gain.setTargetAtTime(right, currentTime, SMOOTHING_SECONDS);

  channel.settings = toSettings(settings);
  channel.eq?.set(channel.settings.eq);
  const { level, bass, night, eq, output } = channel.settings;
  const { wired } = channel;
  if (
    output !== channel.output ||
    level !== wired.level ||
    night !== wired.night ||
    bass !== wired.bass ||
    isFlat(eq) === wired.eq
  ) {
    rewire(tabId, channel);
  }
  return true;
}

/**
 * Switches a channel's path to match its level, bass, equalizer and night settings: fade out, reconnect,
 * fade back in. Toggles that arrive meanwhile are picked up at the end.
 * @param {number} tabId
 * @param {Channel} channel
 */
function rewire(tabId, channel) {
  if (channel.rewiring) return;
  channel.rewiring = true;
  const fade = channel.mixer.gain;
  fade.setTargetAtTime(0, channel.mixer.context.currentTime, REWIRE_FADE_SECONDS);

  setTimeout(() => {
    channel.rewiring = false;
    if (channels.get(tabId) !== channel) return;
    wire(channel, channel.settings);
    if (channel.settings.output !== channel.output) routeChannel(channel, channel.settings.output);
    fade.setTargetAtTime(1, channel.mixer.context.currentTime, REWIRE_FADE_SECONDS);
  }, REWIRE_WAIT_MS);
}

/**
 * Connects source -> gain -> mixer, through the level, bass, equalizer and
 * night stages that are on. Stages that are off are left out of the path entirely.
 * @param {Channel} channel
 * @param {Settings} settings
 */
function wire(channel, { level, bass, night, eq }) {
  const { context } = channel.gain;
  const equalize = !isFlat(eq);
  channel.source.disconnect();
  channel.leveler?.disconnect();
  if (level) {
    channel.leveler ??= new AudioWorkletNode(context, 'sotto-leveler', {
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
    });
    channel.source.connect(channel.leveler).connect(channel.gain);
  } else {
    channel.source.connect(channel.gain);
  }
  channel.gain.disconnect();
  channel.bass?.disconnect();
  channel.eq?.output.disconnect();
  channel.night?.output.disconnect();

  /** @type {AudioNode} */
  let tail = channel.gain;
  if (bass) {
    channel.bass ??= createBassBoost(context);
    tail = tail.connect(channel.bass);
  }
  if (equalize) {
    if (!channel.eq) {
      channel.eq = createEqualizer(context);
      channel.eq.set(eq);
    }
    tail.connect(channel.eq.input);
    tail = channel.eq.output;
  }
  if (night) {
    channel.night ??= createNightChain(context);
    tail.connect(channel.night.input);
    tail = channel.night.output;
  }
  tail.connect(channel.mixer);
  channel.wired = { level, bass, eq: equalize, night };
}

/** @param {number} tabId */
function release(tabId) {
  const channel = channels.get(tabId);
  if (!channel) return;
  channels.delete(tabId);

  channel.source.disconnect();
  channel.leveler?.disconnect();
  channel.gain.disconnect();
  channel.bass?.disconnect();
  for (const node of channel.eq?.nodes ?? []) node.disconnect();
  for (const node of channel.night?.nodes ?? []) node.disconnect();
  channel.mixer.disconnect();
  for (const node of channel.balance.nodes) node.disconnect();
  channel.analyser.disconnect();
  channel.limiter.disconnect();
  channel.limiter.port.close();
  channel.fader.disconnect();
  channel.ducker.disconnect();
  for (const track of channel.stream.getTracks()) track.stop();
  pruneOutputs();

  if (channels.size === 0 && pendingCaptures === 0) void closeEngine();
}

/**
 * Ramps a tab's output towards silence (0) or back to normal (1).
 * @param {number} tabId
 * @param {number} to
 * @param {number} seconds
 * @returns {boolean} Whether the tab is controlled.
 */
function fade(tabId, to, seconds) {
  const channel = channels.get(tabId);
  if (!channel) return false;
  const { gain, context } = channel.fader;
  const now = context.currentTime;
  gain.cancelScheduledValues(now);
  gain.setValueAtTime(gain.value, now);
  gain.linearRampToValueAtTime(to, now + seconds);
  return true;
}

/**
 * Lowers a focus-mode tab while another tab plays, quickly, and brings it
 * back gently once the other tab is quiet.
 * @param {number} tabId
 * @param {boolean} ducked
 * @returns {boolean} Whether the tab is controlled.
 */
function duck(tabId, ducked) {
  const channel = channels.get(tabId);
  if (!channel) return false;
  const { gain, context } = channel.ducker;
  gain.cancelScheduledValues(context.currentTime);
  gain.setTargetAtTime(
    ducked ? DUCKED_GAIN : 1,
    context.currentTime,
    ducked ? DUCK_DOWN_SECONDS : DUCK_UP_SECONDS,
  );
  return true;
}

/** Reused by peakDecibels, so reading the level allocates nothing. */
const levelBuffer = new Float32Array(ANALYSER_SIZE);

/**
 * The highest sample level in the last few milliseconds of a tab's output,
 * before the limiter, in dBFS. Above 0 means the limiter is holding it down.
 * @param {number} tabId
 * @returns {number}
 */
function peakDecibels(tabId) {
  const channel = channels.get(tabId);
  if (!channel) return SILENCE_DB;
  channel.analyser.getFloatTimeDomainData(levelBuffer);
  let peak = 0;
  for (const sample of levelBuffer) peak = Math.max(peak, Math.abs(sample));
  return amplitudeToDecibels(peak);
}

/** @param {number} tabId */
function onEnded(tabId) {
  if (!channels.has(tabId)) return;
  release(tabId);
  send(Target.BACKGROUND, Msg.TAB_ENDED, { tabId, remaining: channels.size }).catch(() => {});
}

/**
 * @param {number} tabId
 * @param {Channel} channel
 * @returns {ControlledTab}
 */
function describe(tabId, channel) {
  return { tabId, ...channel.meta, ...channel.settings };
}
