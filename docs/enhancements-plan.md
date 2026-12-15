# PowerBeat X: enhancements plan

Written 2026-12-15, after 0.3.0 (licensing, playlist import/export, leaving subfolders out, the video right-click menu).
Each feature is built, tested in the app and shown before the next one starts. Each is committed on its own.

## Order

| # | Feature | Status |
|---|---|---|
| 1 | Online lyrics | done |
| 2 | Tag editor | done |
| 3 | Seek-bar preview thumbnails (video) | done (already in the player) |
| 4 | Library updates itself (folder watching) | done |
| 5 | Smart playlists | done |
| 6 | Internet radio directory | done |
| 7 | Taskbar progress and thumbnail buttons, tray icon | done |
| 8 | Duplicate finder | done |
| 9 | Pitch and speed for music; audiobook mode | done |
| 10 | Phone remote (QR code, same Wi-Fi) | done |
| 11 | Auto subtitles from speech (Whisper), subtitle translation | done (translation into English only; the real Whisper download not yet tried) |
| 12 | Discord status | done (needs a Discord application ID in desktop/discord.js) |

Paid edition: none of these lock after the trial except where they belong to something that already locks
(for example seek previews are part of the video player, which locks).

## 1. Online lyrics

Today lyrics come only from a `.lrc` file next to the song, or lyrics stored in the song's tags.

- **Source:** LRCLIB (`lrclib.net`): free, no key, time-synced lyrics where it has them, plain text otherwise. Asked with
  the title, artist, album and length (`/api/get`); if that finds nothing, a search by title and artist, keeping the
  result whose length is closest (within 5 s, or 15 s for a plain-text match).
- **When:** only when the lyrics panel is open, the song has no lyrics of its own, and it isn't a stream. One request per
  song; the answer (lyrics, or "none") is kept in `%APPDATA%\pulse-player\lyrics\`, so it isn't asked again. "None" is
  asked again after 14 days.
- **Main process:** `desktop/lyrics.js` does the requests and the cache, so the page needs no network access. It sends
  only the song's title, artist, album and length, with `User-Agent: PowerBeat X/<version>`.
- **Page:** "Looking for lyrics…" while it asks; a small footer "Lyrics from LRCLIB · Not right?". *Not right?* forgets
  them for that song and stops asking.
- **Settings › Lyrics (new):** *Find lyrics online* (on by default) and *Save found lyrics next to the songs* as `.lrc`
  (off by default; when on, other players see them too). A song's own `.lrc` or tags always win.
- **Done when:** a song without lyrics shows synced lyrics from LRCLIB in the panel, the cache stops a second request,
  *Not right?* works, both settings work, and nothing is asked when the setting is off.

## 2. Tag editor

Edit title, artist, album artist, album, track and disc number, year, genre and cover, for one song or many at once
(fields that differ show "Several values" and are left alone unless typed in). Written with a tag library in the main
process (MP3 ID3v2.4, FLAC/Ogg Vorbis comments, M4A atoms). The file is written to a temporary copy first and swapped in,
so a failure never leaves a broken file. The library updates without a rescan.

## 3. Seek-bar preview thumbnails

Hovering the video seek bar shows a small picture of that moment above the time. Pictures come from a second mpv
instance in the existing thumbnail utility process (`desktop/thumbs.js`), made on demand and cached per video.

## 4. Library updates itself

Watch the music folders (and their subfolders, minus the unticked ones) for added, changed, renamed and deleted songs,
and update the library a few seconds after things settle. Network folders, which Windows can't watch reliably, are
checked every few minutes instead.

## 5. Smart playlists

Playlists made from rules, kept up to date: added in the last N days, most played, never played, played in the last N
days, rating, genre, artist, year, length. Any or all rules, a sort order and a limit.
