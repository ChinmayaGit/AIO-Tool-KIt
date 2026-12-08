# AIO Tool Kit

**AIO Tool Kit** is the app store and extension host that used to be part of WebDeck: ready-made apps (downloaders, converters, trackers, Calls, Compass…) and extensions built with a `webdeck.json` manifest and the `window.webdeck` SDK, plus WebDeck Cloud and Device Link.

Installing plain web/Python/Node projects is WebDeck's job (`../WebDeck`). Toolkit installs apps from its Store, plus custom extensions you upload as a `.zip` or folder with a `webdeck.json` (Home → **+** → Upload extension). Extensions run on the Toolkit runtime with no server of their own (Android included).

Toolkit is a separate app (`com.webdeck.toolkit`, data in `Documents/Toolkit`, files in `Downloads/Toolkit`), so it installs side by side with WebDeck. The extension format is unchanged: `webdeck.json` and `window.webdeck`.

---

## Store & runtime apps

Toolkit opens on four tabs: **Apps**, **Store**, **Activity** and **Settings**.

Store apps are static web apps with a `webdeck.json` manifest. They have no backend of their own: WebDeck **is** their backend. Through `window.webdeck` each app gets:

| Service | What the app gets |
| :--- | :--- |
| `db` / `kv` | Private document + key/value storage (`appdata/<id>/`), no database server |
| `net` | Server-side fetch without CORS limits (for trackers and scrapers) |
| `files` | Native file picker, save to `~/Downloads/WebDeck/<App>/`, reveal/open |
| `notify` | Activity inbox + desktop notifications |
| `jobs` | Scheduled background checks run in a hidden WebView |
| `tools` | Managed **yt-dlp**, **FFmpeg**, **Pandoc** (auto-installed on request) and LibreOffice |
| `location` | The browser Geolocation API (GPS); the OS asks for location permission the first time |

Built-in apps (`assets/store/`), grouped by Store category:

| Category | Apps |
| :--- | :--- |
| PDF | **PDF Toolkit**: merge, split, extract/remove/reorder/rotate pages, page numbers, watermark (live preview, tiled/positioned), drag-to-place signatures, password protection (AES-128), compress (to a target size), PDF → PNG/JPG/WebP, images ⇄ PDF, metadata |
| Image | **Image Converter**: *Single image* editor (crop with aspect ratios, rotate/flip/straighten, resize by size, percent or social presets, on-device background removal with touch-up brush, before/after compare, live output size, metadata viewer and stripper, colour palette, favicon pack) and *Multiple images* batch mode (JPEG/PNG/WebP/AVIF/SVG, quality or target size, frame sizes 144p–8K, aspect ratio, rotate/flip/straighten, background removal with a colour or blurred background, lossless metadata stripping, open any image in the editor, ZIP download, HEIC input) |
| Video | **Video Toolkit**: 21 FFmpeg tools (convert, GIF/WebP, extract audio, compress / compress-to-size, trim, crop, resize, rotate, speed, reverse, loop, FPS, watermark, merge, music, frames, green screen, Reels maker) |
| Audio | **Audio Converter**: MP3/WAV/OGG/AAC/M4A/FLAC/Opus with recommended variable-bitrate settings, batch conversion with a per-file format, before/after sizes and ZIP download, compress, trim, normalize, volume, speed, reverse, join; **Radio** (worldwide stations from Radio Browser, search, stations near you, My stations with import/export, add a station from any web page or stream link, recently heard songs, sleep timer, wake-up alarms, recording) |
| Documents | **Document Converter**: Word/Excel/PowerPoint/ODF/Markdown/HTML/EPUB via Pandoc + LibreOffice; **Resume Builder** (form with four templates, or LaTeX → real-text PDF); **Equation to Image** (LaTeX math/chemistry → PNG/JPG/SVG); **Document Scanner** (camera or photos, page-edge detection with draggable corners, perspective straightening, filters, multi-page scans, offline OCR, searchable PDF, text/ZIP export, searchable library of saved scans); **Text Scanner (OCR)** (photos, camera, images or PDFs to editable text offline: crop and straighten, 60 downloadable languages, one-column/multi-column/scattered layouts, documents with a page list, merge, unsure words marked, read aloud, TXT/Markdown/searchable PDF/text PDF export) |
| Books | **Books**: library with shelves and smart shelves, series, ratings; one search across Project Gutenberg, Standard Ebooks, Open Library and the Internet Archive plus your own OPDS catalogs; RSS/Atom feeds as articles; EPUB/PDF/TXT/FB2/CBZ reader with highlights, notes, dictionary, read aloud and speed reading; highlights and vocabulary workbench with Markdown export; reading stats and goals. **Manga & Comic Reader**: MangaDex, Komga servers and local CBZ/folders; library categories, update checks, history, downloads as CBZ, reader with paged, webtoon and two-page modes, AniList tracking |
| Downloaders | **Video Downloader** and **Audio Downloader** (yt-dlp; on Android through the bundled Python): exact quality and format choice, playlists, subtitles and thumbnails, a download queue with retry, history |
| Media | **Music** (local library, playlists and smart playlists, queue, lyrics, equalizer, Subsonic/Navidrome/Jellyfin servers, free Internet Archive music), **Video Player** (library and history, resume, MKV/AVI via FFmpeg, chapters, subtitles with sync and online search, video filters and audio equalizer, A-B loop, thumbnails on the seek bar, screenshots, PiP), **Live TV** (free channels live right now from iptv-org, your own M3U playlists and Xtream Codes accounts, movies and series, XMLTV/EPG guide, favourites, recently watched, resume, quality and audio-track choice) |
| Network | **File Transfer** (FTP/FTPS, SFTP, WebDAV, SMB, S3 via rclone), **shareAnything** (LocalSend-compatible: files, folders, text; PIN, quick save, favorites; works with the LocalSend app on other devices), **Device Chat** (replies, reactions, edits, deletes, pins, read receipts, typing, photos and files, search, forwarding), **Clipboard Sync** (Device Link), **Voice & Video Calls** (by number over the internet or Device Link, with in-call chat, reactions, raise hand, screen sharing, device and noise-suppression settings, connection stats, recording, tile view, picture-in-picture) |
| Productivity | **Notes & Checklists** (docs with `[[links]]` and backlinks, daily journals, tags, folders, favourites, a tasks view across all docs, templates, slash menu, outline, trash, Markdown/HTML/ZIP export and import), **Password Vault** (AES-256 on device; logins with authenticator codes, cards, bank accounts, identities, PINs, notes; generator for passwords and passphrases; vault health with breach check; folders, trash, password history; Bitwarden JSON/CSV and browser CSV import and export) |
| Trackers | **Price Tracker** (with price history), **Game Price Tracker** (30+ PC stores via CheapShark), **Free Games**, **Ticket Watcher** |
| Health | **Workout** (1,300+ exercises with demos, sets, rest timer, PRs; based on Reclaim), **Health Tracker** (water, sleep, weight/BMI, steps, mood, reminders) |
| Outdoors | **Compass & Digital Level**: true or magnetic north (World Magnetic Model), live GPS in decimal, DMS, UTM or plus-code format, magnetic field indicator, saved places and navigation to them, track recording with pause/resume, distance, speed, climb and an elevation chart, OpenStreetMap and topographic map view, GPX import and export, bubble level, dark/AMOLED/light/night-red themes |
| Developer | **Developer Toolkit** (30+ utilities), **API Client** (Postman-style, localhost-capable), **Terminal** |
| Archive | **ZIP Tool**: create and extract ZIPs |
| Business | **Invoice Generator**: PDF invoices |
| 3D | **3D Model Converter**: OBJ ⇄ STL |
| Games | **Flash Player**: .swf via Ruffle (fetched at install) |

**Device Link** (Settings → Device Link) connects WebDeck on your phone and computers on the same Wi-Fi: devices discover each other, pair once with a 6-digit code, and every message, file and clipboard update is signed with the shared secret. It is off by default.

More can be added through remote catalogs in Settings → Store sources, with no WebDeck release needed.

**Upstream tracking.** Apps that follow an open-source project name it in `webdeck.json` (`"upstream": {"repo", "license", "baseline", "uses"}`). Once a day Toolkit asks GitHub for each project's latest release (`lib/runtime/upstream_service.dart`, cached in `<Toolkit>/upstream.json`). The Store marks an app whose project has moved past its `baseline` and lists them all under the Upstream button. Helper tools update themselves: a Toolkit-managed yt-dlp is replaced as soon as a new release is out. Apps with `"uses": "features"` re-implement their project, so a new release is ported by hand and the `baseline` moved up afterwards.

To build an app, see [docs/building-apps.md](docs/building-apps.md).

Toolkit no longer installs plain web projects; only Store apps and custom extensions (`webdeck.json`). Apps sideloaded before this change keep working.

---

## What it does

| Capability | Description |
| :--- | :--- |
| **Upload extensions** | A `.zip` or folder with a `webdeck.json` |
| **Serve correctly** | SPA history fallback, WASM MIME types, CORS, persistent ports (keeps LocalStorage / IndexedDB) |
| **Companion backends** | Detects and starts Python, Node, .NET (`dotnet run`), and Vite (`npm run dev`) |
| **API checks** | Waits for ports and probes health URLs before launch |
| **Backend Console** | Start/stop companions, test APIs, open Database Studio |
| **Database Studio** | Browse/edit SQL & NoSQL/API data: grid Add/Edit/Delete + query editor |
| **In-app player** | Native WebView with reload, external browser, and backend tools |

---

## Supported frontends

| Framework | Challenge | WebDeck handling |
| :--- | :--- | :--- |
| **React / Vite / CRA** | Client routes 404 on refresh | SPA fallback → `index.html` |
| **Angular** | Needs correct web root / base href | Mounts folder that contains `index.html` |
| **Flutter Web** | `build/web`, WASM MIME | Auto-detect + `application/wasm` |
| **Vue / Svelte** | ES modules / chunks | Correct MIME + CORS |
| **Next.js (export)** | `out/` static export | Static serve + clean URLs |
| **HTML5 / WASM** | Cross-origin / isolation | Loopback CORS + CORP headers |

Unbuilt Vite apps (source `index.html` pointing at `/src/main.tsx`) are **not** served as static files. WebDeck starts `node node_modules/vite/bin/vite.js` and opens the Vite URL instead.

---

## Companion backends & databases

On launch, WebDeck inspects the installed bundle and can start:

- **Python** — `serve.py` / `app.py` / `server.py` / …
- **Node** — project `server.js` / `backend.js` (ignores `node_modules`)
- **.NET** — `*.csproj` via `dotnet run` (patches local CORS for Vite origins)
- **Vite UI** — `npm`/`vite` dev server when no compiled `dist` exists

**Database Studio** engines (auto-detected per app):

| Engine | When used | Features |
| :--- | :--- | :--- |
| **SQLite** | `.db` / `.sqlite` files in the app | SQL editor + grid CRUD |
| **SQL Server / Postgres / MySQL** | Connection strings + CLI (`sqlcmd` / `psql` / `mysql`) | Query + CRUD via CLI |
| **MongoDB** | `mongodb://` + `mongosh` | Filter/script + document CRUD |
| **REST / API store** | Detected API URLs (e.g. `/api/employees`) | JSON grid + POST/PUT/DELETE |

You can switch engines in the Studio header when more than one store is available.

---

## Architecture

```
   Local .zip / folder
            │
            ▼
   Install into sandboxed apps/<id>/
            │
            ▼
   Inspect web root + backend requirements
            │
            ▼
   Catalog (launch / browser / backend console)
            │
     ┌──────┴──────┐
     ▼             ▼
 Loopback HTTP   Companion processes
 (static/SPA)    (.NET / Python / Node / Vite)
     │             │
     └──────┬──────┘
            ▼
   Embedded WebView + Database Studio
```

---

## Install apps

1. **Store** — ready-made apps from the Toolkit Store.
2. **Upload extension** — Home → **+** → Upload extension → pick a `.zip` or folder that contains a `webdeck.json`. Anything else is refused.
3. **Web shortcut** — Home → **+** → Add web shortcut, to open any site like an app.

Backup and restore are at the top of **Settings**.

---

## How to use (day to day)

1. Install an app from the Store, or upload a custom extension.
2. Click **Launch**.
3. If a backend is required, WebDeck **auto-starts** it (or shows the setup dialog).
4. Use the player overlay:
   - Reload / Open in browser
   - **Backend Console** (DNS icon) → start/stop, **Test API**, **Open Database**
5. In **Database Studio**: pick a connection, select a table/collection, Add/Edit/Delete rows, or run SQL/queries.

**Example:** EMPManagement  
- Vite UI on port `5173`  
- .NET API on port `5018`  
- SQLite file at `EmployeeApi/Data/employees.db`  
- Studio can edit either the SQLite file or the live REST collection.

---

## Develop

```bash
flutter pub get
flutter test
flutter run -d macos          # or chrome / android / ios
```

---

## Release builds

### One-shot script (macOS host)

```bash
chmod +x scripts/build_releases.sh
./scripts/build_releases.sh
```

Artifacts land in [`releases/`](releases/):

| File | Platform |
| :--- | :--- |
| `WebDeck-macos-arm64.zip` | macOS (Apple Silicon `.app`) |
| `WebDeck-android-release.apk` | Android sideload |
| `WebDeck-android-release.aab` | Google Play bundle |
| `WebDeck-ios-unsigned.zip` | iOS `Runner.app` (**unsigned** — sign in Xcode) |
| `Windows-build-instructions.txt` | How to build on Windows |

### Manual commands

```bash
# macOS
flutter build macos --release

# Android
flutter build apk --release
flutter build appbundle --release

# iOS (device/App Store need signing in Xcode)
flutter build ios --release --no-codesign

# Windows (run on a Windows machine)
flutter build windows --release
```

### Platform notes

- **macOS** — Open `webdeck.app` (or the zip under `releases/`). Gatekeeper may require right-click → Open the first time.
- **Android** — Install the APK, or upload the AAB to Play Console.
- **iOS** — Open `ios/Runner.xcworkspace` in Xcode, set your Team/signing, then archive or install to a device. The zip is an unsigned build product for CI/packaging.
- **Windows** — Flutter does not cross-compile Windows from macOS. Build on Windows and zip `build/windows/x64/runner/Release/`.

---

## Project layout

```
lib/
  data/
    db/                 # Database Studio engines (SQLite, SQL CLI, Mongo, REST)
    models/             # InstalledApp, BackendRequirement, …
    repositories/       # Install / launch / companions
    services/           # Loopback server, archive inspect
  ui/
    features/catalog/   # Home, install, setup, backend console, DB studio
    features/player/    # In-app WebView
releases/               # Packaged release binaries (see build script)
scripts/build_releases.sh
```

---

## Tests

```bash
flutter test
```

Coverage includes SPA serving, Python/SQLite companion detection, Vite `node_modules` false-positive ignores, and .NET / Vite / SQL Server-style detection.

---

## License / credit

Several PDF, image and document features (password protection, compress to size, PDF → images, Resume Builder, LaTeX resumes, Equation to Image) follow the feature set of [iHatePDF](https://github.com/cu-sanjay/iHatePDF) by Sanjay Choudhary (MIT License); the code here is a separate implementation.

The Image Converter's single/batch split and feature set follow [PrivatePixel](https://github.com/tengfone/privatepixel) by tengfone (MIT License), whose background-mask scoring is adapted in `bg.js`; some features follow [PixelForge](https://github.com/HassanFoundry/PixelForge) (ideas only, no code). Background removal uses ONNX Runtime Web (MIT) with U²-Net-p and MODNet (Apache-2.0); see `assets/store/image-converter/ai/LICENSES.md`.

The Document Scanner follows [LibreScan](https://github.com/shubhambansal500/librescan) (MIT License): its edge suggestion, perspective warp, Otsu black & white and Enhanced filters are ported in `assets/store/camscanner/scan.js`. Text recognition uses tesseract.js with Tesseract's English model (Apache-2.0), served from `assets/runtime/vendor/tesseract/`.

Notes & Checklists follows the feature set of [AFFiNE](https://github.com/toeverything/AFFiNE) (docs, links and backlinks, journals, tags, collections, trash), Password Vault follows [Bitwarden](https://github.com/bitwarden) (generator, reports, item types, folders, password history, and Bitwarden's documented export formats), and Device Chat follows [Element](https://github.com/element-hq/element-web) (replies, reactions, edits, receipts). These projects are AGPL/GPL licensed, so only their features and published file formats are used here, no code. Passphrases use the EFF large wordlist (CC BY 3.0 US); the breach check uses the Have I Been Pwned range API, which only receives the first five characters of a password's SHA-1 hash.

The Audio Converter's recommended encoder settings and batch flow follow [secure-file-converter](https://github.com/gammahazard/secure-file-converter) (MIT License). Live TV follows [IPTVnator](https://github.com/4gray/iptvnator) (MIT License) for M3U, Xtream Codes and XMLTV support; playback uses hls.js and mpegts.js (Apache-2.0), served from `assets/runtime/vendor/`. In-call features in Voice & Video Calls follow [Jitsi Meet](https://github.com/jitsi/jitsi-meet) (Apache-2.0); the code is a separate implementation.

Compass follows the feature set of [MBCompass](https://github.com/CompassMB/MBCompass) (true north, live GPS, magnetic field indicator, track recording with stats and elevation chart, GPX export, OpenStreetMap). MBCompass is GPL-3.0, so only its features are used here, no code. Declination comes from the World Magnetic Model 2025 by NOAA NCEI and the British Geological Survey (public domain). Map tiles are from OpenStreetMap (© OpenStreetMap contributors, ODbL) and OpenTopoMap (CC-BY-SA).

Media apps follow these projects. The copyleft ones (GPL/LGPL) are used for their features only and no code is copied: Music follows [Feishin](https://github.com/jeffvli/feishin) (GPL-3.0), Video Player follows [IINA](https://github.com/iina/iina) (GPL-3.0), Video Downloader follows [Seal](https://github.com/JunkFood02/Seal) (GPL-3.0), Audio Downloader follows [Mornye](https://github.com/mornyeapp/Mornye) (LGPL-3.0) and Radio follows [freqcast](https://github.com/z0rats/freqcast) (GPL-3.0). Books follows [Theorem](https://github.com/Fundaments-Work/Theorem) (MIT); the Manga & Comic Reader follows [Komikku](https://github.com/komikku-app/komikku) (Apache-2.0); the Text Scanner follows [Text Fairy](https://github.com/renard314/textfairy) (Apache-2.0); shareAnything speaks the [LocalSend](https://github.com/localsend/localsend) protocol (Apache-2.0). Android helpers (Python, FFmpeg, QuickJS) come from [youtubedl-android](https://github.com/JunkFood02/youtubedl-android) (GPL-3.0) as unmodified binaries. The Text Scanner downloads extra Tesseract language models (Apache-2.0) from the tesseract.js-data packages on jsDelivr; the vendored tesseract.js worker carries a one-line fix noted in `assets/runtime/vendor/LICENSES.md`. Manga titles come from the MangaDex API; tracking uses the AniList API.

Fan tooling for local web apps. Ship only software you have rights to distribute. Mario / third-party game assets remain property of their owners.
# AIO-Tool-KIt
