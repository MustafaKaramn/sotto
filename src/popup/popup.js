import {
  Balance,
  DEFAULT_SETTINGS,
  Msg,
  SLEEP_MINUTES,
  StorageKey,
  Target,
  VOLUME_PRESETS,
  Volume,
  clampVolume,
  isDefault,
  send,
  toSettings,
} from '../shared/protocol.js';
import { followTheme, localize } from '../shared/page.js';
import { ALL_SITES, getPausedTabIds, setTabPlaying } from '../shared/media.js';
import { SILENCE_DB, nextMeterLevel } from '../shared/meter.js';
import { EQ_BANDS, EQ_PRESETS, EQ_RANGE, isFlat, matchPreset, toGains } from '../shared/eq.js';
import { UNITY_POSITION, positionToVolume, volumeToPosition } from '../shared/volume-scale.js';

/**
 * @typedef {import('../shared/protocol.js').Settings} Settings
 * @typedef {import('../shared/protocol.js').ControlledTab} ControlledTab
 */

const SLIDER_STEPS = 1000;
/** Pointer drags that land this close to 100% snap onto it. */
const SNAP_DISTANCE = 4;
const WHEEL_STEP = 5;
/** Volume steps for keys on a focused slider. */
const KEY_STEPS = /** @type {Record<string, number>} */ ({
  ArrowUp: 1,
  ArrowRight: 1,
  ArrowDown: -1,
  ArrowLeft: -1,
  PageUp: 10,
  PageDown: -10,
});
/** How often the popup reads the level meter and the limiter, in ms. */
const LEVEL_POLL_MS = 50;
/** The meter's segments light from METER_FLOOR_DB up, METER_STEP_DB apart. */
const METER_SEGMENTS = 24;
const METER_FLOOR_DB = -42;
const METER_STEP_DB = 2;
/** Segments at or above this level show that the limiter is near or at work. */
const METER_HOT_DB = -1;
/** How fast the meter falls back after a peak, in dB per reading. */
const METER_FALL_DB = 1.5;
/** Balance drags this close to the centre snap onto it. */
const BALANCE_SNAP = 6;
/** Pages whose audio the browser lets extensions capture... */
const CAPTURABLE_URL = /^(https?|file):/;
/** ...except the extension stores, which browsers protect from extensions. */
const STORE_URL =
  /^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore|microsoftedge\.microsoft\.com\/addons)/;

/** Sotto's id on the Chrome Web Store; other builds (Edge, unpacked) don't ask for ratings. */
const CHROME_STORE_ID = 'okidoacdfcfididhnajcbeeehpboojhj';
const REVIEW_URL = `https://chromewebstore.google.com/detail/${CHROME_STORE_ID}/reviews`;
const FEEDBACK_URL = 'https://github.com/MustafaKaramn/sotto/issues/new';
/** Days of use before Sotto asks, once, whether it is useful. */
const RATING_AFTER_DAYS = 5;

/** @param {string} key */
const i18n = (key) => chrome.i18n.getMessage(key);

/**
 * Turns a capture error into something the user can act on.
 * @param {unknown} error
 */
function describeError(error) {
  const message = String(/** @type {Error} */ (error)?.message ?? error);
  // Chrome refuses a second capture of a tab, e.g. by another audio extension.
  if (/active stream/i.test(message)) return i18n('noticeBusy');
  return i18n('noticeFailed');
}

/**
 * One tab's settings as seen by the popup. Updates are optimistic: the UI
 * changes at once, and requests go out one at a time per tab with only the
 * latest wish kept, so fast slider drags never pile up or race a release.
 */
class TabController {
  /** @type {'update' | 'release' | null} */
  #pending = null;
  #busy = false;

  /**
   * @param {number} tabId
   * @param {Settings} settings
   * @param {boolean} engaged Whether the tab is already under control.
   * @param {{ onChange: () => void, onError: (error: unknown) => void }} hooks
   */
  constructor(tabId, settings, engaged, hooks) {
    this.tabId = tabId;
    /** @type {Settings} */
    this.settings = toSettings(settings);
    this.engaged = engaged;
    this.hooks = hooks;
  }

  /** @param {Partial<Settings>} patch */
  set(patch) {
    this.settings = { ...this.settings, ...patch };
    this.engaged = true;
    this.#queue('update');
  }

  release() {
    if (!this.engaged) return;
    this.settings = { ...DEFAULT_SETTINGS };
    this.engaged = false;
    this.#queue('release');
  }

  /** @param {'update' | 'release'} op */
  #queue(op) {
    this.#pending = op;
    this.hooks.onChange();
    void this.#flush();
  }

  async #flush() {
    if (this.#busy) return;
    this.#busy = true;
    while (this.#pending) {
      const op = this.#pending;
      this.#pending = null;
      try {
        if (op === 'update') {
          await send(Target.BACKGROUND, Msg.UPDATE, { tabId: this.tabId, settings: this.settings });
        } else {
          await send(Target.BACKGROUND, Msg.RELEASE, { tabId: this.tabId });
        }
      } catch (error) {
        if (op === 'update') {
          this.#pending = null;
          this.settings = { ...DEFAULT_SETTINGS };
          this.engaged = false;
          this.hooks.onChange();
        }
        this.hooks.onError(error);
      }
    }
    this.#busy = false;
  }
}

const ui = {
  favicon: /** @type {HTMLImageElement} */ (document.getElementById('tab-icon')),
  title: /** @type {HTMLElement} */ (document.getElementById('tab-title')),
  status: /** @type {HTMLElement} */ (document.getElementById('status')),
  display: /** @type {HTMLElement} */ (document.getElementById('display')),
  meter: /** @type {HTMLElement} */ (document.getElementById('meter')),
  hint: /** @type {HTMLElement} */ (document.getElementById('hint')),
  lampMono: /** @type {HTMLElement} */ (document.getElementById('lamp-mono')),
  lampNight: /** @type {HTMLElement} */ (document.getElementById('lamp-night')),
  lampBass: /** @type {HTMLElement} */ (document.getElementById('lamp-bass')),
  lampLevel: /** @type {HTMLElement} */ (document.getElementById('lamp-level')),
  limiter: /** @type {HTMLButtonElement} */ (document.getElementById('limiter')),
  value: /** @type {HTMLOutputElement} */ (document.getElementById('volume-value')),
  volume: /** @type {HTMLInputElement} */ (document.getElementById('volume')),
  mono: /** @type {HTMLButtonElement} */ (document.getElementById('mono')),
  night: /** @type {HTMLButtonElement} */ (document.getElementById('night')),
  bass: /** @type {HTMLButtonElement} */ (document.getElementById('bass')),
  level: /** @type {HTMLButtonElement} */ (document.getElementById('level')),
  duck: /** @type {HTMLButtonElement} */ (document.getElementById('duck')),
  duckState: /** @type {HTMLElement} */ (document.getElementById('duck-state')),
  scale: /** @type {HTMLElement} */ (document.getElementById('scale')),
  balance: /** @type {HTMLInputElement} */ (document.getElementById('balance')),
  reset: /** @type {HTMLButtonElement} */ (document.getElementById('reset')),
  release: /** @type {HTMLButtonElement} */ (document.getElementById('release')),
  notice: /** @type {HTMLElement} */ (document.getElementById('notice')),
  shortcuts: /** @type {HTMLButtonElement} */ (document.getElementById('shortcuts')),
  others: /** @type {HTMLElement} */ (document.getElementById('others')),
  otherList: /** @type {HTMLUListElement} */ (document.getElementById('other-list')),
  rowTemplate: /** @type {HTMLTemplateElement} */ (document.getElementById('other-row')),
  audible: /** @type {HTMLElement} */ (document.getElementById('audible')),
  audibleList: /** @type {HTMLUListElement} */ (document.getElementById('audible-list')),
  audibleTemplate: /** @type {HTMLTemplateElement} */ (document.getElementById('audible-row')),
  rating: /** @type {HTMLElement} */ (document.getElementById('rating')),
  ratingYes: /** @type {HTMLButtonElement} */ (document.getElementById('rating-yes')),
  ratingNo: /** @type {HTMLButtonElement} */ (document.getElementById('rating-no')),
  ratingClose: /** @type {HTMLButtonElement} */ (document.getElementById('rating-close')),
};

/** Tabs Sotto paused, so their rows offer play. Filled in by main(). */
let pausedTabs = new Set();

main().catch((error) => {
  console.error(error);
  showNotice(i18n('noticeFailed'));
});

async function main() {
  void followTheme();
  localize(document);
  document.documentElement.lang = chrome.i18n.getUILanguage();
  document.documentElement.style.setProperty('--unity', String(UNITY_POSITION));

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  pausedTabs = new Set(await getPausedTabIds());
  /** @type {{ tabs: ControlledTab[], limiting: boolean, limiterEnabled: boolean, sleep: Record<string, number> }} */
  const { tabs, limiting, limiterEnabled, sleep } = await send(Target.BACKGROUND, Msg.GET_STATE);

  setUpCurrentTab(
    tab,
    tabs.find((controlled) => controlled.tabId === tab.id),
    tab.id === undefined ? undefined : sleep?.[tab.id],
  );
  setUpOtherTabs(tabs.filter((controlled) => controlled.tabId !== tab.id));
  await setUpAudibleTabs(new Set([tab.id, ...tabs.map((controlled) => controlled.tabId)]));
  void setUpWhatsNew().then((shown) => {
    if (!shown) void setUpRating();
  });
  showLimiter(limiting, limiterEnabled);
  ui.limiter.addEventListener('click', toggleLimiter);
  await showShortcuts();
}

/** Adds the assigned keyboard shortcuts to the tooltips of what they control. */
async function showShortcuts() {
  const commands = await chrome.commands.getAll();
  /** @param {string} name */
  const key = (name) => commands.find((command) => command.name === name)?.shortcut;

  /**
   * @param {HTMLElement} element
   * @param {(string | undefined)[]} keys
   */
  const hint = (element, keys) => {
    const assigned = keys.filter(Boolean);
    if (assigned.length) element.title = `${element.title} (${assigned.join(' / ')})`.trim();
  };
  hint(ui.volume, [key('volume-up'), key('volume-down')]);
  hint(ui.mono, [key('toggle-mono')]);
  hint(ui.night, [key('toggle-night')]);
  hint(ui.bass, [key('toggle-bass')]);
  hint(ui.level, [key('toggle-level')]);
  hint(ui.duck, [key('toggle-duck')]);
  hint(ui.reset, [key('reset')]);
  hint(ui.release, [key('release')]);

  ui.shortcuts.addEventListener('click', () => {
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
    window.close();
  });
  document.getElementById('settings')?.addEventListener('click', () => {
    void chrome.runtime.openOptionsPage();
    window.close();
  });
}

/**
 * Drives the display's level meter and limiter lamp from the audio engine
 * while the popup is open and the tab is controlled.
 * @param {number} tabId
 * @param {() => boolean} engaged
 */
function startLevelMeter(tabId, engaged) {
  const segments = Array.from({ length: METER_SEGMENTS }, (_, index) => {
    const segment = document.createElement('i');
    segment.toggleAttribute('data-hot', METER_FLOOR_DB + index * METER_STEP_DB >= METER_HOT_DB);
    ui.meter.append(segment);
    return segment;
  });
  let shown = SILENCE_DB;
  let busy = false;

  setInterval(async () => {
    if (busy) return;
    busy = true;
    /** @type {unknown} */
    let peak = SILENCE_DB;
    let limiting = false;
    if (engaged()) {
      try {
        ({ peak, limiting } = await send(Target.OFFSCREEN, Msg.GET_LEVEL, { tabId }));
      } catch {
        // The engine is starting or has just closed.
      }
    }
    busy = false;
    shown = nextMeterLevel(shown, peak, METER_FALL_DB);
    segments.forEach((segment, index) => {
      segment.toggleAttribute('data-lit', shown >= METER_FLOOR_DB + index * METER_STEP_DB);
    });
    showLimiter(limiting, isLimiterEnabled());
  }, LEVEL_POLL_MS);
}

/** The limiter is global: turning it off lets boosted audio clip on every tab. */
function toggleLimiter() {
  const enabled = !isLimiterEnabled();
  showLimiter(false, enabled);
  send(Target.BACKGROUND, Msg.SET_LIMITER, { enabled }).catch(console.error);
}

function isLimiterEnabled() {
  return ui.limiter.getAttribute('aria-pressed') !== 'false';
}

/**
 * @param {boolean} limiting
 * @param {boolean} enabled
 */
function showLimiter(limiting, enabled) {
  ui.limiter.setAttribute('aria-pressed', String(enabled));
  ui.limiter.toggleAttribute('data-on', enabled && limiting);
  // Off says so in words, so it is never mistaken for "on, but idle".
  ui.limiter.textContent = i18n(enabled ? 'limiter' : 'limiterOffLamp');
  ui.limiter.title = i18n(enabled ? 'limiterHintOn' : 'limiterHintOff');
}

/**
 * @param {chrome.tabs.Tab} tab
 * @param {ControlledTab | undefined} controlled
 * @param {number | undefined} sleepEndsAt When the tab's sleep timer ends, if it has one.
 */
function setUpCurrentTab(tab, controlled, sleepEndsAt) {
  ui.title.textContent = tab.title || tab.url || '';
  showFavicon(ui.favicon, tab.favIconUrl);
  setUpSlider(ui.volume);
  const presetButtons = createScaleMarks();

  const url = tab.url ?? '';
  if (tab.id === undefined || !CAPTURABLE_URL.test(url) || STORE_URL.test(url)) {
    const controls = [
      ui.volume,
      ui.mono,
      ui.night,
      ui.bass,
      ui.level,
      ui.duck,
      ui.balance,
      ui.reset,
      ui.release,
    ];
    for (const control of [...controls, ...presetButtons]) {
      control.disabled = true;
    }
    void setUpEqualizer(null);
    ui.duckState.textContent = i18n('sleepOff');
    setUpSleep(null);
    void setUpOutput(null);
    ui.status.textContent = i18n('statusIdle');
    ui.limiter.disabled = true;
    ui.hint.hidden = true;
    renderSlider(ui.volume, Volume.DEFAULT);
    renderBalance(ui.balance, Balance.CENTER);
    showNotice(i18n('noticeRestricted'));
    return;
  }

  const controller = new TabController(tab.id, controlled ?? DEFAULT_SETTINGS, !!controlled, {
    onChange: render,
    onError(error) {
      console.error(error);
      showNotice(describeError(error));
    },
  });

  const equalizer = setUpEqualizer(controller);
  const sleep = setUpSleep(controller, sleepEndsAt);
  const output = setUpOutput(controller);

  function render() {
    void equalizer.then((eq) => eq.render());
    sleep.render();
    void output.then((out) => out.render());
    const { volume, mono, night, bass, level, duck, balance } = controller.settings;
    renderSlider(ui.volume, volume);
    renderBalance(ui.balance, balance);
    for (const button of presetButtons) {
      button.setAttribute('aria-pressed', String(Number(button.value) === volume));
    }
    ui.value.textContent = String(volume);
    ui.display.dataset.state = controller.engaged ? 'active' : 'idle';
    ui.lampMono.toggleAttribute('data-on', mono);
    ui.lampNight.toggleAttribute('data-on', night);
    ui.lampBass.toggleAttribute('data-on', bass);
    ui.lampLevel.toggleAttribute('data-on', level);
    ui.mono.setAttribute('aria-pressed', String(mono));
    ui.night.setAttribute('aria-pressed', String(night));
    ui.bass.setAttribute('aria-pressed', String(bass));
    ui.level.setAttribute('aria-pressed', String(level));
    ui.duck.setAttribute('aria-pressed', String(duck));
    ui.duckState.textContent = i18n(duck ? 'duckOn' : 'sleepOff');
    ui.duckState.toggleAttribute('data-on', duck);
    ui.reset.disabled = !controller.engaged || isDefault(controller.settings);
    ui.release.disabled = !controller.engaged;
    ui.status.textContent = i18n(controller.engaged ? 'statusActive' : 'statusIdle');
  }

  bindSlider(ui.volume, controller);
  ui.mono.addEventListener('click', () => controller.set({ mono: !controller.settings.mono }));
  ui.night.addEventListener('click', () => controller.set({ night: !controller.settings.night }));
  ui.bass.addEventListener('click', () => controller.set({ bass: !controller.settings.bass }));
  ui.level.addEventListener('click', () => controller.set({ level: !controller.settings.level }));
  ui.duck.addEventListener('click', () => controller.set({ duck: !controller.settings.duck }));
  for (const button of presetButtons) {
    button.addEventListener('click', () => controller.set({ volume: Number(button.value) }));
  }
  bindBalance(ui.balance, controller);
  ui.reset.addEventListener('click', () =>
    controller.set({ ...DEFAULT_SETTINGS, output: controller.settings.output }),
  );
  ui.release.addEventListener('click', () => controller.release());
  startLevelMeter(tab.id, () => controller.engaged);
  render();
}

/**
 * The output device: a folded row with the device in use, and the devices to
 * choose from. Chrome lists devices by name only to extensions allowed to use
 * the microphone, so until then the panel explains that and links to the
 * settings page, where the user can allow it.
 * @param {TabController | null} controller
 * @returns {Promise<{ render: () => void }>}
 */
async function setUpOutput(controller) {
  const toggle = /** @type {HTMLButtonElement} */ (document.getElementById('output-toggle'));
  const panel = /** @type {HTMLElement} */ (document.getElementById('output-panel'));
  const current = /** @type {HTMLElement} */ (document.getElementById('output-current'));
  const list = /** @type {HTMLElement} */ (document.getElementById('output-list'));
  const ask = /** @type {HTMLElement} */ (document.getElementById('output-ask'));

  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
  });
  document.getElementById('output-allow')?.addEventListener('click', () => {
    void chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html#output') });
    window.close();
  });

  const devices = (await navigator.mediaDevices.enumerateDevices()).filter(
    (device) =>
      device.kind === 'audiooutput' &&
      device.label &&
      !['', 'default', 'communications'].includes(device.deviceId),
  );
  ask.hidden = devices.length > 0;
  list.hidden = devices.length === 0;

  /** @type {[string, HTMLButtonElement][]} */
  const options = [
    ['', i18n('outputDefault')],
    ...devices.map((device) => [device.deviceId, device.label]),
  ].map(([id, label]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'eq__preset';
    button.textContent = label;
    button.title = label;
    button.disabled = !controller;
    button.addEventListener('click', () => controller?.set({ output: id }));
    list.append(button);
    return [id, button];
  });

  function render() {
    const id = controller?.settings.output ?? '';
    const chosen = options.find(([option]) => option === id);
    current.textContent = chosen ? (chosen[1].textContent ?? '') : i18n('outputDefault');
    current.toggleAttribute('data-on', id !== '');
    for (const [option, button] of options) {
      button.setAttribute('aria-pressed', String(option === id));
    }
  }

  render();
  return { render };
}

/**
 * The sleep timer: a folded row like the equalizer's, with the time left.
 * @param {TabController | null} controller
 * @param {number} [endsAt]
 */
function setUpSleep(controller, endsAt) {
  const toggle = /** @type {HTMLButtonElement} */ (document.getElementById('sleep-toggle'));
  const panel = /** @type {HTMLElement} */ (document.getElementById('sleep-panel'));
  const current = /** @type {HTMLElement} */ (document.getElementById('sleep-current'));
  const group = /** @type {HTMLElement} */ (document.getElementById('sleep-options'));
  /** @type {number | null} */
  let ends = endsAt ?? null;

  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
  });

  /** @param {number} minutes 0 turns the timer off. */
  const choose = async (minutes) => {
    if (!controller) return;
    // Asked now, while the click still counts, so the timer can pause the tab
    // at the end; without it, the tab's volume goes to 0 instead.
    if (minutes && !(await chrome.permissions.contains(ALL_SITES))) {
      await chrome.permissions.request(ALL_SITES).catch(() => false);
    }
    if (minutes && !controller.engaged) controller.set({});
    try {
      const { endsAt: next } = await send(Target.BACKGROUND, Msg.SET_SLEEP, {
        tabId: controller.tabId,
        minutes,
      });
      ends = next;
    } catch (error) {
      console.error(error);
      showNotice(i18n('noticeFailed'));
    }
    render();
  };

  /** @type {[number, HTMLButtonElement][]} */
  const options = [0, ...SLEEP_MINUTES].map((minutes) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'eq__preset';
    button.textContent = minutes
      ? chrome.i18n.getMessage('sleepMinutes', [String(minutes)])
      : i18n('sleepOff');
    button.disabled = !controller;
    button.addEventListener('click', () => void choose(minutes));
    group.append(button);
    return [minutes, button];
  });

  function render() {
    // Releasing the tab ends its timer too.
    if (ends !== null && (!controller?.engaged || ends <= Date.now())) ends = null;
    const left = ends === null ? 0 : Math.max(1, Math.ceil((ends - Date.now()) / 60_000));
    current.textContent = left
      ? chrome.i18n.getMessage('sleepLeft', [String(left)])
      : i18n('sleepOff');
    current.toggleAttribute('data-on', left > 0);
    for (const [minutes, button] of options) {
      button.setAttribute('aria-pressed', String(minutes === 0 ? !left : false));
    }
  }

  render();
  setInterval(render, 15_000);
  return { render };
}

/**
 * The equalizer panel: a row that names the curve in use and opens the
 * panel, presets, and one small fader per band. With no controller (a page
 * Sotto can't control) everything is shown but disabled.
 * @param {TabController | null} controller
 * @returns {Promise<{ render: () => void }>}
 */
async function setUpEqualizer(controller) {
  const toggle = /** @type {HTMLButtonElement} */ (document.getElementById('eq-toggle'));
  const panel = /** @type {HTMLElement} */ (document.getElementById('eq-panel'));
  const current = /** @type {HTMLElement} */ (document.getElementById('eq-current'));
  const presetGroup = /** @type {HTMLElement} */ (document.getElementById('eq-presets'));
  const bandGroup = /** @type {HTMLElement} */ (document.getElementById('eq-bands'));
  const stored = await chrome.storage.local.get([StorageKey.EQ_OPEN, StorageKey.EQ_CUSTOM]);
  let custom = toGains(stored[StorageKey.EQ_CUSTOM]);

  /** @param {boolean} open */
  const showPanel = (open) => {
    toggle.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
  };
  showPanel(stored[StorageKey.EQ_OPEN] === true);
  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    showPanel(open);
    void chrome.storage.local.set({ [StorageKey.EQ_OPEN]: open });
  });

  /** @type {[string | null, HTMLButtonElement][]} */
  const presets = [...Object.keys(EQ_PRESETS), null].map((id) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'eq__preset';
    button.textContent = presetName(id);
    button.disabled = !controller;
    button.addEventListener('click', () => {
      controller?.set({ eq: id ? [...EQ_PRESETS[id]] : [...custom] });
    });
    presetGroup.append(button);
    return [id, button];
  });

  /** Saves the user's own curve shortly after they stop dragging. */
  let saveTimer = 0;
  const faders = EQ_BANDS.map(({ frequency, label }, index) => {
    const band = document.createElement('label');
    band.className = 'eq__band';
    const fader = document.createElement('input');
    fader.type = 'range';
    fader.className = 'eq__fader';
    fader.min = String(-EQ_RANGE);
    fader.max = String(EQ_RANGE);
    fader.step = '1';
    fader.disabled = !controller;
    fader.setAttribute('aria-label', `${frequency} Hz`);
    fader.title = i18n('eqBandHint');
    const freq = document.createElement('span');
    freq.className = 'eq__freq';
    freq.textContent = label;
    freq.setAttribute('aria-hidden', 'true');
    band.append(fader, freq);
    bandGroup.append(band);

    /** @param {number} gain */
    const setGain = (gain) => {
      if (!controller) return;
      const eq = [...controller.settings.eq];
      eq[index] = gain;
      controller.set({ eq });
      if (matchPreset(eq) === null) {
        custom = eq;
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
          void chrome.storage.local.set({ [StorageKey.EQ_CUSTOM]: custom });
        }, 300);
      }
    };
    fader.addEventListener('input', () => setGain(Number(fader.value)));
    fader.addEventListener('dblclick', () => setGain(0));
    return fader;
  });

  function render() {
    const eq = controller?.settings.eq ?? EQ_PRESETS.flat;
    const match = matchPreset(eq);
    current.textContent = presetName(match);
    current.toggleAttribute('data-on', !isFlat(eq));
    for (const [id, button] of presets) button.setAttribute('aria-pressed', String(id === match));
    faders.forEach((fader, index) => {
      const gain = eq[index];
      fader.value = String(gain);
      fader.style.setProperty('--fill', String((gain + EQ_RANGE) / (2 * EQ_RANGE)));
      fader.setAttribute('aria-valuetext', `${gain > 0 ? '+' : ''}${gain} dB`);
    });
  }
  render();
  return { render };
}

/** @param {string | null} id A preset id, or null for the user's own curve. */
function presetName(id) {
  return i18n(id ? `eq${id[0].toUpperCase()}${id.slice(1)}` : 'eqCustom');
}

/** @param {ControlledTab[]} tabs */
function setUpOtherTabs(tabs) {
  ui.others.hidden = tabs.length === 0;
  for (const tab of tabs) ui.otherList.append(createOtherRow(tab));
}

/** @param {ControlledTab} tab */
function createOtherRow(tab) {
  const row = /** @type {HTMLLIElement} */ (
    ui.rowTemplate.content.firstElementChild?.cloneNode(true)
  );
  localize(row);

  const focusButton = /** @type {HTMLButtonElement} */ (row.querySelector('.row__tab'));
  const favicon = /** @type {HTMLImageElement} */ (row.querySelector('.favicon'));
  const title = /** @type {HTMLElement} */ (row.querySelector('.row__title'));
  const value = /** @type {HTMLElement} */ (row.querySelector('.row__value'));
  const releaseButton = /** @type {HTMLButtonElement} */ (row.querySelector('.row__release'));
  const slider = /** @type {HTMLInputElement} */ (row.querySelector('.slider'));

  title.textContent = tab.title;
  showFavicon(favicon, tab.favIconUrl);
  setUpSlider(slider);

  const controller = new TabController(tab.tabId, tab, true, {
    onChange: render,
    onError: console.error,
  });

  function render() {
    if (!controller.engaged) {
      row.remove();
      ui.others.hidden = ui.otherList.childElementCount === 0;
      return;
    }
    const { volume, mono, night, bass, level, duck, balance } = controller.settings;
    renderSlider(slider, volume);
    const flags = [
      mono && i18n('mono'),
      night && i18n('night'),
      bass && i18n('bass'),
      level && i18n('level'),
      duck && i18n('duckTitle'),
      !isFlat(controller.settings.eq) && presetName(matchPreset(controller.settings.eq)),
      balance !== Balance.CENTER && describeBalance(balance),
    ].filter(Boolean);
    value.textContent = [`${volume}%`, ...flags].join(' · ');
  }

  bindSlider(slider, controller);
  focusButton.addEventListener('click', () => focusTab(tab.tabId));
  releaseButton.addEventListener('click', () => controller.release());
  setUpPlayButton(row, tab.tabId, pausedTabs.has(tab.tabId));
  render();
  return row;
}

/** @returns {HTMLButtonElement[]} The scale's marks; each one jumps to its level. */
function createScaleMarks() {
  return VOLUME_PRESETS.map((volume) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'scale__mark';
    button.value = String(volume);
    button.textContent = String(volume);
    button.setAttribute('aria-label', `${volume}%`);
    button.style.setProperty('--at', String(volumeToPosition(volume)));
    button.toggleAttribute('data-boost', volume > Volume.DEFAULT);
    button.setAttribute('aria-pressed', 'false');
    ui.scale.append(button);
    return button;
  });
}

/**
 * Lists the other tabs that are playing sound, so the user can jump to one or
 * mute it. Sotto can only take control of the tab the popup was opened on.
 * @param {Set<number | undefined>} exclude Tabs already shown above.
 */
async function setUpAudibleTabs(exclude) {
  const audible = await chrome.tabs.query({ audible: true });
  // Tabs Sotto paused are silent now, but stay listed so they can be resumed.
  const paused = await Promise.all(
    [...pausedTabs]
      .filter((id) => !audible.some((tab) => tab.id === id))
      .map((id) => chrome.tabs.get(id)),
  );
  const tabs = [...audible, ...paused].filter((tab) => !exclude.has(tab.id));
  ui.audible.hidden = tabs.length === 0;
  for (const tab of tabs) ui.audibleList.append(createAudibleRow(tab));
}

/** @param {chrome.tabs.Tab} tab */
function createAudibleRow(tab) {
  const row = /** @type {HTMLLIElement} */ (
    ui.audibleTemplate.content.firstElementChild?.cloneNode(true)
  );
  localize(row);
  const tabId = /** @type {number} */ (tab.id);
  const focusButton = /** @type {HTMLButtonElement} */ (row.querySelector('.row__tab'));
  const favicon = /** @type {HTMLImageElement} */ (row.querySelector('.favicon'));
  const title = /** @type {HTMLElement} */ (row.querySelector('.row__title'));
  const muteButton = /** @type {HTMLButtonElement} */ (row.querySelector('.row__mute'));

  title.textContent = tab.title || tab.url || '';
  showFavicon(favicon, tab.favIconUrl);

  /** @param {boolean} muted */
  const renderMuted = (muted) => {
    muteButton.setAttribute('aria-pressed', String(muted));
    const label = i18n(muted ? 'unmuteTab' : 'muteTab');
    muteButton.title = label;
    muteButton.setAttribute('aria-label', label);
  };
  renderMuted(tab.mutedInfo?.muted ?? false);

  focusButton.addEventListener('click', () => focusTab(tabId));
  setUpPlayButton(row, tabId, pausedTabs.has(tabId));
  muteButton.addEventListener('click', async () => {
    const muted = muteButton.getAttribute('aria-pressed') !== 'true';
    renderMuted(muted);
    try {
      await chrome.tabs.update(tabId, { muted });
    } catch (error) {
      console.error(error);
      renderMuted(!muted);
    }
  });
  return row;
}

/**
 * Wires a row's play/pause button. If the tab has no media Sotto can reach,
 * the button goes back to how it was.
 * @param {HTMLElement} row
 * @param {number} tabId
 * @param {boolean} paused
 */
function setUpPlayButton(row, tabId, paused) {
  const button = /** @type {HTMLButtonElement} */ (row.querySelector('.row__play'));
  /** @param {boolean} isPaused */
  const render = (isPaused) => {
    button.setAttribute('aria-pressed', String(isPaused));
    const label = i18n(isPaused ? 'playTab' : 'pauseTab');
    button.title = label;
    button.setAttribute('aria-label', label);
  };
  render(paused);
  button.addEventListener('click', async () => {
    const pause = button.getAttribute('aria-pressed') !== 'true';
    render(pause);
    try {
      if (!(await setTabPlaying(tabId, !pause))) render(!pause);
    } catch (error) {
      console.error(error);
      render(!pause);
    }
  });
}

/** Asks once, after a few days of use, whether Sotto is useful. */
/**
 * After an update that added controls, offers the welcome page's tour once.
 * @returns {Promise<boolean>} Whether it is showing (the rating prompt then waits).
 */
async function setUpWhatsNew() {
  const stored = await chrome.storage.local.get(StorageKey.WHATS_NEW);
  if (!stored[StorageKey.WHATS_NEW]) return false;
  const box = /** @type {HTMLElement} */ (document.getElementById('whats-new'));
  box.hidden = false;
  /** @param {boolean} tour */
  const finish = (tour) => {
    box.hidden = true;
    void chrome.storage.local.remove(StorageKey.WHATS_NEW);
    if (tour) {
      chrome.tabs.create({ url: chrome.runtime.getURL('welcome/welcome.html#tour') });
      window.close();
    }
  };
  document.getElementById('whats-new-tour')?.addEventListener('click', () => finish(true));
  document.getElementById('whats-new-close')?.addEventListener('click', () => finish(false));
  return true;
}

async function setUpRating() {
  if (chrome.runtime.id !== CHROME_STORE_ID) return;
  const stored = await chrome.storage.local.get([StorageKey.USAGE_DAYS, StorageKey.RATING_DONE]);
  const days = /** @type {string[]} */ (stored[StorageKey.USAGE_DAYS] ?? []);
  if (stored[StorageKey.RATING_DONE] || days.length < RATING_AFTER_DAYS) return;

  ui.rating.hidden = false;
  /** @param {string} [url] */
  const finish = (url) => {
    ui.rating.hidden = true;
    void chrome.storage.local.set({ [StorageKey.RATING_DONE]: true });
    if (url) {
      chrome.tabs.create({ url });
      window.close();
    }
  };
  ui.ratingYes.addEventListener('click', () => finish(REVIEW_URL));
  ui.ratingNo.addEventListener('click', () => finish(FEEDBACK_URL));
  ui.ratingClose.addEventListener('click', () => finish());
}

/** @param {HTMLInputElement} slider */
function setUpSlider(slider) {
  slider.min = '0';
  slider.max = String(SLIDER_STEPS);
  slider.step = '1';
}

/**
 * @param {HTMLInputElement} slider
 * @param {TabController} controller
 */
function bindSlider(slider, controller) {
  let dragging = false;
  slider.addEventListener('pointerdown', () => (dragging = true));
  slider.addEventListener('change', () => (dragging = false));

  slider.addEventListener('input', () => {
    let volume = positionToVolume(Number(slider.value) / SLIDER_STEPS);
    if (dragging && Math.abs(volume - Volume.DEFAULT) <= SNAP_DISTANCE) volume = Volume.DEFAULT;
    controller.set({ volume });
  });

  // The native key steps would be fractions of a percent; use whole percents.
  slider.addEventListener('keydown', (event) => {
    const { volume } = controller.settings;
    let next;
    if (event.key in KEY_STEPS) next = volume + KEY_STEPS[event.key];
    else if (event.key === 'Home') next = Volume.MIN;
    else if (event.key === 'End') next = Volume.MAX;
    else return;
    event.preventDefault();
    controller.set({ volume: clampVolume(next) });
  });

  slider.addEventListener(
    'wheel',
    (event) => {
      if (slider.disabled) return;
      event.preventDefault();
      const step = event.deltaY < 0 ? WHEEL_STEP : -WHEEL_STEP;
      const volume = Math.round((controller.settings.volume + step) / WHEEL_STEP) * WHEEL_STEP;
      controller.set({ volume: clampVolume(volume) });
    },
    { passive: false },
  );
}

/**
 * @param {HTMLInputElement} slider
 * @param {TabController} controller
 */
function bindBalance(slider, controller) {
  slider.min = String(Balance.MIN);
  slider.max = String(Balance.MAX);
  slider.step = '1';

  let dragging = false;
  slider.addEventListener('pointerdown', () => (dragging = true));
  slider.addEventListener('change', () => (dragging = false));
  slider.addEventListener('input', () => {
    let balance = Number(slider.value);
    if (dragging && Math.abs(balance - Balance.CENTER) <= BALANCE_SNAP) balance = Balance.CENTER;
    controller.set({ balance });
  });
  slider.addEventListener('dblclick', () => controller.set({ balance: Balance.CENTER }));
  slider.addEventListener(
    'wheel',
    (event) => {
      if (slider.disabled) return;
      event.preventDefault();
      const step = event.deltaY < 0 ? WHEEL_STEP : -WHEEL_STEP;
      const balance = controller.settings.balance + step;
      controller.set({ balance: Math.min(Balance.MAX, Math.max(Balance.MIN, balance)) });
    },
    { passive: false },
  );
}

/**
 * @param {HTMLInputElement} slider
 * @param {number} balance
 */
function renderBalance(slider, balance) {
  slider.value = String(balance);
  slider.style.setProperty('--fill', String((balance - Balance.MIN) / (Balance.MAX - Balance.MIN)));
  slider.setAttribute('aria-valuetext', describeBalance(balance));
}

/** @param {number} balance */
function describeBalance(balance) {
  if (balance === Balance.CENTER) return i18n('balanceCenter');
  return `${i18n(balance < 0 ? 'left' : 'right')} ${Math.abs(balance)}`;
}

/**
 * @param {HTMLInputElement} slider
 * @param {number} volume
 */
function renderSlider(slider, volume) {
  const position = volumeToPosition(volume);
  slider.value = String(Math.round(position * SLIDER_STEPS));
  slider.style.setProperty('--fill', String(position));
  slider.setAttribute('aria-valuetext', `${volume}%`);
}

/**
 * @param {HTMLImageElement} img
 * @param {string | undefined} url
 */
function showFavicon(img, url) {
  if (!url) return;
  img.addEventListener('error', () => (img.hidden = true), { once: true });
  img.src = url;
  img.hidden = false;
}

/** @param {string} text */
function showNotice(text) {
  ui.notice.textContent = text;
  ui.notice.hidden = false;
}

/** @param {number} tabId */
async function focusTab(tabId) {
  const tab = await chrome.tabs.update(tabId, { active: true });
  if (tab) await chrome.windows.update(tab.windowId, { focused: true });
  window.close();
}
