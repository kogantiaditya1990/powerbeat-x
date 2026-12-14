# Video player for PowerBeat X: plan for review

Status: complete. All seven phases are built and committed (phase 7 on 2026-12-14); DVD menus were skipped to keep the LGPL build. Written 2026-12-13.

## Decisions (2026-12-13)

- **Engine:** libmpv, the LGPL build (`mpv-dev-lgpl-x86_64` from github.com/zhongfly/mpv-winbuild). PowerBeat X keeps its current licence.
- **Where the video plays:** it fills the app's own window, as MX Player does. Full screen with F or a double-click; Back returns to the video library.
- **Online subtitles:** included (OpenSubtitles, with your own key).
- **Later extras:** all wanted — Windows shared folders, DLNA media servers, Chromecast, DVD/Blu-ray menus.
- **Browser version:** no videos (a browser plays too few formats).

## Phase 0 trial: results (2026-12-13) — go

- **Download:** `mpv-dev-lgpl-x86_64-20261213-git-55de5f1627.7z` (29.5 MB). Its checksum matches the one GitHub publishes. It unpacks to one file, `libmpv-2.dll`: 103 MB on disk, about 30 MB in the installer.
- **Antivirus:** it left the DLL alone. The first load took 8 s (a one-time scan); after that, 18 ms.
- **What plays:** every format tested, including AVI/DivX and the sound most films use (AC3, E-AC3, DTS, TrueHD), which Chromium can't play.
  - Tested in files: H.264 with DTS sound, 4K HEVC at 60 fps, and DivX in an AVI.
  - Also in mpv's decoder list: AV1, VP9, MPEG-2, WMV/VC-1, FLV and RealVideo.
- **Subtitles:** a styled ASS file next to the video is found by itself and drawn exactly as written: fonts, colours, italics and fades.
- **In the app's window:** mpv draws into a child window inside an Electron window, and a transparent control window lies over it. Full screen, resizing, pause, seek and ±10 s all work.
- **Hardware decoding:** D3D11 is on by default.
- **4K at 60 fps:**
  - With mpv's best-quality scaling on the built-in Intel graphics, about 35 of every 60 frames were dropped.
  - With the NVIDIA card, or with mpv's "fast" profile, nothing was dropped.
  - **Solution, tested:** the player watches for dropped frames and switches to the fast settings on its own. It switched after 1.9 s, and no frames were dropped after that.
  - A Settings choice for the graphics card (automatic / power saving / high performance) is added to phase 3.
- **Start-up times:**
  - The first video takes about 2.5 s, because mpv sets up the sound and graphics once. Later videos start in 0.2–0.9 s.
  - Phase 3 hides this by creating the player while the Video side opens, before a video is picked.
- **Things that differ from the plan:**
  - The LGPL build can't open `smb://` addresses. Windows shared folders work through normal `\\PC\share` paths instead, which mpv reads like local files.
  - Blu-ray (`bd://`) is in this build. DVD menus (libdvdnav) are not, so DVD menus need another way, or a DVD folder or ISO is played without its menus.
- **Code kept from the trial:** `desktop/mpv.js`. It loads libmpv through koffi, creates the child window, and reads mpv's events on a worker thread, so the app never waits for mpv. The DLL lives in `vendor/mpv/`; git ignores it, and a download script (phase 1) fetches it with a fixed checksum.

## The short version

- **The music player stays exactly as it is.** A **Music | Video switch** changes the whole app between the music player you have now and a video player that looks and works like MX Player. Each side has its own screens and controls.
- **Opening a file from Explorer picks the right side by itself:** a video opens in the video player, a song in the music player.
- The video side has its own library (folders, thumbnails, "NEW" tags, resume where you stopped) and a player that can go full screen with MX-style controls, in your theme.
- The engine is **libmpv**: one ~30 MB library that plays practically everything VLC plays, with the best subtitle rendering and hardware decoding. It is controlled through koffi, which the app already uses for the top bar.
- The work comes in **seven phases**. Phase 1 already helps the music side (opening files from Explorer). After phase 3 you can watch any video file. Phase 0 is a small trial that settles the risky parts (the engine, your antivirus, the licence) before anything big is built.
- Five decisions for you are at the end.

## What I looked at

- MX Player's site (mxplayer.in) blocks automated reading, so its features come from its old feature page, a tips article and release notes. A few details may be older than the current app.
- VLC's own pages: the main page, the feature list and VLC for Android.
- The sources are listed at the end.

## 1. Music and Video: one switch

The current music player is not replaced or changed. The app gets a two-way switch, **Music | Video**:

- **Where the switch is:**
  - in the top row of the app on both sides
  - in the ⋮ menu
  - on the shortcut **Ctrl+Tab**
- **Remembered:** the app opens on the side you used last.
- **Music side:** everything you have today: library, playlists, EQ, lyrics, compact mode, top bar.
- **Video side:**
  - the MX-style Videos library (section 4), with its own menu and settings
  - playing a video opens the MX-style player
- **Shared by both sides:** the theme, accent and font.
- **Switching while something plays:**
  - Starting a video pauses the music. When the video is closed, the music can carry on (a setting: off by default).
  - Switching sides alone doesn't stop anything. A small "now playing" chip on the other side brings you back.

## 2. Opening files from Explorer

Double-clicking a file, "Open with → PowerBeat X", or dragging files onto the app all go to the right side by themselves:

| File | Opens in |
|---|---|
| Video (mp4, mkv, avi, wmv, mov, webm, ts, flv, m4v, 3gp, vob …) | The video player, playing it, with the other videos of that folder queued as MX does |
| Song (mp3, flac, m4a, wav, ogg, opus …) | The music player, playing it |
| Playlist (m3u, m3u8) | Music, or video if it lists videos |
| Subtitle (srt, ass …) dropped on a playing video | Added to that video |
| Several files of both kinds | Videos to the video player, songs to the music queue |

**How it works:**
- **One copy of the app at a time:** a file opened while PowerBeat X already runs goes to that window. Today a second copy of the app would start, so this part is new for music too.
- **File types:** the installer tells Windows that PowerBeat X can open these types, so it shows up under "Open with" and in Windows' Default apps.
- **Making it the default:** Windows itself asks you which app should be the default. No app may decide that on its own. Settings gets a button that opens that Windows page.
- **Portable exe:** it can't register file types. Dragging files onto it and "Open with → Choose another app" still work.
- **Music first:** this part works without the video engine. It can be built first and used for music right away (phase 1 below).

## 3. The engine: what actually plays the video

The music side uses Chromium's built-in audio. That isn't enough for video:

| | Chromium built-in `<video>` | **libmpv (recommended)** | libVLC |
|---|---|---|---|
| Containers | MP4, WebM, most MKV | All (MKV, AVI, WMV, FLV, MOV, TS, VOB, 3GP …) | All |
| Movie audio (AC3, E-AC3, DTS, TrueHD) | **No sound** | Yes | Yes |
| Old video (MPEG-2, DivX/Xvid, WMV, RealVideo) | No | Yes | Yes |
| Subtitles | WebVTT only, no ASS styling | All formats, full ASS styling (libass) | All, weaker ASS styling |
| Hardware decoding | Yes, for what it can play | Yes (D3D11), switchable HW / SW like MX | Yes |
| Speed, A-B loop, filters, deinterlace, video adjustments | Speed only | All built in | All built in |
| Size added to the installer | 0 | about 30 MB | about 100 MB with its plugins |
| How the app talks to it | Directly | koffi, like the top bar | koffi |

**Why libmpv:** it plays what VLC plays, at a third of VLC's size, with better subtitles. It also draws straight into a window we hand it.

**How it fits:**
- The video window belongs to mpv.
- The MX-style controls are a transparent window lying over it, the same technique the new top bar uses.
- Your 10-band EQ, volume leveling and "volume boost up to 200%" are recreated with mpv's own audio filters, because video sound doesn't pass through the app's Web Audio chain.

**Risks phase 0 settles first:**
1. **Antivirus:** your antivirus deleted a helper program I built earlier. The official mpv DLL may get the same treatment, so it is tried before anything depends on it.
2. **Licence:** the ready-made Windows builds of libmpv are GPL. PowerBeat X is free and its code is already public on GitHub, so the simple way is to release PowerBeat X under the GPL too. The other way is an LGPL-only build of libmpv, which is more work to produce. Your call (question 1).
3. **Timing:** start-up time and smoothness on 4K / HDR / 10-bit files.

## 4. The MX Player look, on the Video side

The layout follows MX Player. The colours, glass, accent and Outfit font come from the theme you pick in PowerBeat X.

### Videos page (the library)

- **Folders view:**
  - Only folders that contain videos, each with a video count and a "NEW" dot.
  - Tapping a folder lists its videos.
  - An "All videos" view too.
- **Each video shows:**
  - a thumbnail and its length
  - resolution and size
  - a thin progress bar if it was half watched
  - a dimmed look once finished
  - a "NEW" tag (kept for 7 days by default; you can change it)
  - a "SUB" tag if a subtitle file sits next to it
- **List or grid, sort and search:** sort by name, date, size or length.
- **Continue watching:** a row at the top, plus a floating ▶ button that plays the last video, as in MX.
- **Folder and file actions:** hide a folder, rename a file, delete to the Recycle Bin (never deleted outright), and show in Explorer.
- **Folders:** video folders are picked in Settings, like music folders.

### Player window

- **Top row:** back, title, audio track, subtitles, and a "⋮" menu. A clock is optional.
- **Bottom row:**
  - Elapsed time (click it to switch to remaining time) and the seek bar, which shows a thumbnail preview while you drag.
  - Lock, previous, play/pause, next, fit/zoom and picture-in-picture.
  - A HW/SW decoder chip, as in MX, and speed.
- **Controls:** they fade after 3 seconds and come back when the mouse moves.

**Mouse and keyboard (desktop versions of MX gestures):**

| Action | What it does |
|---|---|
| Mouse wheel | Volume |
| Ctrl + mouse wheel | Zoom |
| Drag left / right on the video | Seek |
| Double-click the middle | Full screen |
| Double-click the left / right third | −10 s / +10 s |
| Space, arrows, F, M, [ ], S, V … | VLC's keyboard shortcuts |

**Touch screens:** the real MX gestures.
- Drag up or down on the left half for brightness, on the right half for volume.
- Pinch to zoom.
- Two-finger swipe for speed.

**Lock:**
- **Normal lock:** hides the controls and ignores clicks.
- **Kids lock:** unlocks only when the four corners are clicked clockwise, as in MX.

## 5. Features: the best of both

✔ = has it. Phase = when PowerBeat X gets it.

| Feature | MX | VLC | Phase |
|---|---|---|---|
| Plays every common format, no codec packs | ✔ | ✔ | 3 |
| Hardware / software decoding, switch while playing | ✔ (HW, HW+, SW) | ✔ | 3 |
| Resume where you stopped (ask or automatic) | ✔ | ✔ | 3 |
| Next / previous in the folder, play all, shuffle, loop | ✔ | ✔ | 3 |
| Fit, fill, stretch, crop, 100 %, aspect ratios (16:9, 4:3, 21:9 …), zoom and pan | ✔ | ✔ | 3 |
| Rotate and mirror | | ✔ | 3 |
| Speed 0.25× – 4× with pitch kept | ✔ | ✔ | 3 |
| Seek preview thumbnails | ✔ | | 3 |
| Lock and kids lock | ✔ | | 3 |
| Audio track choice and audio delay | ✔ | ✔ | 4 |
| Volume boost to 200 % | ✔ | ✔ | 4 |
| EQ, bass boost, volume leveling (your existing ones) | ✔ (Pro) | ✔ | 4 |
| Subtitles: all formats, embedded and external, several at once | ✔ | ✔ | 4 |
| Subtitle style: font, size, colour, border, shadow, position, encoding | ✔ | ✔ | 4 |
| Subtitle sync (delay), and jump to previous / next line | ✔ | ✔ | 4 |
| Online subtitle search (OpenSubtitles) | ✔ | ✔ (add-on) | 4 |
| A-B repeat | ✔ | ✔ | 5 |
| Sleep timer | ✔ | ✔ | 5 |
| Picture-in-picture (small always-on-top window) | ✔ | ✔ | 5 |
| Play in the background as audio only | ✔ | ✔ | 5 |
| Chapters, bookmarks, frame-by-frame steps | | ✔ | 5 |
| Snapshot (save the current frame as a picture) | | ✔ | 5 |
| Video adjustments: brightness, contrast, saturation, gamma, hue | | ✔ | 5 |
| Deinterlace, sharpen | ✔ (SW) | ✔ | 5 |
| Open a URL / network stream (HTTP, HLS, DASH) | ✔ | ✔ | 6 |
| Windows shared folders and media servers (SMB, DLNA/UPnP) | ✔ (SMB) | ✔ | 6 |
| 360° video | | ✔ | 6 |
| Links from YouTube and other sites (yt-dlp) | ✔ | ✔ | 7 |
| Cast to a TV (Chromecast) | | ✔ | 7 |
| DVD / Blu-ray menus | | ✔ | Not done: kept the LGPL build (see phase 7) |

### Left out on purpose

- **MX's online part:** streaming shows, news feeds, games, ads, MX file transfer. These are a content service, not player features, and they come with ads and accounts.
- **VLC's server and converter side:**
  - converting and recording
  - acting as a streaming server
  - TV tuner cards
  - skins and extensions
- **Hiding files with a dot in the name:** replaced by the "hide folder" choice.

## 6. Phases

Each phase ends with tests on a throwaway profile and the app opened for you, as now.

| Phase | What you get | Rough size |
|---|---|---|
| **0. Trial** | One MKV with DTS sound and styled ASS subtitles plays in a window, through libmpv, with a control bar over it and hardware decoding on. Checks the antivirus, start-up time and a 4K file. **Ends with a go / no-go before anything else is built.** | 1 session |
| **1. Switch and file opening** | The Music / Video switch, with an empty Video side; one copy of the app at a time; files opened from Explorer, "Open with" and dragging, routed by type; file types registered by the installer. Usable for music straight away. | 1 session |
| **2. Videos page** | Video folders in Settings; folders and videos with thumbnails, lengths, "NEW" and "SUB" tags; list/grid, sort and search. Thumbnails are made in the background by a hidden mpv and kept next to the music covers. | 1–2 sessions |
| **3. Player** | The MX-layout player; the features marked phase 3 above; full screen; resume; keyboard and mouse controls. Music pauses when a video starts. | 2 sessions |
| **4. Sound and subtitles** | Audio tracks and delay, boost, your EQ on video sound; all subtitle features, styles and sync; OpenSubtitles search (with your own free key, like Last.fm). | 1–2 sessions |
| **5. Extras** | A-B repeat, sleep timer, picture-in-picture, background audio, chapters, bookmarks, frame steps, snapshots, video adjustments, deinterlace. | 1–2 sessions |
| **6. Network** | Open a URL, HLS/DASH streams, Windows shared folders, DLNA media servers, 360°. | 1–2 sessions |
| **7. Sites and TVs** | yt-dlp for YouTube and other sites, downloaded on first use; Chromecast, with videos the TV can't play converted as they play. | 1–2 sessions |

### Phase 7 notes (2026-12-14)
- **yt-dlp** is not in the installer. The first time a site link is played, the player offers to get it (about 23 MB) from yt-dlp's GitHub releases. It is kept only if it matches the release's SHA2-256SUMS, and it is run once (`--version`) before use, so the virus scan's first check happens then, and a copy the antivirus blocks is reported. Each version has its own file name (`tools/yt-dlp-<version>-<stamp>.exe`): a copy still open can't be replaced on Windows, so the app switches names and clears old copies later. It checks for a newer version once a week, after a site video plays; Settings › Videos has Get, Check for updates, Remove and a quality cap (1080p by default). mpv is given the exact file (`ytdl_hook-ytdl_path`), never one found on PATH.
- **Chromecast:** TVs are found by mDNS (`_googlecast._tcp`), talked to over the Cast protocol (TLS, port 8009), and play in Google's Default Media Receiver. MP4/WebM files with H.264 (or VP8/VP9) and AAC/MP3/Opus play as they are, from a small web server in the app that only the chosen TV may use, at an address with a random part; .srt/.vtt subtitles go as WebVTT. Everything else is converted as it plays: a second mpv in encoding mode makes H.264/AAC HLS in 4-second pieces (NVIDIA, Intel or AMD encoder, else Windows' own Media Foundation one), from a full-length playlist given to the TV up front, so it can jump anywhere; a far jump starts the conversion again there, with the right timestamps (`output_ts_offset`). Chosen subtitles are burned in. YouTube now gives picture and sound apart, so a YouTube video is converted too. The player's controls (play, pause, seek bar, arrow keys, volume) drive the TV; stopping brings the video back to the PC where the TV was; the next video follows to the same TV.
- **DVD menus:** skipped. They need libdvdnav, only in the GPL builds of mpv, and the app keeps the LGPL build. DVD folders still play their films as files.

**Testing without real films:**
- mpv can make short test videos itself: coloured patterns with a tone, in MKV, MP4 and AVI, with subtitle files.
- Your own videos are never needed and never touched.

## 7. Effect on the rest of the app

- **Installer:** about 30 MB bigger. libmpv is loaded only while a video plays.
- **Code:**
  - The video part lives in its own files (`desktop/video.js` for mpv, `desktop/video.html` for the controls), so `index.html` (already 230 KB) only gains the Videos page.
- **Top bar and compact mode:**
  - While a video plays in picture-in-picture or in the background, the top bar shows its title.
  - The top bar's play and pause buttons control the video.
- **Export/import:** includes the video folders, positions and settings.
- **Browser version:** see question 4.
- **Name and settings folder:** `pulse-player` and the `appId` stay unchanged.

## 8. Questions for you

1. **Engine and licence:**
   - **A:** libmpv, with PowerBeat X released under the GPL (my recommendation).
   - **B:** libmpv in an LGPL-only build.
   - **C:** VLC.
   - **D:** only what Chromium plays. No size added, but many films would have no sound and old formats wouldn't play.
2. **Where the video plays:** the Video side's library is inside the app (the switch). The playing video itself can either:
   - fill the app's own window, as MX does (recommended; full screen with F or a double-click), or
   - open a separate window, as VLC does, so the library stays visible beside it.
3. **Online subtitles:** OpenSubtitles needs a free account and your own key, typed into Settings like Last.fm. Include it?
4. **Browser version:** leave videos out of it, or play the few formats a browser can?
5. **Phase 5 and "later":** which of network shares, DLNA, Chromecast and DVD menus do you want at all?

## Sources

- [VLC media player](https://www.videolan.org/vlc/), [VLC features](https://www.videolan.org/vlc/features.html), [VLC for Android](https://www.videolan.org/vlc/download-android.html)
- [MX Player features (old official page)](https://www.sites.google.com/site/mxvpen/features)
- [MX Player tips and tricks (Guiding Tech)](https://www.guidingtech.com/mx-player-tips-tricks)
- [MX Player picture-in-picture (PhoneArena)](https://www.phonearena.com/news/MX-Player-PiP-in-picture-support-update_id116933)
- [MX Player 1.25.7 release notes: A-B repeat, timer (APKMirror)](https://www.apkmirror.com/apk/mx-media-entertainment-formerly-j2-interactive/mx-player/mx-player-1-25-7-release)
- [MX Player 1.32.5 release notes: sleep timer (APKMirror)](https://www.apkmirror.com/apk/mx-media-entertainment-formerly-j2-interactive/mx-player/mx-player-1-32-5-release)
- [MX Player Pro release notes: equalizer (APKMirror)](https://www.apkmirror.com/?p=5579367)
