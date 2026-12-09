/** First-run page: how to pin Sotto, what the sharing icon means, and shortcuts. */

for (const el of document.querySelectorAll('[data-i18n]')) {
  el.textContent = chrome.i18n.getMessage(/** @type {HTMLElement} */ (el).dataset.i18n ?? '');
}
document.documentElement.lang = chrome.i18n.getUILanguage();
document.title = `Sotto – ${chrome.i18n.getMessage('welcomeTitle')}`;

document.getElementById('shortcuts')?.addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});
