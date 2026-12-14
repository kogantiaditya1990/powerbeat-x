# PowerBeat X music player

One app, two targets: open `index.html` in a browser (web version), or run it as a Windows desktop app with Electron.

## Run on Windows
1. Install Node.js 20 or newer from nodejs.org.
2. In this folder run `npm install`.
   If npm warns that `electron` has install scripts "not yet covered by allowScripts", run
   `npm install-scripts approve electron`, then `node node_modules\electron\install.js`.
3. Run `npm start`.
4. To build an installer and a portable .exe: `npm run dist` (output in `dist/`).
5. To run the tests: `npm test`.

## Features
Library (songs, albums, artists, genres, folders) from embedded tags and cover art · playlists, with import and export (M3U/M3U8, PLS, XSPF, WPL, ZPL, ASX, CUE and its own format) · queue with play next ·
shuffle and repeat · 10-band EQ with 35 presets (also per song, album or folder), preamp and a live response curve · parametric EQ with headphone corrections from AutoEq · bass, treble, balance ·
crossfade (0–12 s) or gapless · volume leveling (measured from the songs, no tags needed) · choice of speakers or headphones, and pause when they disconnect · long tracks continue where they stopped · skip very short songs · spectrum or waveform visualizer · synced lyrics from .lrc files or embedded tags ·
eight themes, including Liquid Glass, with accent colors, adjustable background and text size, can follow Windows light and dark · live spectrum behind the EQ · search in settings · export everything to one file and import it again, also on another PC · phone-sized compact mode (Ctrl+M) · thin bar at the top of the screen (Ctrl+B) · auto-hide at the screen edge · sleep timer · optional cover download (iTunes) and Last.fm · media keys and keyboard shortcuts · drag and drop.

The desktop app remembers your library, the queue and the place in the song. At startup it shows them right away, then checks your folders for new, changed and deleted songs.

Tested from Claude desktop app
