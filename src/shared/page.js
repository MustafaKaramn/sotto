/** Helpers every Sotto page uses: translated text and the colour theme. */
import { StorageKey } from './protocol.js';

/**
 * Fills in translated text: data-i18n sets the text, data-i18n-title the
 * tooltip and data-i18n-label the accessible name.
 * @param {ParentNode} root
 */
export function localize(root) {
  /** @param {string | undefined} key */
  const text = (key) => chrome.i18n.getMessage(key ?? '');
  for (const el of root.querySelectorAll('[data-i18n]')) {
    el.textContent = text(/** @type {HTMLElement} */ (el).dataset.i18n);
  }
  for (const el of root.querySelectorAll('[data-i18n-title]')) {
    const html = /** @type {HTMLElement} */ (el);
    html.title = text(html.dataset.i18nTitle);
  }
  for (const el of root.querySelectorAll('[data-i18n-label]')) {
    const html = /** @type {HTMLElement} */ (el);
    html.setAttribute('aria-label', text(html.dataset.i18nLabel));
  }
}

/**
 * Applies the theme chosen in settings, and keeps following it while the
 * page is open. 'system' (the default) leaves it to the browser.
 */
export async function followTheme() {
  /** @param {unknown} theme */
  const apply = (theme) => {
    const root = document.documentElement;
    if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
    else delete root.dataset.theme;
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && StorageKey.THEME in changes) apply(changes[StorageKey.THEME].newValue);
  });
  apply((await chrome.storage.local.get(StorageKey.THEME))[StorageKey.THEME]);
}
