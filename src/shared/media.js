/**
 * Play and pause for other tabs. Sotto injects a few lines into the tab that
 * pause its playing <video> and <audio> elements, and later resume exactly
 * those. Tabs paused this way stop being "audible", so they are remembered
 * for the browser session to stay listed with a play button.
 */

/** chrome.storage.session key: ids of tabs Sotto has paused. */
const PAUSED_KEY = 'pausedTabs';
/** Needed to run the play/pause lines in another tab. Chrome already warns about it at install. */
export const ALL_SITES = { origins: ['<all_urls>'] };

/** @returns {Promise<number[]>} Tabs Sotto paused that are still open. */
export async function getPausedTabIds() {
  const stored = await chrome.storage.session.get(PAUSED_KEY);
  const ids = /** @type {number[]} */ (stored[PAUSED_KEY] ?? []);
  const open = await Promise.all(
    ids.map((id) =>
      chrome.tabs.get(id).then(
        () => id,
        () => null,
      ),
    ),
  );
  return open.filter((id) => id !== null);
}

/**
 * @param {number} tabId
 * @param {boolean} play
 * @param {{ ask?: boolean }} [options] `ask: false` gives up instead of asking
 *   for the permission, for callers without a user gesture (the service worker).
 * @returns {Promise<boolean>} Whether any media in the tab was played or paused.
 */
export async function setTabPlaying(tabId, play, { ask = true } = {}) {
  if (!(await chrome.permissions.contains(ALL_SITES))) {
    if (!ask || !(await chrome.permissions.request(ALL_SITES))) return false;
  }
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: toggleMedia,
    args: [play],
  });
  const changed = results.some((frame) => frame.result === true);
  if (changed) await rememberPaused(tabId, !play);
  return changed;
}

/**
 * @param {number} tabId
 * @param {boolean} paused
 */
async function rememberPaused(tabId, paused) {
  const ids = new Set(await getPausedTabIds());
  if (paused) ids.add(tabId);
  else ids.delete(tabId);
  await chrome.storage.session.set({ [PAUSED_KEY]: [...ids] });
}

/**
 * Runs inside the tab, once per frame, in Sotto's own isolated world: the
 * page cannot see or change it. Pausing marks what it paused; playing
 * resumes those, or else the media that was last in progress.
 * @param {boolean} play
 */
function toggleMedia(play) {
  const media = /** @type {HTMLMediaElement[]} */ ([...document.querySelectorAll('video, audio')]);
  /** @type {any} */
  const world = globalThis;
  /** @type {WeakSet<HTMLMediaElement>} */
  const paused = (world.sottoPaused ??= new WeakSet());

  if (!play) {
    const playing = media.filter((element) => !element.paused);
    for (const element of playing) {
      element.pause();
      paused.add(element);
    }
    return playing.length > 0;
  }

  let targets = media.filter((element) => paused.has(element));
  if (targets.length === 0) {
    const started = media.find((element) => element.paused && element.currentTime > 0);
    targets = started ? [started] : [];
  }
  for (const element of targets) {
    paused.delete(element);
    element.play().catch(() => {});
  }
  return targets.length > 0;
}
