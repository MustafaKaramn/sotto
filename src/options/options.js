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
