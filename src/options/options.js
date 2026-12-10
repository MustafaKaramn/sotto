/**
 * Settings page. Every choice is saved the moment it is made; the popup, the
 * welcome page and the service worker read the same storage keys.
 */
import { followTheme, localize } from '../shared/page.js';
import {
  DEFAULT_SHORTCUT_STEP,
  Msg,
  SHORTCUT_STEPS,
  StorageKey,
  THEMES,
  Target,
  send,
} from '../shared/protocol.js';

const REVIEW_URL =
  'https://chromewebstore.google.com/detail/okidoacdfcfididhnajcbeeehpboojhj/reviews';

/** @param {string} key */
const i18n = (key) => chrome.i18n.getMessage(key);

void followTheme();
localize(document);
document.documentElement.lang = chrome.i18n.getUILanguage();
document.title = `Sotto – ${i18n('settingsTitle')}`;
const version = document.getElementById('version');
if (version) version.textContent = `v${chrome.runtime.getManifest().version}`;
document.getElementById('rate')?.setAttribute('href', REVIEW_URL);
document.getElementById('shortcuts')?.addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

setUpOutputDevices();

/**
 * Chrome names output devices only for pages allowed to use the microphone.
 * Asking for it opens Chrome's prompt; the stream is stopped at once, so
 * nothing is ever heard or recorded.
 */
async function setUpOutputDevices() {
  const button = /** @type {HTMLButtonElement} */ (document.getElementById('output-allow'));
  const status = /** @type {HTMLElement} */ (document.getElementById('output-status'));
  /** @param {PermissionState} state */
  const show = (state) => {
    button.disabled = state === 'granted';
    status.textContent =
      state === 'granted' ? i18n('outputAllowed') : state === 'denied' ? i18n('outputDenied') : '';
  };
  const permission = await navigator.permissions
    .query({ name: /** @type {PermissionName} */ ('microphone') })
    .catch(() => null);
  show(permission?.state ?? 'prompt');
  permission?.addEventListener('change', () => show(permission.state));
  button.addEventListener('click', async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) track.stop();
      show('granted');
    } catch (error) {
      // No microphone at all: Chrome can't grant the permission, so it can't list devices.
      if (/** @type {Error} */ (error)?.name === 'NotFoundError')
        status.textContent = i18n('outputNoMic');
      else show(permission?.state ?? 'denied');
    }
  });
  if (location.hash === '#output') document.getElementById('output')?.scrollIntoView();
}

const percent = new Intl.NumberFormat(chrome.i18n.getUILanguage(), { style: 'percent' });
const stepGroup = /** @type {HTMLElement} */ (document.getElementById('step'));
for (const step of SHORTCUT_STEPS) {
  const label = document.createElement('label');
  label.className = 'key';
  label.innerHTML = '<input type="radio" name="step" /><span></span>';
  const input = /** @type {HTMLInputElement} */ (label.querySelector('input'));
  input.value = String(step);
  /** @type {HTMLElement} */ (label.querySelector('span')).textContent = percent.format(step / 100);
  stepGroup.append(label);
}

const stored = await chrome.storage.local.get([
  StorageKey.THEME,
  StorageKey.SHORTCUT_STEP,
  StorageKey.LIMITER,
]);
const storedTheme = String(stored[StorageKey.THEME]);
const theme = THEMES.includes(storedTheme) ? storedTheme : 'system';
const storedStep = Number(stored[StorageKey.SHORTCUT_STEP]);
const step = SHORTCUT_STEPS.includes(storedStep) ? storedStep : DEFAULT_SHORTCUT_STEP;
const limiterOn = stored[StorageKey.LIMITER] ?? true;

choose('theme', theme, (value) => chrome.storage.local.set({ [StorageKey.THEME]: value }));
choose('step', String(step), (value) =>
  chrome.storage.local.set({ [StorageKey.SHORTCUT_STEP]: Number(value) }),
);
// The service worker owns the limiter setting, so a tab playing right now
// hears the change at once.
choose('limiter', limiterOn ? 'on' : 'off', (value) =>
  send(Target.BACKGROUND, Msg.SET_LIMITER, { enabled: value === 'on' }),
);

/**
 * Checks the stored choice in a radio group and saves every new one.
 * @param {string} name
 * @param {string} current
 * @param {(value: string) => Promise<unknown>} save
 */
function choose(name, current, save) {
  const inputs = /** @type {NodeListOf<HTMLInputElement>} */ (
    document.querySelectorAll(`input[name="${name}"]`)
  );
  for (const input of inputs) {
    input.checked = input.value === current;
    input.addEventListener('change', async () => {
      await save(input.value);
      announce(i18n('settingSaved'));
    });
  }
}

/** @param {string} text */
function announce(text) {
  const status = document.getElementById('status');
  if (!status) return;
  status.textContent = '';
  requestAnimationFrame(() => (status.textContent = text));
}
