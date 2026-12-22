# AIO Tool Kit

> **Works Offline · Nothing Goes to a Server · Everything Happens Locally & Stays Locally**
>
> AIO Tool Kit runs 100% locally on your device. All built-in tools, file processing, AI models (OCR, background removal), and app data storage happen on-device and **stay on-device**. No accounts are required, no files or data are uploaded to any server, and there is no tracking or telemetry.

**AIO Tool Kit** is the app store and extension host that used to be part of WebDeck: ready-made apps (downloaders, converters, trackers, Calls, Compass…) and extensions built with a `webdeck.json` manifest and the `window.webdeck` SDK, plus WebDeck Cloud and Device Link.

Installing plain web/Python/Node projects is WebDeck's job (`../WebDeck`). Toolkit installs apps from its Store, plus custom extensions you upload as a `.zip` or folder with a `webdeck.json` (Home → **+** → Upload extension). Extensions run locally on the Toolkit runtime with no server of their own (Android included) — everything happens locally and stays locally.

Toolkit is a separate app (`com.webdeck.toolkit`, data in `Documents/Toolkit`, files in `Downloads/Toolkit`), so it installs side by side with WebDeck. The extension format is unchanged: `webdeck.json` and `window.webdeck`.

## Offline-first & local-only by design

- **Works offline:** All 54 built-in Store apps and shared open-source runtime libraries (`pdf-lib`, PDF.js, Tesseract OCR, ONNX Runtime, FFmpeg, Pandoc, etc.) are bundled or run locally on your device, so you can work without an internet connection.
- **Nothing goes to a server:** There is no central backend, no account requirement, and no cloud upload. Your documents, images, audio, video, passwords, notes, and app data are never sent to a remote server.
- **Everything happens locally and stays locally:** Processing happens directly on your CPU/device via a local loopback runtime, and all app databases, key-value stores, and exported files remain strictly in your local storage (`Documents/Toolkit` and `Downloads/Toolkit`).
- **Optional network features:** Apps that explicitly fetch from the internet (such as Downloaders, Radio, Live TV, or optional daily GitHub release checks for upstream tracking) only connect when you use them, directly from your device with no intermediary server. Local Wi-Fi features like **Device Link** and **shareAnything** communicate peer-to-peer on your own network.

---

## Store & runtime apps

Toolkit opens on four main navigation areas: **Apps**, **Store**, **Learn / Activity**, and **Settings** (plus **+ Build extension**).

The **Store** features a transparent app bar, a compact search bar with an **Info (`i`)** dialog (showing total apps, categories, installed count, and offline status), circular category pills, and a centered floating bottom pill bar with five tabs:

- **All** — Category pills, Featured carousel, all categories, and Coming soon.
- **Essentials** — Core apps grouped into **Utilities**, **Productivity**, and **Development**.
- **Discover** — **Creative**, **Entertainment**, and **Games**.
- **Connect & Explore** — **Connectivity**, **Shopping & Finance**, **Downloads**, and **Monitoring**.
- **Coming Soon** — Upcoming apps currently in development.

Store apps are static web apps with a `webdeck.json` manifest that are bundled with Toolkit and **work offline**. They have no backend of their own and send nothing to any server: Toolkit **is** their local runtime, so everything happens locally and stays locally on your device. Through `window.webdeck` each app gets:

| Service | What the app gets |
| :--- | :--- |
| `db` / `kv` | Private local document + key/value storage (`appdata/<id>/`), no database server — stays on device |
| `net` | Server-side fetch without CORS limits (for trackers and scrapers) |
| `files` | Native file picker, save to `~/Downloads/WebDeck/<App>/`, reveal/open |
| `notify` | Activity inbox + desktop notifications |
| `jobs` | Scheduled background checks run in a hidden WebView |
| `tools` | Managed **yt-dlp**, **FFmpeg**, **Pandoc** (auto-installed on request) and LibreOffice |
| `location` | The browser Geolocation API (GPS); the OS asks for location permission the first time |

Built-in apps (`assets/store/`, 54 total), grouped by Store category:

| Category | Apps |
| :--- | :--- |
| **PDF** | **PDF Toolkit**: merge, split, extract/remove/reorder/rotate pages, page numbers, watermark (live preview, tiled/positioned), drag-to-place signatures/images, password protection (AES-128), compress (to a target size), PDF → PNG/JPG/WebP, images ⇄ PDF, metadata |
| **Image** | **Image Converter**: *Single image* editor (crop with aspect ratios, rotate/flip/straighten, resize by size, percent or social presets, on-device background removal with touch-up brush, before/after compare, live output size, metadata viewer and stripper, colour palette, favicon pack) and *Multiple images* batch mode (JPEG/PNG/WebP/AVIF/SVG, quality or target size, frame sizes 144p–8K, aspect ratio, rotate/flip/straighten, background removal with a colour or blurred background, lossless metadata stripping, open any image in the editor, ZIP download, HEIC input) |
| **Video** | **Video Toolkit**: 21 FFmpeg tools (convert, GIF/WebP, extract audio, compress / compress-to-size, trim, crop, resize, rotate, speed, reverse, loop, FPS, watermark, merge, music, frames, green screen, Reels maker); **My Movie Library** (track Watched, Watching, Midway, Watchlist, streaming availability, trailers, OCR import, recommendations) |
| **Audio** | **Audio Converter**: MP3/WAV/OGG/AAC/M4A/FLAC/Opus with recommended variable-bitrate settings, batch conversion with a per-file format, before/after sizes and ZIP download, compress, trim, normalize, volume, speed, reverse, join; **Radio** (50,000+ worldwide stations from Radio Browser, search, stations near you, My stations with import/export, add a station from any web page or stream link, recently heard songs, sleep timer, wake-up alarms, recording) |
| **Documents** | **Document Converter** (Word/Excel/PowerPoint/ODF/Markdown/HTML/EPUB via Pandoc + LibreOffice); **Equation to Image** (LaTeX math/chemistry → PNG/JPG/SVG); **Resume Builder** (form with four templates, or LaTeX → real-text PDF); **Document Scanner** (camera or photos, page-edge detection with draggable corners, perspective straightening, filters, multi-page scans, offline OCR, searchable PDF, text/ZIP export, searchable library); **Text Scanner (OCR)** (photos, camera, images or PDFs to editable text offline across 60 languages, layouts, read aloud, searchable PDF export); **Notes & Checklists** (docs with `[[links]]` and backlinks, daily journals, tags, folders, favourites, tasks view, templates, slash menu, outline, trash, Markdown/HTML/ZIP export and import); **Bills & Subscriptions Tracker** (due-date countdowns, spending breakdown, cashback offers); **Cards & Insurance Advisor** (compare credit cards and insurance policies by country) |
| **Books** | **Books** (library with shelves and smart shelves, series, ratings; search Project Gutenberg, Standard Ebooks, Open Library and Internet Archive plus OPDS catalogs; RSS/Atom feeds; EPUB/PDF/TXT/FB2/CBZ reader, comics from Internet Archive with CBR/CB7/CBT converted to CBZ with highlights, notes, dictionary, read aloud and speed reading; vocabulary workbench with Markdown export; reading stats and goals); **Manga & Comic Reader** (MangaDex, Internet Archive comics, Komga servers, Mihon/keiyoushi extensions through a Suwayomi server, and local CBZ/folders; library categories, update checks, history, offline downloads, paged/webtoon/two-page modes, AniList tracking); **Vedas & Sacred Wisdom** (Rigveda, Samaveda, Yajurveda, Atharvaveda & Upanishads with large high-contrast text, audio recitation, translations, verse loop player) |
| **Downloaders** | **Video Downloader** (YouTube and 1,000+ sites via yt-dlp: exact quality, playlists, subtitles, clips, SponsorBlock, command templates, queue); **Audio Downloader** (search songs/albums/artists or paste links, tagged audio with cover art and synced lyrics, CSV/M3U import, M3U8 export); **Torrent Downloader** (legal torrents with live speeds, peer stats, in-app media playback) |
| **Deals & Trackers** | **Free Apps** (paid-to-free deals, App Store top-free charts, curated open-source apps, subscription bundles); **Shop Price Tracker** (price history charts and drop alerts); **Ticket Availability Alerts** (background checks every 30 minutes); **My Bookings & Tickets** (flight/train/movie/hotel/doctor bookings with QR/barcodes, countdowns, calendar export) |
| **Media** | **Music** (local library, playlists and smart playlists, queue, synced lyrics, equalizer, Subsonic/Navidrome/Jellyfin servers, free Internet Archive music); **Video Player** (library and history, resume, MKV/AVI via FFmpeg, chapters, subtitles with sync and online search, video filters and audio equalizer, A-B loop, seek-bar thumbnails, screenshots, PiP); **Live TV** (free channels from iptv-org, M3U playlists and Xtream Codes, movies and series, XMLTV/EPG guide, favourites, recently watched, resume, quality and audio-track choice) |
| **Health** | **Workout** (1,300+ exercises with animated demos, sets, rest timer, PRs; based on Reclaim); **Health Tracker** (water, sleep, weight/BMI, steps, mood, reminders) |
| **Network** | **Voice & Video Calls** (by number over the internet or Device Link, in-call chat, reactions, raise hand, screen sharing, noise suppression, recording, tile view, PiP); **Device Chat** (peer-to-peer Wi-Fi chat with replies, reactions, edits, deletes, pins, read receipts, typing, photos/files); **shareAnything** (LocalSend-compatible Wi-Fi transfer for files, folders, text); **Screen Share** (low-latency wireless screen mirroring over Device Link); **Clipboard Sync** (automatic clipboard sync and history via Device Link); **FTP & Network Drives** (FTP/FTPS, SFTP, WebDAV, SMB, S3 via rclone); **Network Monitor** (local network, connected WebDeck devices, latency, speed test) |
| **Games** | **My Game Library** (track played/playing/backlog across stores, tips, walkthrough maps, trailers); **Free Game Giveaways** (Epic, Steam, GOG, Ubisoft, itch.io giveaways and subscription catalogs); **Game Price Compare** (30+ PC stores via CheapShark with watchlists and price alerts); **Chess** (full rules, 3 AI levels, local 2-player); **Tic-Tac-Toe** (unbeatable/casual AI or 2-player); **2048** (sliding puzzle with undo); **Flash Player** (.swf via Ruffle) |
| **Developer** | **Developer Toolkit** (30+ offline utilities); **API Client** (Postman-style HTTP client with collections and environments); **Terminal** (run shell commands, git, npm, python); **Database Studio** (SQLite, PostgreSQL, MySQL, MongoDB, REST); **Alpine Linux Runner & Host** (run apk packages, Python/Node/Go servers, port forwarding); **Font Converter & Inspector** (TTF/OTF → WOFF/WOFF2, glyph inspector, `@font-face` CSS) |
| **Archive** | **ZIP Tool**: create, browse, and extract ZIP archives offline |
| **Business** | **Invoice Generator**: professional PDF invoices with line items, tax, and auto-numbering |
| **3D** | **3D Model Converter**: OBJ ⇄ STL (binary/ASCII) offline |
| **Tools** | **Password Vault** (AES-256 on device; logins with TOTP codes, cards, bank accounts, identities, PINs, notes, generator, breach check, Bitwarden/browser CSV import/export); **Compass & Digital Level** (true/magnetic north, World Magnetic Model, live GPS, track recording, elevation chart, OpenStreetMap, GPX import/export, bubble level) |

**Device Link** (Settings → Device Link) connects WebDeck on your phone and computers on the same Wi-Fi: devices discover each other, pair once with a 6-digit code, and every message, file and clipboard update is signed with the shared secret. Everything stays on your local Wi-Fi — nothing goes to a server, and it is off by default.

More can be added through remote catalogs in Settings → Store sources, with no WebDeck release needed.

**Upstream tracking.** Apps that follow an open-source project name it in `webdeck.json` (`"upstream": {"repo", "license", "baseline", "uses"}`). Once a day Toolkit asks GitHub for each project's latest release (`lib/runtime/upstream_service.dart`, cached in `<Toolkit>/upstream.json`). The Store marks an app whose project has moved past its `baseline` and lists them all under the Upstream button. Helper tools update themselves: a Toolkit-managed yt-dlp is replaced as soon as a new release is out. Apps with `"uses": "features"` re-implement their project, so a new release is ported by hand and the `baseline` moved up afterwards.

To build an app, see [docs/building-apps.md](docs/building-apps.md).

Toolkit no longer installs plain web projects; only Store apps and custom extensions (`webdeck.json`). Apps sideloaded before this change keep working.

---

## Screenshots

### Home & Store

| Home (Apps Launcher) | Store — Essentials (Icons) |
| :---: | :---: |
| ![Home Apps Launcher](docs/screenshots/screenshot-02.png) | ![Store Essentials Icons](docs/screenshots/screenshot-12.png) |

| Store — Essentials (Grid) | Store — Discover |
| :---: | :---: |
| ![Store Essentials Grid](docs/screenshots/screenshot-13.png) | ![Store Discover](docs/screenshots/screenshot-14.png) |

| Store — Connect & Explore | Settings & Managed Tools |
| :---: | :---: |
| ![Store Connect & Explore](docs/screenshots/screenshot-15.png) | ![Settings](docs/screenshots/screenshot-16.png) |

| Build an Extension | |
| :---: | :---: |
| ![Build an Extension](docs/screenshots/screenshot-17.png) | |

### Built-in Apps

| PDF Toolkit | Image Converter |
| :---: | :---: |
| ![PDF Toolkit](docs/screenshots/screenshot-03.png) | ![Image Converter](docs/screenshots/screenshot-01.png) |

| Notes & Checklists | Document Converter |
| :---: | :---: |
| ![Notes & Checklists](docs/screenshots/screenshot-04.png) | ![Document Converter](docs/screenshots/screenshot-09.png) |

| Audio Converter | Video Downloader |
| :---: | :---: |
| ![Audio Converter](docs/screenshots/screenshot-08.png) | ![Video Downloader](docs/screenshots/screenshot-06.png) |

| Audio Downloader | Books |
| :---: | :---: |
| ![Audio Downloader](docs/screenshots/screenshot-07.png) | ![Books](docs/screenshots/screenshot-10.png) |

| Workout | shareAnything |
| :---: | :---: |
| ![Workout](docs/screenshots/screenshot-11.png) | ![shareAnything](docs/screenshots/screenshot-05.png) |

---

## What it does

Everything runs locally on your device — works offline, nothing goes to a server, and all app data stays local:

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

Everything happens locally on your device (`127.0.0.1` loopback + local storage) — nothing goes to a remote server and all files stay on-device:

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

Media apps follow these projects. The copyleft ones (GPL/LGPL) are used for their features only and no code is copied: Music follows [Feishin](https://github.com/jeffvli/feishin) (GPL-3.0), Video Player follows [IINA](https://github.com/iina/iina) (GPL-3.0), Video Downloader follows [Seal](https://github.com/JunkFood02/Seal) (GPL-3.0), Audio Downloader follows [Mornye](https://github.com/mornyeapp/Mornye) (LGPL-3.0) and Radio follows [freqcast](https://github.com/z0rats/freqcast) (GPL-3.0). Books follows [Theorem](https://github.com/Fundaments-Work/Theorem) (MIT); the Manga & Comic Reader follows [Komikku](https://github.com/komikku-app/komikku) (Apache-2.0); the Text Scanner follows [Text Fairy](https://github.com/renard314/textfairy) (Apache-2.0); shareAnything speaks the [LocalSend](https://github.com/localsend/localsend) protocol (Apache-2.0). Android helpers (Python, FFmpeg, QuickJS) come from [youtubedl-android](https://github.com/JunkFood02/youtubedl-android) (GPL-3.0) as unmodified binaries. The Text Scanner downloads extra Tesseract language models (Apache-2.0) from the tesseract.js-data packages on jsDelivr; the vendored tesseract.js worker carries a one-line fix noted in `assets/runtime/vendor/LICENSES.md`. Manga titles come from the MangaDex API; comics from the Internet Archive; tracking uses the AniList API. Comic archives (RAR, 7z, TAR) are read with [libarchive.js](https://github.com/nika-begiashvili/libarchivejs) (MIT). Extension sources are served by [Suwayomi-Server](https://github.com/Suwayomi/Suwayomi-Server) (MPL-2.0): on a computer Toolkit can download its official release (checksum-verified, unmodified) into its tools folder and run it on 127.0.0.1 only, or the user can point the app at their own; the app only talks to its GraphQL API, and the [keiyoushi extensions](https://github.com/keiyoushi/extensions) (Apache-2.0) are installed by that server.

Fan tooling for local web apps. Ship only software you have rights to distribute. Mario / third-party game assets remain property of their owners.
