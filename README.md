# PowerBeat X music player

One app, two targets: open `index.html` in a browser (web version), or run it as a Windows desktop app with Electron.

## Run on Windows
1. Install Node.js 20 or newer from nodejs.org.
2. In this folder run `npm install`.
   If npm warns that `electron` has install scripts "not yet covered by allowScripts", run
   `npm install-scripts approve electron`, then `node node_modules\electron\install.js`.
3. Run `npm start`.
4. To build: `npm run dist` (personal edition: installer and portable .exe) or `npm run dist:paid` (paid edition:
   installer). Output in `dist/`. `npm test` runs the tests.

## Selling it (paid edition)

The same code builds two editions (`scripts/build-edition.js`):

- **Personal** (`npm run dist`): no licence, and it doesn't update itself. This is your own copy:
  `PowerBeat-X-Personal-Setup-<version>.exe` and `PowerBeat-X-Personal-<version>.exe`.
- **Paid** (`npm run dist:paid`): `PowerBeat-X-Setup-<version>.exe`. After a **3-day free trial** it needs a
  **licence key for that PC** (₹499, one-time; the price and contact details are in `desktop/seller.js`). Without one,
  music keeps playing (library, playlists, lyrics, themes, visualizer), but the Audio screen's effects (equalizer,
  parametric EQ, tone, stereo, reverb), the video player, Last.fm, the top bar and auto-hide stop. It updates itself
  and is hardened with Electron fuses. There is no portable paid copy: it couldn't update itself.

**How a sale works:**

1. The buyer opens **Settings › Licence**. It shows the price and their **PC code** (e.g. `7RTW-KR85`); its WhatsApp
   and Email buttons open a message to you with the code filled in.
2. Once they've paid, open the **License Issuer** (`LicenseIssuer`, next to this repo) and pick *PowerBeat X*. Enter
   their name, contact, PC code and payment reference, click **Create licence key**, and send it.
3. They paste the key in **Settings › Licence** and click **Activate**. It works on that PC only.

Keys are `PB1` keys signed with your ECDSA P-256 **signing key** (this Electron's WebCrypto has no Ed25519), which the
License Issuer keeps in `%APPDATA%\License Issuer\powerbeat-x\signing-key.pem` (never in a repo); back it up with
`npm run key:backup -- powerbeat-x` there. The app holds only the public key: `desktop/license-key.js` (main process)
and `desktop/guard.js` (page). Running from source, `$env:POWERBEAT_EDITION = 'paid'; npm start` tries the paid
edition out. The trial's start and the key are kept in `licence.json` next to the settings
(`%APPDATA%\pulse-player`), and the trial's start also in the registry (`HKCU\Software\PowerBeat X`), so deleting
the settings doesn't restart the trial.

**Against copying:** the licence is checked in three separate places: `desktop/license.js`, again in `desktop/main.js`
(with its own reading of the PC code; it closes the top bar and auto-hide, and `video.js` and `online.js` refuse
videos and Last.fm), and again in the page (`desktop/guard.js`, with WebCrypto; it turns the effects off). In the
paid build those files are scrambled with `javascript-obfuscator` during the build, and the originals put back after.

**Withdrawing a key:** in the License Issuer click **Revoke**, then **Publish revoked list**. Installed copies read it
through the update gate at start-up, when Settings › Licence opens, and hourly, and remember it offline.

**Releasing an update:** raise `version` in `package.json`, then run `npm run release` with `GH_TOKEN` set to a
GitHub token that can write to the private `kogantiaditya1990/powerbeat-x-releases` repo
(`$env:GH_TOKEN = (gh auth token)`). Afterwards check the release has the installer, its `.blockmap` and `latest.yml`
(`gh release view v<version> -R kogantiaditya1990/powerbeat-x-releases --json assets`). Licensed copies fetch updates
through the update gate (UpdateGate; its address is in `desktop/update-gate.js`) with their key; the trial gets none.

## Features
Library (songs, albums, artists, genres, folders) from embedded tags and cover art · playlists, with import and export (M3U/M3U8, PLS, XSPF, WPL, ZPL, ASX, CUE and its own format) · queue with play next ·
shuffle and repeat · 10-band EQ with 35 presets (also per song, album or folder), preamp and a live response curve · parametric EQ with headphone corrections from AutoEq · bass, treble, balance ·
crossfade (0–12 s) or gapless · volume leveling (measured from the songs, no tags needed) · choice of speakers or headphones, and pause when they disconnect · long tracks continue where they stopped · skip very short songs · spectrum or waveform visualizer · synced lyrics from .lrc files or embedded tags ·
eight themes, including Liquid Glass, with accent colors, adjustable background and text size, can follow Windows light and dark · live spectrum behind the EQ · search in settings · export everything to one file and import it again, also on another PC · phone-sized compact mode (Ctrl+M) · thin bar at the top of the screen (Ctrl+B) · auto-hide at the screen edge · sleep timer · optional cover download (iTunes) and Last.fm · media keys and keyboard shortcuts · drag and drop.

The desktop app remembers your library, the queue and the place in the song. At startup it shows them right away, then checks your folders for new, changed and deleted songs.

To leave some subfolders out of a music folder (ringtones, call recordings and so on), untick them when you add it, or later with **Subfolders…** in Settings, Library. **Skip folders named** leaves out every folder with those names.

Tested from Claude desktop app
