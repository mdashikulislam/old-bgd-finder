// Builds the one-file program for the computer this runs on, with the Node.js
// that runs this script (CI uses Node 24 on Windows, macOS and Ubuntu):
//
//   node scripts/build.mjs
//
// Output in dist/release/:
//   Windows  IvacBGDScanner-win-x64.exe   (bare program, used by the updater)
//            IvacBGDScanner-win-x64.zip   (IvacBGDScanner.exe + README.txt)
//   macOS    IvacBGDScanner-macos-arm64   (bare program, used by the updater)
//            IvacBGDScanner-macos-arm64.zip (IvacBGDScanner.app + README.txt)
//   Linux    IvacBGDScanner-linux-x64     (bare program, used by the updater)
//            IvacBGDScanner-linux-x64.tar.gz (IvacBGDScanner/ folder)
//
// Steps: bundle server.js and the PDF worker with esbuild, embed them and the
// page files into a copy of node with Node's single executable application
// feature (postject), then package for people.

import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const WORK = path.join(DIST, 'work');
const OUT = path.join(DIST, 'release');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
// BGD_BUILD_VERSION: a newer version number for the update test (scripts/update-e2e.mjs) only.
const VERSION = process.env.BGD_BUILD_VERSION || PKG.version;
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const PLATFORM = process.platform;
const OS_NAME = { win32: 'win', darwin: 'macos', linux: 'linux' }[PLATFORM];
const TAG = `${OS_NAME}-${process.arch}`;
const BASE = `IvacBGDScanner-${TAG}`;
const PROGRAM_NAME = PLATFORM === 'win32' ? 'IvacBGDScanner.exe' : 'IvacBGDScanner';

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...opts });
const step = (text) => console.log(`\n▸ ${text}`);

if (!OS_NAME) throw new Error(`Unsupported system: ${PLATFORM}`);

// pdfjs warns at load time that it cannot find its optional drawing library
// (@napi-rs/canvas). The app only reads text, so those warnings are noise here.
const quietPdfjs = {
  name: 'quiet-pdfjs',
  setup(b) {
    b.onLoad({ filter: /pdfjs-dist[\\/]legacy[\\/]build[\\/]pdf\.mjs$/ }, async (args) => {
      const src = await fs.promises.readFile(args.path, 'utf8');
      const patched = src.replace('let verbosity = VerbosityLevel.WARNINGS;', 'let verbosity = VerbosityLevel.ERRORS;');
      if (patched === src) throw new Error('pdfjs changed: update the quiet-pdfjs patch in scripts/build.mjs');
      return { contents: patched, loader: 'js' };
    });
  },
};

async function bundle(entry, outfile) {
  await build({
    entryPoints: [path.join(ROOT, entry)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['@napi-rs/canvas'],
    define: { __APP_VERSION__: JSON.stringify(VERSION) },
    plugins: [quietPdfjs],
    logLevel: 'warning',
    logOverride: { 'empty-import-meta': 'silent' },
    legalComments: 'none',
  });
}

/** Every file under public/, as SEA asset keys ("public/app.js" -> file path). */
function pageAssets() {
  const assets = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (!e.name.startsWith('.')) assets[path.relative(ROOT, full).split(path.sep).join('/')] = full;
    }
  };
  walk(path.join(ROOT, 'public'));
  return assets;
}

function readme() {
  const start = {
    win: 'Double-click IvacBGDScanner.exe. The first time, Windows may say "Windows protected your PC":\nclick "More info", then "Run anyway". The app opens in your web browser.\nKeep the small black window open while you use the app; close it to stop.',
    macos: 'Double-click IvacBGDScanner.app (you can move it to Applications first).\nThe first time, macOS says it cannot check the app: open System Settings >\nPrivacy & Security, scroll down and click "Open Anyway". The app opens in your web browser.\nTo stop it, use Quit in the app\'s Settings.',
    linux: 'Double-click IvacBGDScanner (in the Files app: right-click > "Run as a Program"),\nor run ./IvacBGDScanner in a terminal. The app opens in your web browser.\nTo stop it, use Quit in the app\'s Settings, or press Ctrl+C in the terminal.',
  }[OS_NAME];
  const data = {
    win: 'Your data is kept in the "database" folder next to the program.',
    macos: 'Your data is kept in ~/Library/Application Support/IvacBGDScanner.',
    linux: 'Your data is kept in the "database" folder next to the program.',
  }[OS_NAME];
  return `Ivac BGD Scanner ${VERSION}\n\nNothing to install.\n\n${start}\n\n${data}\nNew versions install from inside the app (Settings > Updates).\n`;
}

function infoPlist() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Ivac BGD Scanner</string>
  <key>CFBundleDisplayName</key><string>Ivac BGD Scanner</string>
  <key>CFBundleIdentifier</key><string>app.ivacbgdscanner</string>
  <key>CFBundleExecutable</key><string>IvacBGDScanner</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>LSUIElement</key><true/>
</dict>
</plist>
`;
}

async function main() {
  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(WORK, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });

  step(`Bundling ${VERSION} for ${TAG} with Node ${process.version}`);
  await bundle('server.js', path.join(WORK, 'app.cjs'));
  await bundle('lib/worker.js', path.join(WORK, 'worker.cjs'));

  step('Preparing the embedded files');
  const seaConfig = {
    main: path.join(WORK, 'app.cjs'),
    output: path.join(WORK, 'sea-prep.blob'),
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
    assets: { 'worker.cjs': path.join(WORK, 'worker.cjs'), ...pageAssets() },
  };
  const configFile = path.join(WORK, 'sea-config.json');
  fs.writeFileSync(configFile, JSON.stringify(seaConfig, null, 2));
  run(process.execPath, ['--experimental-sea-config', configFile]);

  step('Making the program');
  const program = path.join(WORK, PROGRAM_NAME);
  fs.copyFileSync(process.execPath, program);
  fs.chmodSync(program, 0o755);
  if (PLATFORM === 'darwin') run('codesign', ['--remove-signature', program]);
  if (PLATFORM === 'win32') {
    try {
      run('signtool', ['remove', '/s', program], { stdio: 'ignore' });
    } catch {
      // signtool is optional: an unsigned copy works the same
    }
  }
  const postject = path.join(ROOT, 'node_modules', 'postject', 'dist', 'cli.js');
  const postjectArgs = [postject, program, 'NODE_SEA_BLOB', seaConfig.output, '--sentinel-fuse', SEA_FUSE];
  if (PLATFORM === 'darwin') postjectArgs.push('--macho-segment-name', 'NODE_SEA');
  run(process.execPath, postjectArgs);
  if (PLATFORM === 'darwin') run('codesign', ['--sign', '-', program]); // Apple Silicon only runs signed code

  step('Self-test');
  const report = execFileSync(program, ['--self-test'], { encoding: 'utf8', timeout: 120_000 }).trim();
  console.log(report);
  if (!JSON.parse(report.split(/\r?\n/).pop()).ok) throw new Error('self-test failed');

  step('Packaging');
  fs.copyFileSync(program, path.join(OUT, PLATFORM === 'win32' ? `${BASE}.exe` : BASE));
  const stage = path.join(WORK, 'stage');
  fs.mkdirSync(stage, { recursive: true });
  if (PLATFORM === 'win32') {
    fs.copyFileSync(program, path.join(stage, PROGRAM_NAME));
    fs.writeFileSync(path.join(stage, 'README.txt'), readme().replace(/\n/g, '\r\n'));
    // Windows' own tar.exe makes zip files. Git Bash puts GNU tar first on PATH, which cannot
    // make zips and reads "D:\\..." as a network address, so call the system one by its full path.
    const windowsTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    run(windowsTar, ['-a', '-c', '-f', path.join(OUT, `${BASE}.zip`), '-C', stage, PROGRAM_NAME, 'README.txt']);
  } else if (PLATFORM === 'darwin') {
    const app = path.join(stage, 'IvacBGDScanner.app', 'Contents');
    fs.mkdirSync(path.join(app, 'MacOS'), { recursive: true });
    fs.copyFileSync(program, path.join(app, 'MacOS', PROGRAM_NAME));
    fs.chmodSync(path.join(app, 'MacOS', PROGRAM_NAME), 0o755);
    fs.writeFileSync(path.join(app, 'Info.plist'), infoPlist());
    fs.writeFileSync(path.join(stage, 'README.txt'), readme());
    run('ditto', ['-c', '-k', '--sequesterRsrc', stage, path.join(OUT, `${BASE}.zip`)]);
  } else {
    const folder = path.join(stage, 'IvacBGDScanner');
    fs.mkdirSync(folder, { recursive: true });
    fs.copyFileSync(program, path.join(folder, PROGRAM_NAME));
    fs.chmodSync(path.join(folder, PROGRAM_NAME), 0o755);
    fs.writeFileSync(path.join(folder, 'README.txt'), readme());
    run('tar', ['-czf', path.join(OUT, `${BASE}.tar.gz`), '-C', stage, 'IvacBGDScanner']);
  }

  step('Done');
  for (const name of fs.readdirSync(OUT)) {
    const mb = (fs.statSync(path.join(OUT, name)).size / 1024 / 1024).toFixed(1);
    console.log(`  ${name}  ${mb} MB`);
  }
}

main().catch((err) => {
  console.error(`\n✖ Build failed: ${err.message}`);
  process.exit(1);
});
