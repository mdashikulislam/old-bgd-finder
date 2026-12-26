# Ivac BGD Scanner

Scan a folder of **new** visa-application PDFs and find every applicant who already appears in an **old** archive folder. Sub-folders are scanned at any depth. All processing happens locally; what the app remembers is kept in a local SQLite file.

## Download and run (no install)

Get the file for your computer from the [Releases page](https://github.com/mdashikulislam/old-bgd-finder/releases). Nothing else needs installing: Node.js is built into the program.

| Computer | Download | Start it |
|---|---|---|
| Windows 10/11 (64-bit) | `IvacBGDScanner-win-x64.zip` | Unzip, then double-click `IvacBGDScanner.exe`. The first time, Windows SmartScreen may say "Windows protected your PC": click **More info**, then **Run anyway**. |
| Mac with Apple Silicon (M1 or newer) | `IvacBGDScanner-macos-arm64.zip` | Unzip and move `IvacBGDScanner.app` to Applications. The first time, right-click it and choose **Open**, then **Open** again (on macOS 15 or newer: try to open it, then **System Settings → Privacy & Security → Open Anyway**). |
| Linux (64-bit) | `IvacBGDScanner-linux-x64.tar.gz` | Extract, then run `./IvacBGDScanner`. |

The app opens in your browser at http://localhost:4321. It only answers on this computer; nobody else on the network can reach it.

- **Stop it**: Settings (gear button) → **Quit Ivac BGD Scanner**. On Windows and Linux, closing the black window also stops it. Starting it again while it is already running just opens the browser tab.
- **Your data**: on Windows and Linux it is kept in the `database` folder next to the program, so the whole folder can live on a USB stick. If that folder cannot be written (for example in Program Files), it goes to your user folder instead (`%LOCALAPPDATA%\IvacBGDScanner` or `~/.local/share/ivac-bgd-scanner`). On a Mac it is in `~/Library/Application Support/IvacBGDScanner`. Settings shows the folder in use.
- **Updates are required**: the app checks the Releases page when it starts and every hour. When a newer version is out, the app cannot be used until it is installed: a screen covers the app with **Update now**, which downloads it, checks its signature and checksum, backs up the database, and restarts into the new version (on Windows it opens in a new window; close that window to stop it); if the new version does not start, the old one comes back with your data. When the computer is offline (or GitHub cannot be reached) the app keeps working. Test (beta) versions can be included in Settings. If the program folder is read-only, the screen links to the download instead. Logs are in the `logs` folder inside the data folder.
- The programs are not code-signed yet, which is why Windows and macOS warn the first time.

## Run from source (developers)

Requires Node.js 22.13 or newer (it uses Node's built-in SQLite); the release builds use Node 24 (`.nvmrc`).

```bash
npm install
npm start
```

For development, `npm run dev` runs it with nodemon, which restarts the server whenever `server.js` or `lib/` changes. Files in `public/` are served fresh, so a browser refresh is enough for them.

| Command | What it does |
|---|---|
| `npm test` | Unit and integration tests (made-up sample PDFs only) |
| `npm run test:coverage` | The same, with a coverage report |
| `npm run build` | Builds the one-file program for this computer into `dist/release/` (needs Node 24) |
| `npm run smoke` | Starts the built program and checks it like a user would |
| `node scripts/update-e2e.mjs <old> <new>` | A real self-update between two builds, from a release server on this computer (build the newer one with `BGD_BUILD_VERSION=99.0.0 npm run build`) |

### Releasing

1. `npm version 1.2.0` (or `1.2.0-beta.0` for a test version) updates `package.json` and creates the tag.
2. `git push --follow-tags`.

The `release` workflow builds and checks the program on Windows, macOS and Ubuntu, signs `SHA256SUMS.txt` with the `UPDATE_SIGNING_KEY` secret and publishes the GitHub release (a test version when the tag has a dash). Installed copies only accept updates whose checksum list is signed by that key; its public half is in `lib/update/config.js`. Keep the private key backed up: without it, installed copies cannot be updated automatically.

## How it works

1. **Browse** opens your system's folder picker (Finder, Explorer, zenity or kdialog). If none is available, a built-in folder browser opens instead. You can also paste a path, including one copied with quotes from Explorer or dragged from a terminal; `~` means your home folder.
2. **Compare** reads every PDF in both folders and extracts: passport no., NID / birth reg. no., given name, surname, date of birth, father's name, mother's name, mobile, email, application ID and date of journey (which can also be edited, and turns red when it is before the next slot date).
3. Each new applicant is checked against the old archive using the one rule you select (Passport No. by default):

| Rule             | Confidence |
|------------------|-----------:|
| Passport No.     | 100%       |
| NID / Birth Reg. | 100%       |
| Email            | 90%        |
| Phone            | 85%        |
| Given Name       | 50%        |
| Surname          | 40%        |

Name matching ignores word order and prefixes such as MD / MST / MOHAMMAD.

4. Results show where each match was found (full path), which fields match (green) and which differ (red). From there you can preview the PDF, show it in its folder, copy the path, or export everything to CSV.

## Search PDFs

The **Search PDFs** tab looks up one or more values in any folder (sub-folders included). Type a passport no., NID, given name, surname, email, phone or application ID. Separate several values with commas. "Look in" limits the search to one field, or leave it on **Any field**. Each matching PDF shows all of its extracted data with the matching values highlighted, plus its file location. Values that weren't found in any PDF are listed in red.

The **Analyzer** tab reads every PDF in one folder (sub-folders included) and lists each applicant's given name, surname, application ID, NID, phone number, email address, web registration date and date of journey, together with the file's location. The filter box narrows the list, and **Export CSV** downloads what is shown.

The **Duplicate Finder** tab reads every PDF in one folder (sub-folders included) and groups files that belong to the same applicant. Choose what to match on: Passport No., NID / BRN, Given Name, Surname, Email, Phone, Application ID, or **Any field**, which checks the passport, NID, email, phone and application ID values. Every shared value gets its own card listing the PDFs that contain it, with the matching value highlighted on each file, so a file can appear under several cards. **Export CSV** downloads the groups.

## Notes

- When run from source, everything the app remembers is kept in the **`database/`** folder (git-ignored): the SQLite database `database/app.db`, and `database/backups/` for the copy of each PDF taken before it is edited. The database tables are:
  - **settings**: folders, tab, theme and options, shared by every browser.
  - **slot_dates**: the IVAC slot dates, downloaded on start and on every page load, kept for when the app is offline.
- Data read out of PDFs is not stored (every scan reads the PDFs fresh), and edits are not logged; an edit only leaves its backup copy in `database/backups/`.
- The database is created automatically on first start, with an automatic migration from older versions that kept data in `.cache/`: the slot dates of an earlier `.cache/app.db` are imported, backups are moved to `database/backups/`, and the old scan cache (`pdf-index.json`) is deleted. A database from an earlier SQLite version is upgraded in place (its scan cache and edit log tables are dropped). Only after the import is saved and checked are the old files deleted and `.cache/` removed; an old database that could not be read is left there and reported. Settings saved in the browser are copied in the first time the page opens.
- On a normal stop (Ctrl+C, or a nodemon restart) the database is closed, so `database/app.db` holds everything. To copy it while the app runs, also copy `app.db-wal` and `app.db-shm`.
- PDFs are parsed in parallel worker threads.
- Scanned image-only PDFs have no text layer. They appear in the **Unreadable** tab.
- Set `PORT=5000` to change the port, `NO_OPEN=1` to stop the browser opening automatically, and `BGD_DATA_DIR=/some/folder` to keep the database and backups somewhere other than `database/` (nothing is then imported from `.cache/`).
