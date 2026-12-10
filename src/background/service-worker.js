/**
 * Coordinator. Owns the lifetime of the offscreen document: it exists only
 * while at least one tab is controlled and is closed as soon as the last one
 * is released, so an idle Sotto costs nothing.
 */
import {
  DEFAULT_SETTINGS,
  DEFAULT_SHORTCUT_STEP,
  SHORTCUT_STEPS,
  Msg,
  StorageKey,
  Target,
  Volume,
  clampVolume,
  listen,
  send,
  toSettings,
} from '../shared/protocol.js';
import { cancelSleep, getSleepTimers, onSleepAlarm, startSleep } from './sleep.js';

/**
 * @typedef {import('../shared/protocol.js').Settings} Settings
 * @typedef {import('../shared/protocol.js').ControlledTab} ControlledTab
 */

const OFFSCREEN_URL = 'offscreen/offscreen.html';
const WELCOME_URL = 'welcome/welcome.html';
/** Badge colours: calm blues, pale up to 100% and deep while boosting. */
const BADGE = Object.freeze({
  normal: { background: '#bfd9f2', text: '#163c66' },
  boost: { background: '#1f4e8c', text: '#ffffff' },
  error: { background: '#5b6168', text: '#ffffff' },
});
/** How long a failed shortcut shows "!" on the toolbar button, in ms. */
const BADGE_ERROR_MS = 2000;
/** Usage days kept; only the count matters, for the rating prompt. */
const USAGE_DAYS_KEPT = 30;

/**
 * Captures in progress, so rapid slider input never captures a tab twice.
 * @type {Map<number, Promise<unknown>>}
 */
const pendingCaptures = new Map();

/** @type {Promise<void> | null} */
let creatingOffscreen = null;

listen(Target.BACKGROUND, (message) => {
  switch (message.type) {
    case Msg.GET_STATE:
      return getState();
    case Msg.UPDATE:
      return update(message.tabId, message.settings);
    case Msg.RELEASE:
      return release(message.tabId);
    case Msg.TAB_ENDED:
      return afterRelease(message.tabId, message.remaining);
    case Msg.SET_LIMITER:
      return setLimiterEnabled(message.enabled);
    case Msg.SET_SLEEP:
      return setSleep(message.tabId, message.minutes);
    default:
      throw new Error(`Unknown message: ${message.type}`);
  }
});

chrome.runtime.onInstalled.addListener(({ reason, previousVersion }) => {
  if (reason === chrome.runtime.OnInstalledReason.INSTALL) {
    chrome.tabs.create({ url: WELCOME_URL }).catch(() => {});
  }
  // An update to 2.0 adds several controls; the popup offers a short tour
  // once instead of opening a tab nobody asked for.
  if (
    reason === chrome.runtime.OnInstalledReason.UPDATE &&
    Number.parseInt(previousVersion ?? '', 10) < 2
  ) {
    void chrome.storage.local.set({ [StorageKey.WHATS_NEW]: true });
  }
});

// Safety net; the offscreen engine also notices when a captured tab goes away.
chrome.tabs.onRemoved.addListener((tabId) => {
  release(tabId).catch(() => {});
  void updateDucking();
});

// Focus mode follows which tabs are playing sound.
chrome.tabs.onUpdated.addListener((_tabId, change) => {
  if (change.audible !== undefined || change.mutedInfo) void updateDucking();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  void onSleepAlarm(alarm, silence);
});

// A shortcut counts as invoking the extension on the active tab, like a click
// on the toolbar button, so it may take control of the tab without the popup.
chrome.commands.onCommand.addListener((command, tab) => {
  if (tab?.id === undefined) return;
  const tabId = tab.id;
  runCommand(command, tabId).catch((error) => {
    console.warn(`Sotto: "${command}" failed`, error);
    void flashErrorBadge(tabId);
  });
});

/**
 * @param {string} command A key of `commands` in the manifest.
 * @param {number} tabId
 */
async function runCommand(command, tabId) {
  /** @type {{ tabs: ControlledTab[] }} */
  const { tabs } = await getState();
  const controlled = tabs.find((tab) => tab.tabId === tabId);
  const settings = controlled ? toSettings(controlled) : { ...DEFAULT_SETTINGS };

  switch (command) {
    case 'volume-up':
      return update(tabId, {
        ...settings,
        volume: clampVolume(settings.volume + (await getShortcutStep())),
      });
    case 'volume-down':
      return update(tabId, {
        ...settings,
        volume: clampVolume(settings.volume - (await getShortcutStep())),
      });
    case 'toggle-mono':
      return update(tabId, { ...settings, mono: !settings.mono });
    case 'toggle-night':
      return update(tabId, { ...settings, night: !settings.night });
    case 'toggle-bass':
      return update(tabId, { ...settings, bass: !settings.bass });
    case 'toggle-level':
      return update(tabId, { ...settings, level: !settings.level });
    case 'toggle-duck':
      return update(tabId, { ...settings, duck: !settings.duck });
    case 'reset':
      return controlled && update(tabId, { ...DEFAULT_SETTINGS, output: settings.output });
    case 'release':
      return release(tabId);
  }
}

async function getState() {
  const limiterEnabled = await isLimiterEnabled();
  const sleep = await getSleepTimers();
  if (!(await hasOffscreenDocument())) return { tabs: [], limiting: false, limiterEnabled, sleep };
  return { ...(await send(Target.OFFSCREEN, Msg.GET_STATE)), limiterEnabled, sleep };
}

/**
 * @param {number} tabId
 * @param {number} minutes 0 cancels.
 */
async function setSleep(tabId, minutes) {
  if (!minutes) {
    await cancelSleep(tabId);
    return { endsAt: null };
  }
  return { endsAt: await startSleep(tabId, minutes) };
}

/**
 * Focus mode: each controlled tab that has it is turned down while any other
 * tab plays sound, except tabs that are muted or in focus mode themselves
 * (two focus-mode tabs would otherwise hold each other down).
 */
async function updateDucking() {
  if (!(await hasOffscreenDocument())) return;
  /** @type {{ tabs: ControlledTab[] }} */
  const { tabs } = await getState();
  const focused = new Set(tabs.filter((tab) => tab.duck).map((tab) => tab.tabId));
  const playing = (await chrome.tabs.query({ audible: true })).filter(
    (tab) => tab.id !== undefined && !tab.mutedInfo?.muted && !focused.has(tab.id),
  );
  await Promise.all(
    tabs.map(({ tabId, duck }) =>
      send(Target.OFFSCREEN, Msg.DUCK, { tabId, ducked: duck && playing.length > 0 }).catch(
        () => {},
      ),
    ),
  );
}

/**
 * Where a sleep timer could not pause the tab: its volume goes to 0, which
 * the popup shows, so the user sees why it is quiet.
 * @param {number} tabId
 */
async function silence(tabId) {
  /** @type {{ tabs: ControlledTab[] }} */
  const { tabs } = await getState();
  const controlled = tabs.find((tab) => tab.tabId === tabId);
  if (controlled) await update(tabId, { ...toSettings(controlled), volume: 0 });
}

/** Volume change per keyboard shortcut press, in percent, as chosen in settings. */
async function getShortcutStep() {
  const { [StorageKey.SHORTCUT_STEP]: step } = await chrome.storage.local.get(
    StorageKey.SHORTCUT_STEP,
  );
  return typeof step === 'number' && SHORTCUT_STEPS.includes(step) ? step : DEFAULT_SHORTCUT_STEP;
}

async function isLimiterEnabled() {
  const { [StorageKey.LIMITER]: enabled = true } = await chrome.storage.local.get(
    StorageKey.LIMITER,
  );
  return enabled;
}

/** @param {boolean} enabled */
async function setLimiterEnabled(enabled) {
  await chrome.storage.local.set({ [StorageKey.LIMITER]: enabled });
  if (await hasOffscreenDocument()) await send(Target.OFFSCREEN, Msg.SET_LIMITER, { enabled });
  return { ok: true };
}

/**
 * @param {number} tabId
 * @param {Settings} settings
 */
async function update(tabId, settings) {
  const applied =
    (await hasOffscreenDocument()) &&
    (await send(Target.OFFSCREEN, Msg.APPLY, { tabId, settings })).applied;
  if (!applied) await captureOnce(tabId, settings);
  await setBadge(tabId, settings.volume);
  void updateDucking();
  void recordUsageDay();
  return { ok: true };
}

/**
 * Remembers that Sotto was used today. Only the number of distinct days is
 * ever read, to decide when to ask for a rating; it never leaves the device.
 */
async function recordUsageDay() {
  const today = new Date().toISOString().slice(0, 10);
  const stored = await chrome.storage.local.get(StorageKey.USAGE_DAYS);
  const days = /** @type {string[]} */ (stored[StorageKey.USAGE_DAYS] ?? []);
  if (days.includes(today)) return;
  await chrome.storage.local.set({
    [StorageKey.USAGE_DAYS]: [...days, today].slice(-USAGE_DAYS_KEPT),
  });
}

/**
 * @param {number} tabId
 * @param {Settings} settings
 */
function captureOnce(tabId, settings) {
  const inFlight = pendingCaptures.get(tabId);
  if (inFlight) return inFlight.then(() => send(Target.OFFSCREEN, Msg.APPLY, { tabId, settings }));

  const capture = startCapture(tabId, settings)
    .finally(() => pendingCaptures.delete(tabId))
    .catch(async (error) => {
      // Clean up after a failed capture, e.g. close an offscreen document
      // that was opened just for it.
      const { tabs } = await getState();
      await afterRelease(tabId, tabs.length);
      throw error;
    });
  pendingCaptures.set(tabId, capture);
  return capture;
}

/**
 * @param {number} tabId
 * @param {Settings} settings
 */
async function startCapture(tabId, settings) {
  const tab = await chrome.tabs.get(tabId);
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  await ensureOffscreenDocument();
  await send(Target.OFFSCREEN, Msg.CAPTURE, {
    tabId,
    streamId,
    settings,
    limiterEnabled: await isLimiterEnabled(),
    meta: { title: tab.title ?? '', favIconUrl: tab.favIconUrl ?? '' },
  });
}

/** @param {number} tabId */
async function release(tabId) {
  if (!(await hasOffscreenDocument())) return { ok: true };
  const { remaining } = await send(Target.OFFSCREEN, Msg.RELEASE, { tabId });
  return afterRelease(tabId, remaining);
}

/**
 * @param {number} tabId
 * @param {number} remaining Tabs still under control.
 */
async function afterRelease(tabId, remaining) {
  await cancelSleep(tabId, { restore: false });
  await chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
  if (remaining === 0 && pendingCaptures.size === 0) await closeOffscreenDocument();
  return { ok: true };
}

/**
 * @param {number} tabId
 * @param {number} volume
 */
async function setBadge(tabId, volume) {
  await paintBadge(tabId, volume > Volume.DEFAULT ? BADGE.boost : BADGE.normal);
  await chrome.action.setBadgeText({ tabId, text: String(volume) });
}

/**
 * @param {number} tabId
 * @param {{ background: string, text: string }} colors
 */
async function paintBadge(tabId, colors) {
  await chrome.action.setBadgeBackgroundColor({ tabId, color: colors.background });
  await chrome.action.setBadgeTextColor({ tabId, color: colors.text });
}

/**
 * Shows "!" on the toolbar button for a moment, so a shortcut that can't work
 * on this page (such as a browser settings page) doesn't fail silently.
 * @param {number} tabId
 */
async function flashErrorBadge(tabId) {
  try {
    const previous = await chrome.action.getBadgeText({ tabId });
    await paintBadge(tabId, BADGE.error);
    await chrome.action.setBadgeText({ tabId, text: '!' });
    await new Promise((resolve) => setTimeout(resolve, BADGE_ERROR_MS));
    if ((await chrome.action.getBadgeText({ tabId })) !== '!') return;
    await chrome.action.setBadgeText({ tabId, text: previous });
    await paintBadge(tabId, Number(previous) > Volume.DEFAULT ? BADGE.boost : BADGE.normal);
  } catch {
    // The tab may have closed meanwhile.
  }
}

async function hasOffscreenDocument() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
  });
  return contexts.length > 0;
}

async function ensureOffscreenDocument() {
  if (await hasOffscreenDocument()) return;
  creatingOffscreen ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: [chrome.offscreen.Reason.USER_MEDIA],
      justification:
        'Processes tab audio captured with chrome.tabCapture (volume, mono, night mode, automatic level, balance).',
    })
    .finally(() => {
      creatingOffscreen = null;
    });
  await creatingOffscreen;
}

async function closeOffscreenDocument() {
  if (await hasOffscreenDocument()) await chrome.offscreen.closeDocument();
}
