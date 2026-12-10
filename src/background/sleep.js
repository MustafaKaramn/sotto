/**
 * Sleep timers. A timer fades its tab out over the last minute, then pauses
 * what is playing there. Without the permission to pause, it turns the tab's
 * volume down to 0 instead, so it stays quiet until the user turns it up.
 *
 * Timers live in chrome.storage.session and chrome.alarms, so they survive
 * the service worker going to sleep, and end with the browser session.
 */
import { Msg, SLEEP_FADE_SECONDS, Target, send } from '../shared/protocol.js';
import { setTabPlaying } from '../shared/media.js';

const SESSION_KEY = 'sleepTimers';
const FADE_ALARM = 'sleep-fade:';
const END_ALARM = 'sleep-end:';
/** How long the tab is given to actually stop before its sound comes back. */
const SETTLE_MS = 600;

/** @returns {Promise<Record<string, number>>} When each tab's timer ends, by tab id. */
export async function getSleepTimers() {
  const stored = await chrome.storage.session.get(SESSION_KEY);
  return /** @type {Record<string, number>} */ (stored[SESSION_KEY] ?? {});
}

/** @param {Record<string, number>} timers */
const saveTimers = (timers) => chrome.storage.session.set({ [SESSION_KEY]: timers });

/**
 * @param {number} tabId
 * @param {number} minutes
 * @returns {Promise<number>} When the timer ends, in ms since the epoch.
 */
export async function startSleep(tabId, minutes) {
  await cancelSleep(tabId);
  const endsAt = Date.now() + minutes * 60_000;
  await chrome.alarms.create(FADE_ALARM + tabId, { when: endsAt - SLEEP_FADE_SECONDS * 1000 });
  await chrome.alarms.create(END_ALARM + tabId, { when: endsAt });
  await saveTimers({ ...(await getSleepTimers()), [tabId]: endsAt });
  return endsAt;
}

/**
 * Cancels a tab's timer and brings back its sound if the fade had begun.
 * @param {number} tabId
 * @param {{ restore?: boolean }} [options] `restore: false` when the tab is going away anyway.
 */
export async function cancelSleep(tabId, { restore = true } = {}) {
  const timers = await getSleepTimers();
  if (!(tabId in timers)) return;
  delete timers[tabId];
  await saveTimers(timers);
  await chrome.alarms.clear(FADE_ALARM + tabId);
  await chrome.alarms.clear(END_ALARM + tabId);
  if (restore) await fade(tabId, 1, 0.3);
}

/**
 * Handles this module's alarms; returns false for anyone else's.
 * @param {chrome.alarms.Alarm} alarm
 * @param {(tabId: number) => Promise<unknown>} silence Turns the tab's volume down to 0.
 */
export async function onSleepAlarm({ name }, silence) {
  if (name.startsWith(FADE_ALARM)) {
    const tabId = Number(name.slice(FADE_ALARM.length));
    const endsAt = (await getSleepTimers())[tabId];
    if (endsAt) await fade(tabId, 0, Math.max(1, (endsAt - Date.now()) / 1000));
    return true;
  }
  if (name.startsWith(END_ALARM)) {
    const tabId = Number(name.slice(END_ALARM.length));
    const timers = await getSleepTimers();
    if (!(tabId in timers)) return true;
    delete timers[tabId];
    await saveTimers(timers);

    const paused = await setTabPlaying(tabId, false, { ask: false }).catch(() => false);
    if (!paused) await silence(tabId).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    await fade(tabId, 1, 0.05);
    return true;
  }
  return false;
}

/**
 * @param {number} tabId
 * @param {number} to 0 or 1.
 * @param {number} seconds
 */
function fade(tabId, to, seconds) {
  return send(Target.OFFSCREEN, Msg.FADE, { tabId, to, seconds }).catch(() => {});
}
