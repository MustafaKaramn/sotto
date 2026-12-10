/**
 * First-run page: how to pin Sotto, a tour of the panel's controls, what the
 * sharing icon means, and shortcuts. Updates link to its tour.
 */
import { followTheme, localize } from '../shared/page.js';

void followTheme();
localize(document);
document.documentElement.lang = chrome.i18n.getUILanguage();
/** @param {string} key */
const i18n = (key) => chrome.i18n.getMessage(key);
document.title = `Sotto – ${i18n('welcomeTitle')}`;

document.getElementById('shortcuts')?.addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

/** A control's tooltip without its leading name ("Mono audio: …"), as a sentence. */
const withoutName = (/** @type {string} */ text) => {
  const rest = text.replace(/^[^:：]+[:：]\s*/, '');
  return rest.charAt(0).toLocaleUpperCase() + rest.slice(1);
};

/** The panel's controls, top to bottom, named as the popup names them. */
const tour = [
  ['mono', withoutName(i18n('monoHint'))],
  ['night', withoutName(i18n('nightHint'))],
  ['bass', withoutName(i18n('bassHint'))],
  ['level', withoutName(i18n('levelHint'))],
  ['eqTitle', i18n('welcomeEqBody')],
  ['sleepTitle', i18n('sleepHint')],
  ['duckTitle', i18n('duckHint')],
  ['outputTitle', i18n('outputHint')],
  ['reset', i18n('welcomeResetBody')],
];
const list = document.getElementById('tour-list');
for (const [name, body] of tour) {
  const item = document.createElement('div');
  item.className = 'tour__item';
  const term = document.createElement('dt');
  term.textContent = i18n(name);
  const description = document.createElement('dd');
  description.textContent = body;
  item.append(term, description);
  list?.append(item);
}
if (location.hash === '#tour') document.getElementById('tour')?.scrollIntoView();

// The display's meter rises once on arrival, like a component powering on.
const meter = document.getElementById('meter');
for (let i = 0; i < 20; i++) {
  const segment = document.createElement('i');
  segment.style.setProperty('--i', String(i));
  meter?.append(segment);
}
