/**
 * Messages exchanged between the popup, the service worker and the offscreen
 * audio engine. `chrome.runtime.sendMessage` reaches every extension context,
 * so each message names its `target` and listeners ignore the rest.
 */

import { FLAT, isFlat, toGains } from './eq.js';

export const Target = Object.freeze({
  BACKGROUND: 'background',
  OFFSCREEN: 'offscreen',
});

export const Msg = Object.freeze({
  /** List the tabs currently under control. */
  GET_STATE: 'get-state',
  /** Apply settings to a tab, taking control of it first if needed. */
  UPDATE: 'update',
  /** Stop controlling a tab and leave it exactly as it was. */
  RELEASE: 'release',
  /** Service worker -> offscreen: start processing a captured tab. */
  CAPTURE: 'capture',
  /** Service worker -> offscreen: apply settings to an already captured tab. */
  APPLY: 'apply',
  /** Offscreen -> service worker: a tab's capture ended on its own (tab closed). */
  TAB_ENDED: 'tab-ended',
  /** Turn the limiters on or off (a global preference). */
  SET_LIMITER: 'set-limiter',
  /** Popup -> offscreen: a tab's current output level and whether the limiter is working. */
  GET_LEVEL: 'get-level',
  /** Popup -> service worker: start (minutes) or cancel (0) a tab's sleep timer. */
  SET_SLEEP: 'set-sleep',
  /** Service worker -> offscreen: ramp a tab's output to silence (0) or back (1). */
  FADE: 'fade',
  /** Service worker -> offscreen: lower a focus-mode tab while others play, or bring it back. */
  DUCK: 'duck',
});

/** Volume is expressed in percent; above 100 is boost. */
export const Volume = Object.freeze({
  MIN: 0,
  MAX: 500,
  DEFAULT: 100,
});

/** Left/right balance; negative leans left (the right side is turned down). */
export const Balance = Object.freeze({
  MIN: -100,
  MAX: 100,
  CENTER: 0,
});

/** @type {Readonly<Settings>} */
export const DEFAULT_SETTINGS = Object.freeze({
  volume: Volume.DEFAULT,
  mono: false,
  night: false,
  bass: false,
  level: false,
  duck: false,
  output: '',
  balance: Balance.CENTER,
  eq: FLAT,
});

/**
 * Copies just the settings out of a larger object, such as a ControlledTab.
 * @param {Settings} source
 * @returns {Settings}
 */
export function toSettings(source) {
  return {
    volume: source.volume,
    mono: source.mono,
    night: source.night,
    bass: source.bass ?? false,
    level: source.level ?? false,
    duck: source.duck ?? false,
    output: typeof source.output === 'string' ? source.output : '',
    balance: source.balance,
    eq: toGains(source.eq),
  };
}

/**
 * Whether Reset would change anything. The output device is where the tab
 * plays, not how it sounds, so Reset keeps it and it doesn't count here.
 * @param {Settings} settings
 */
export function isDefault(settings) {
  return (
    settings.volume === DEFAULT_SETTINGS.volume &&
    settings.mono === DEFAULT_SETTINGS.mono &&
    settings.night === DEFAULT_SETTINGS.night &&
    settings.bass === DEFAULT_SETTINGS.bass &&
    (settings.level ?? false) === DEFAULT_SETTINGS.level &&
    (settings.duck ?? false) === DEFAULT_SETTINGS.duck &&
    settings.balance === DEFAULT_SETTINGS.balance &&
    isFlat(settings.eq ?? FLAT)
  );
}

/** Sleep timer lengths the popup offers, in minutes. */
export const SLEEP_MINUTES = Object.freeze([15, 30, 45, 60, 90]);
/** The last minute of a sleep timer fades the tab out, so it never cuts off. */
export const SLEEP_FADE_SECONDS = 60;

/** Levels marked on the slider's scale, in percent; each mark jumps to its level. */
export const VOLUME_PRESETS = Object.freeze([0, 50, 100, 200, 300, 400, 500]);

/** chrome.storage.local keys. */
export const StorageKey = Object.freeze({
  /** Whether the limiters are on. */
  LIMITER: 'limiterEnabled',
  /** Distinct days (YYYY-MM-DD) on which Sotto controlled a tab; capped. */
  USAGE_DAYS: 'usageDays',
  /** Whether the rating prompt was answered or dismissed. */
  RATING_DONE: 'ratingPromptDone',
  /** 'system', 'light' or 'dark'. */
  THEME: 'theme',
  /** Percent the volume shortcuts change the volume by. */
  SHORTCUT_STEP: 'shortcutStep',
  /** The user's own equalizer curve, so the Custom preset can bring it back. */
  EQ_CUSTOM: 'eqCustom',
  /** Whether the popup's equalizer panel is open. */
  EQ_OPEN: 'eqOpen',
  /** Set by an update that brought new controls; the popup points to the tour until it's seen. */
  WHATS_NEW: 'whatsNew',
});

/** Colour themes the settings page offers; 'system' follows the browser. */
export const THEMES = Object.freeze(['system', 'light', 'dark']);

/** Steps the volume shortcuts can use, in percent. */
export const SHORTCUT_STEPS = Object.freeze([5, 10, 25]);
export const DEFAULT_SHORTCUT_STEP = 10;

/** @param {number} volume */
export function clampVolume(volume) {
  return Math.min(Volume.MAX, Math.max(Volume.MIN, volume));
}

/**
 * @typedef {object} Settings
 * @property {number} volume Percent, `Volume.MIN`..`Volume.MAX`.
 * @property {boolean} mono Downmix to a single channel played in both ears.
 * @property {boolean} night Night mode: tame loud effects, bring dialogue forward.
 * @property {boolean} bass Bass boost: lift the low end.
 * @property {boolean} level Automatic level: keep quiet and loud parts near one loudness.
 * @property {boolean} duck Focus mode: turn this tab down while another tab plays sound.
 * @property {string} output Output device id from enumerateDevices; '' is the browser's default.
 * @property {number} balance -100 (left only) .. 0 (centre) .. 100 (right only).
 * @property {readonly number[]} eq Equalizer gains in dB, one per band of `EQ_BANDS`.
 */

/**
 * @typedef {object} TabMeta
 * @property {string} title
 * @property {string} favIconUrl
 */

/**
 * @typedef {{ tabId: number } & TabMeta & Settings} ControlledTab
 */

/**
 * Sends a message to another extension context and unwraps `{ error }` replies.
 * @param {string} target
 * @param {string} type
 * @param {object} [payload]
 * @returns {Promise<any>}
 */
export async function send(target, type, payload = {}) {
  const response = await chrome.runtime.sendMessage({ target, type, ...payload });
  if (response?.error) throw new Error(response.error);
  return response;
}

/**
 * Registers the message handler for one target. Handlers may be async; thrown
 * errors are sent back as `{ error }`.
 * @param {string} target
 * @param {(message: any) => unknown} handler
 */
export function listen(target, handler) {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.target !== target) return false;
    Promise.resolve()
      .then(() => handler(message))
      .then(sendResponse, (error) => sendResponse({ error: String(error?.message ?? error) }));
    return true;
  });
}
