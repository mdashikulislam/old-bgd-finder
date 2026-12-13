# Plan: Ivac BGD Scanner as a portable app for Windows, macOS and Ubuntu

Status: **built** on branch `feat/portable-builds` (2026-12-13). The README's "Download and run" and "Releasing" sections describe the result. Where the build differs from this plan:

- Builds: Windows x64, macOS Apple Silicon and Linux x64 (no macOS Intel or ARM Linux builds yet). The runtime is Node 24.
- macOS ships as `IvacBGDScanner.app` without a Dock icon. Its data is always in `~/Library/Application Support/IvacBGDScanner`, because macOS runs a freshly downloaded app from a read-only copy.
- Windows ships as a zip containing `IvacBGDScanner.exe` and a README, and the update downloads the bare `.exe`.
- The programs are unsigned for now, and updates are trusted through an ed25519-signed `SHA256SUMS.txt`.
- The server listens on localhost and refuses other Host names (DNS rebinding) and requests from other websites.

The rest of this document is the original plan.

## What we are building

Every user runs the app **on their own computer**, and it opens in their own web browser, as it does on your Mac today:

| System | What the user downloads | How they start it |
|---|---|---|
| **Windows** 10 / 11 | `IvacBGDScanner-win-x64.exe` (portable, no install, no admin rights) | Double-click the exe. A small console window opens and the app opens in the default browser. |
| **macOS** (Apple Silicon and Intel) | `IvacBGDScanner-macos-arm64.zip` / `-macos-x64.zip` | Unzip, double-click `IvacBGDScanner`. The app opens in Safari, Chrome or whatever browser is the default. |
| **Ubuntu** / other Linux (x64) | `IvacBGDScanner-linux-x64.tar.gz` | Extract, run `./IvacBGDScanner`. The app opens in the default browser. |
| **Any system, from source** (developers) | `git clone` + Node.js | `npm install` then `npm start`, as today. |

There is **no LAN mode and no shared server**: nobody connects to someone else's computer. The server keeps listening only on `127.0.0.1`, so only the person at that computer can open the app.

The app already does most of this today:
- It opens the default browser on start on all three systems (`open` on macOS, `explorer.exe` on Windows, `xdg-open` on Linux, in `server.js`).
- The folder picker already has a native window on all three (Finder dialog on macOS, the Windows folder dialog through PowerShell, zenity or kdialog on Linux), with the in-page folder browser as a fallback.

What is missing is the packaging, the release process and updates.

## Short answers

| Question | Answer |
|---|---|
| How is it built? | With **Node Single Executable Applications (SEA)**: the app is bundled into one JavaScript file with esbuild and injected into a copy of the official Node runtime for each system. That gives one program file per system (about 30 MB zipped) that needs nothing else installed. |
| Do I need a Windows PC or Linux PC to build? | No. GitHub Actions builds each version on real Windows, macOS and Ubuntu machines in the cloud and tests it there. |
| Where is the data? | In a `database` folder next to the program, so the whole folder can be copied or run from a USB stick. If that folder is read-only, the app uses the user's app-data folder instead and shows a banner. |
| How are GitHub branches managed? | `master` always works. Every change is a short branch (`feat/…`, `fix/…`) merged by pull request after tests pass on all three systems. A release is a version tag such as `v1.1.0`; pushing it builds, tests and publishes all downloads on the Releases page. |
| How do users get updates? | The app checks GitHub Releases once a day and shows an **Update** banner. One click downloads the new version for that system, checks its checksum and signature, backs up the database, replaces the program and restarts. If the new version fails to start, the old one comes back automatically. Users can turn update checks off. |

## Before anything else: 3 things to fix even without packaging

These were found while planning and matter today, on the Mac:

1. **No Host-header check.** A malicious website you visit could use DNS rebinding to reach the app's API on `127.0.0.1` and list folders or read scanned PDFs. Fix: accept only `localhost`, `127.0.0.1` and `[::1]` as the Host and refuse everything else with 421. Also reject cross-site POSTs (Origin / `Sec-Fetch-Site` check).
2. **Closing the window on Windows does not close the database cleanly.** `server.js` handles SIGINT, SIGTERM and SIGUSR2, but closing a console window sends SIGHUP (Ctrl+Break sends SIGBREAK).
3. **The comment above `knownFiles` in `server.js` says scanned files are also recorded in the database; they are not.** After any restart, files must be scanned again before they can be previewed or edited. Either fix the comment or store them.

## 1. What blocks a single program file today (checked in the code)

| Problem | Where | Fix |
|---|---|---|
| `await import('node:sqlite')` at the top level | `lib/db.js:24` | esbuild cannot turn top-level await into the CommonJS that SEA needs. Use `process.getBuiltinModule('node:sqlite')`. |
| Paths built from `import.meta.url` | `lib/db.js:26`, `lib/scanner.js:10`, `server.js:17` | There is no repo folder inside a packaged program. New `lib/runtime.js` decides the app folder: the program's folder when packaged, the repo in development. |
| Worker started from the file `lib/worker.js` | `lib/scanner.js` | SEA has no virtual file system. Bundle the worker and start it from code (`new Worker(code, { eval: true })`). |
| pdfjs loads its worker with a dynamic import | `pdfjs-dist` | Preload it: `globalThis.pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs')`. |
| `public/` served from disk | `server.js:23` | Serve the files from SEA assets when packaged. |
| `server.js` 685 lines, `public/app.js` 1757 lines | | New features go in new files; split `server.js` into `lib/routes/*`. |

## 2. Packaging options compared

| | **Node SEA (recommended)** | @yao-pkg/pkg | Portable folder (Node + app files + start script) | Electron |
|---|---|---|---|---|
| One program file | Yes | Yes | No (a folder) | Yes |
| Windows, macOS, Linux | Yes | Yes | Yes | Yes |
| Built-in SQLite | Yes, official Node (to confirm in Phase 0) | Probably | Yes | Unverified |
| Antivirus false alarms on Windows | Medium | **High** (often used by malware) | **Low** (`node.exe` is signed) | Medium |
| Size | ~30 MB zipped | ~25 MB | ~30 MB zipped | ~80 MB+, slow start |
| Opens in the user's own browser | Yes | Yes | Yes | No, it has its own window |
| Updates | Replace one file | Replace one file | Replace the `app` folder (easiest) | Its auto-updater does not support the portable Windows build |
| Effort | Medium | Medium | Low | High |

**Recommendation:** SEA, with the portable folder as the fallback. Both use the same code changes (Phase 1), so no work is wasted if SEA fails the first test.

## 3. Portable behaviour (all three systems)

```
IvacBGDScanner/                 (any folder, or a USB stick)
  IvacBGDScanner(.exe)
  IvacBGDScanner(.exe).old      previous version, for manual rollback
  database/
    app.db
    backups/                    PDF backups before edits (as today)
    update-backups/             database copy before each update (last 3 kept)
    logs/app-YYYY-MM-DD.log     14 days kept
    instance.json               stops a second copy from starting
```

- **Read-only folder** (write-protected USB stick, Program Files, a mounted disk image on macOS): the data goes to `%LOCALAPPDATA%\IvacBGDScanner` on Windows, `~/Library/Application Support/IvacBGDScanner` on macOS, `~/.local/share/ivac-bgd-scanner` on Linux. A banner says where. Self-update is disabled in that case.
- **Starting twice** opens the browser on the copy that is already running.
- **A console or terminal window stays open** while the app runs (a tray or menu-bar icon would need a native helper, which raises antivirus risk on Windows). Its title says "close this window to stop" and it prints the address and the data folder.
- **Stopping:** close the window, Ctrl+C, or a new **Quit** button in Settings. All three close the database cleanly.
- **Startup error:** the window stays open with the error ("Press Enter to close") instead of vanishing.
- **macOS:** double-clicking the program opens it in Terminal, which is fine. A proper `.app` with an icon in the Dock can come later.
- In development nothing changes: data stays in `database/` in the repo, and `BGD_DATA_DIR` still works.

## 4. First start on each system (what users will see)

The downloads are not signed at first (see section 7), so each system warns once:

| System | Warning | What the user does |
|---|---|---|
| Windows | SmartScreen: "Windows protected your PC" | More info → Run anyway |
| macOS | "Apple could not verify IvacBGDScanner is free of malware" | System Settings → Privacy & Security → Open Anyway (or in Terminal: `xattr -d com.apple.quarantine IvacBGDScanner`) |
| Ubuntu | None, but the file must be executable | Already set inside the `.tar.gz`; otherwise `chmod +x IvacBGDScanner` |

Updates installed by the app itself don't show these warnings again, because files the app downloads are not marked as coming from the internet.

## 5. GitHub branches and releases

- **Branches:** `master` always works. Changes go on `feat/…`, `fix/…` or `chore/…` branches and merge by pull request (squash merge, title in the `feat: …` / `fix: …` format). No `develop` branch. An urgent fix is a `fix/…` PR followed by a patch tag.
- **Protect `master`** (GitHub → Settings → Rules, free for public repos): require a PR, require the CI checks to pass, block force pushes. Only you can create `v*` tags.
- **Versions:** SemVer from `package.json`. Release with `npm version minor` (creates the commit and the tag `v1.1.0`) then `git push --follow-tags`. Beta: `npm version prerelease --preid beta` → `v1.2.0-beta.0`.
- **CI** (`.github/workflows/ci.yml`, on every PR and push to `master`): runs the tests and builds the program on `windows-latest`, `macos-latest` (Apple Silicon) and `ubuntu-latest`, then starts each build, calls its API with fake test PDFs, and keeps the builds as 7-day downloads. This is how you get Windows and Linux builds without those computers.
- **Release** (`.github/workflows/release.yml`, on a `v*` tag): the same builds plus an Intel Mac build if still wanted, a check that the tag matches `package.json`, a `SHA256SUMS.txt` signed with a private key kept as a GitHub secret, and a GitHub Release with auto-generated notes. Download names never change, so the updater and README links keep working:
  - `IvacBGDScanner-win-x64.exe` and `IvacBGDScanner-vX.Y.Z-win-x64.zip`
  - `IvacBGDScanner-macos-arm64.zip` and `IvacBGDScanner-macos-x64.zip`
  - `IvacBGDScanner-linux-x64.tar.gz`
  - `SHA256SUMS.txt` and `SHA256SUMS.txt.sig`
- Every release ships a Node runtime inside it, so when Node publishes a security fix you should cut a patch release.

## 6. Updates

1. **Check:** on start and every 24 hours, the app asks the GitHub Releases API for the latest version (the repo is public, so no token is needed). It sends a generic `User-Agent: IvacBGDScanner/<version>` and nothing personal. Offline or rate-limited simply means "unknown".
2. **Banner:** "Version X is available" with the release notes and an **Update** button.
3. **Install** (one click, never automatic, refused while a scan runs):
   1. Download the build for this system and processor next to the current program.
   2. Check its size, verify the signature on `SHA256SUMS.txt` with the public key built into the app, then check the file's SHA-256. Any mismatch deletes the download.
   3. Run the new program with `--self-test`; it must report the expected version.
   4. Copy the database to `database/update-backups/`.
   5. Rename the running program to `.old` (Windows, macOS and Linux all allow renaming a running program) and the new one into its place. On macOS and Linux, keep the executable permission.
   6. Close the server and database, start the new program, and wait up to 60 seconds for it to answer. The browser page reloads by itself.
   7. **If it fails:** stop it, put the old program back, restore the database copy if the new version changed its format, and show an error.
4. **Turning it off:** a Settings switch, `BGD_NO_UPDATE_CHECK=1`, or `--no-update-check`.
5. **From-source users** (`npm start`) get a banner only, with "run `git pull` and `npm install`"; no self-replace.
6. **Database format changes** keep using the existing `PRAGMA user_version` migrations in `lib/db.js`. An older version already refuses a database made by a newer one, which is why rollback restores the backup.

## 7. Signing and antivirus

| Option | Rough cost (check current prices) | Effect |
|---|---|---|
| Unsigned, with checksums and signature | Free | One warning on first start (section 4). |
| Windows: Azure Trusted Signing | ~US$10/month | Easy in CI, but individual sign-up is limited to a few countries; check eligibility. |
| Windows: OV code-signing certificate | ~US$100–400/year, hardware token or cloud key | SmartScreen warning fades as the app builds reputation. |
| macOS: Apple Developer Program | US$99/year | Sign and notarize; no warning on first start. |

The macOS build must at least be ad-hoc signed (`codesign --sign -`) after the app is injected, or Apple Silicon Macs refuse to run it at all. The build script does this for free.

**Recommendation:** ship unsigned to your known users first; buy signing later if you share it widely. Against false antivirus alarms on Windows: no packers like UPX, fill in the exe's version info and icon, check each release on VirusTotal, and report false alarms to Microsoft. If Defender dislikes the PowerShell folder window (`nativePicker` in `server.js`), switch Windows to the in-page folder browser.

## 8. Tests to add

- **Unit / integration** (`node --test`, aim for 80% coverage):
  - app and data folder rules per system (packaged vs development, read-only fallback);
  - database upgrade keeps settings and slot dates;
  - PDF extraction through the worker pool, using fake PDFs made with pdf-lib (never real ones);
  - security: bad Host → 421, cross-site POST → 403;
  - update check (version order, offline, picking the right download per system and processor), signature check (tampered files rejected), replace and rollback in a temp folder;
  - single-instance lock (new, stale, live).
- **Smoke test in CI on all three systems:** start the built program with a temp data folder, check pages and API answer, scan 3 fake PDFs, press Quit, confirm the database closed cleanly.
- **Manual checklist** before the first public release: Windows 10 and 11 as a normal (non-admin) user, a recent macOS on Apple Silicon (and Intel if supported), Ubuntu 24.04 desktop. Check the first-start warning, the native folder window, Show in Explorer / Finder / file manager, a USB stick, a read-only folder, starting twice, closing the window, updating beta → beta, a deliberately broken beta rolling back, and Defender.

## 9. Roadmap

| Phase | What | Done when |
|---|---|---|
| **0. Spike** (throwaway branch `spike/sea`) | Build rough programs in GitHub Actions and try them: Windows on a real PC or a Windows VM on the Mac (UTM / Parallels), Ubuntu in a VM, macOS on your Mac. Answer: does SQLite work inside SEA, does the PDF worker run, do text extraction and static files work, does closing the window close the database, can a running program be renamed (including on exFAT USB sticks), what do Defender and VirusTotal say, how big and how fast is it. | Each build runs Analyze on fake PDFs. If SQLite or the worker fails, switch to the portable folder. |
| **1. Code changes + security fixes** | `lib/runtime.js`, changes in `lib/db.js`, `lib/scanner.js`, `lib/extractor.js`; static files from assets; Host and Origin checks; window-close signals; split `server.js` into `lib/routes/*` (tests first); `/api/health`. | `npm test` green, `npm start` behaves as before, the bundled file runs a scan, a fake Host gets 421. |
| **2. Portable behaviour** | Data folder and read-only fallback per system, single instance, log files, Quit button, `--self-test`, error pause. | Second launch opens the first; read-only folder shows the banner. |
| **3. Builds + CI** | `scripts/build.mjs` (Windows, macOS, Linux), smoke test, `.nvmrc`, `ci.yml`, protect `master`. | CI passes on all three systems and each build runs on a real computer. |
| **4. Release pipeline** | `release.yml`, checksum and signing scripts, signing key as a GitHub secret. | Tag `v1.1.0-beta.0` produces a pre-release with every download, and the checksums verify. |
| **5. Updater** | `lib/update/*`, update routes, banner, database backup. | beta.0 updates itself to beta.1 from the UI on each system; a broken beta.2 rolls back by itself. Then release **v1.1.0**, the first public version; every later change arrives as an update. |
| **6. Signing and docs** (ongoing) | README sections per system, a short `README.txt` in each download, signing once certificates are bought. | Each release notes its VirusTotal result. |

## 10. Decisions needed from you

1. **Node version** inside the builds. Node 22 support ends April 2027. Node 24 is supported until April 2028, and Node 26 (LTS since October 2026) until April 2029; check nodejs.org before picking. The Phase 0 test must use the chosen version.
2. **Intel Macs:** support them (one more build) or Apple Silicon only.
3. **Linux on ARM** (for example Raspberry Pi): needed, or x64 only.
4. **Read-only program folder:** use the app-data folder (recommended) or refuse to start.
5. **Signing:** unsigned first (recommended), or buy Windows and/or Apple signing now.
6. **Windows downloads:** both the bare exe and the zip (recommended), or only one.
7. **Public downloads:** the repo is public, so anyone can download the builds; the UNLICENSED licence doesn't stop that. A private repo would need a token inside the app for update checks, which is not recommended. Is public OK?
