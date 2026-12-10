# Publishing

## Release checklist

1. Bump `version` in **both** `src/manifest.json` and `package.json`. Every upload needs a version higher than the last one.
2. Run `npm run check`.
3. Run `npm run pack`. This produces `dist/sotto-<version>.zip`.
4. Load `src/` unpacked one last time and test: volume, quick levels, boost, mono, night mode, bass, balance, reset, turn off (the sharing indicator must disappear), closing a controlled tab, the "Playing sound" list (jump, pause/play and mute), the settings page, and full-screen video on a controlled tab. Remove and re-add the extension once to see the welcome page.
5. Commit, tag the release (`git tag v<version>`) and push.
6. Upload the zip to the stores (see below).

## Chrome Web Store

**One-time setup**

1. Sign in at the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole) and pay the one-time US$5 registration fee.
2. Verify your contact email address. The dashboard won't let you publish until you do.

**Each item needs**

- **Package**: `dist/sotto-<version>.zip`.
- **Store listing**: a description (ready-to-paste text for all ten languages, with the search terms each one uses, is in [store-listing.md](store-listing.md)), at least one screenshot (1280×800 or 640×400), a 128×128 icon (the zip already has one), and a 440×280 small promo tile. `npm run store-assets` renders all of them into `store/images/`: four screenshots for each of the ten languages (the popup in a browser in dark and light theme, and the clipping versus limiter comparison), plus the small promo tile and the 1400×560 marquee tile. Each screenshot is the real popup with demo data, so run the script again whenever the UI changes. Upload each language's screenshots (`screenshot-<lang>-…`) to that language's listing.
- **Privacy tab**: fill it in with the text below.
- **Distribution**: public, and all regions unless you want to restrict them.

Reviews usually take from a few hours to a few days. Narrow permissions and a clear justification for each one make approval faster.

### Privacy tab: ready-to-paste answers

**Single purpose**

> Sotto controls the sound of individual browser tabs the user chooses: volume (including boost above 100% with a limiter), equalizer, bass boost, automatic level, mono, night mode (dialogue clarity), left/right balance, focus mode (lowering a tab while another plays), a sleep timer and the output device. It also lists tabs that are playing sound so the user can switch to, pause or mute them.

**Permission justifications**

- `activeTab`: Read the title and icon of the tab the user opened the popup on, and allow capturing that tab's audio when the user moves a control.
- `tabCapture`: Capture the audio of the tab the user chose, so the extension can change its volume and channel layout. The audio is processed locally and played back immediately. It is never recorded or transmitted.
- `storage`: Remember the user's settings (limiter on or off, light or dark look, shortcut step), the days (dates only) on which the extension was used, so it can ask once whether it is useful, and, until the browser closes, which tabs the user paused from the popup and when each sleep timer ends. Nothing leaves the device.
- `offscreen`: Host the Web Audio engine that processes the captured tab audio. Manifest V3 service workers cannot process or play audio.
- `tabs`: Show the title and icon of each tab that is playing sound, in the popup's list, so the user can tell them apart. Nothing is stored or transmitted.
- `scripting`: When the user presses a tab's play/pause button in the popup, or a sleep timer the user set ends, run a short function in that tab that pauses or resumes its video and audio elements. No other code is injected and nothing is read from the page.
- `alarms`: End a sleep timer the user set: fade the tab out over the last minute, then pause it. Alarms keep the timer running while the service worker sleeps.
- **Host permission** (`<all_urls>`, optional, requested the first time the user presses play/pause or sets a sleep timer): needed for `scripting` to reach the tab the user chose, which can be on any site, to pause it. It is never used for anything else.

**Microphone (runtime permission, not in the manifest)**: only if the user presses "Show my devices" on the settings page, Sotto calls `getUserMedia({ audio: true })` and stops the stream at once. Chrome lists audio output devices by name only for origins with microphone permission; Sotto needs the names so the user can send a tab to a chosen speaker or headphones (`HTMLMediaElement.setSinkId`). No audio from the microphone is processed, recorded or transmitted.

**Remote code**: No, I am not using remote code.

**Data usage**: Leave every data category unchecked. Then certify that the extension does not sell data, does not use or transfer data for purposes unrelated to its single purpose, and does not use data for creditworthiness or lending.

**Privacy policy URL**: https://github.com/MustafaKaramn/sotto/blob/main/PRIVACY.md

## Microsoft Edge Add-ons

The same zip works. Register for free at [Partner Center](https://partner.microsoft.com/dashboard/microsoftedge/overview), create a new extension, upload the zip, and reuse the listing and privacy text above.
