// Starts another copy of the program that keeps running after this process exits.
//
// Windows: Node puts every child it starts (unless detached) into a job object that
// Windows kills as soon as the parent exits, so a plain spawn() dies with the old
// version. A detached child survives but gets no console window. PowerShell's
// Start-Process gives the program its own console window outside that job (children
// of PowerShell break away from it), and tells us the new process id.
//
// macOS and Linux: a detached child in its own session, so closing a terminal does
// not stop it.

import { EventEmitter } from 'node:events';
import { execFile, spawn } from 'node:child_process';
import { log } from '../log.js';

const POWERSHELL_TIMEOUT_MS = 30_000;
const EXIT_POLL_MS = 250;
const START_SCRIPT = [
  '$p = Start-Process -FilePath $env:IVAC_START_EXE -ArgumentList $env:IVAC_START_ARGS -PassThru',
  '[Console]::Out.Write($p.Id)',
].join('; ');

/** True while a process with this id exists. */
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/**
 * A handle for a process we did not spawn directly, shaped like a ChildProcess
 * where the updater needs it: pid, exitCode, 'exit' event and kill().
 */
export function watchPid(pid, { isAlive = pidAlive, pollMs = EXIT_POLL_MS } = {}) {
  const handle = new EventEmitter();
  let exitCode = null;
  const timer = setInterval(() => {
    if (isAlive(pid)) return;
    clearInterval(timer);
    exitCode = 0;
    handle.emit('exit', exitCode);
  }, pollMs);
  timer.unref();
  handle.pid = pid;
  handle.kill = () => {
    try {
      process.kill(pid);
    } catch {
      // already gone
    }
  };
  Object.defineProperty(handle, 'exitCode', { get: () => exitCode, enumerable: true });
  return handle;
}

/** Windows: Start-Process through PowerShell; resolves the new process id. */
function startWithPowerShell(exe, args, env, execImpl) {
  return new Promise((resolve, reject) => {
    execImpl('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', START_SCRIPT], {
      env: { ...env, IVAC_START_EXE: exe, IVAC_START_ARGS: args.join(' ') },
      windowsHide: true,
      timeout: POWERSHELL_TIMEOUT_MS,
    }, (err, stdout) => {
      const pid = Number.parseInt(String(stdout).trim(), 10);
      if (err || !Number.isInteger(pid) || pid <= 0) reject(err || new Error(`PowerShell did not report a process id (${String(stdout).trim() || 'no output'})`));
      else resolve(pid);
    });
  });
}

function spawnDetached(exe, args, env, spawnImpl) {
  const child = spawnImpl(exe, args, { detached: true, stdio: 'ignore', env, windowsHide: true });
  child.on('error', (err) => log.error('Could not start the program:', err));
  child.unref();
  return child;
}

/**
 * Starts `exe args` so it outlives this process. Resolves a handle with pid,
 * exitCode, an 'exit' event and kill().
 * @param {string} exe
 * @param {string[]} args no spaces inside one argument (they are joined for PowerShell)
 */
export async function launchProgram(exe, args, { env = process.env, platform = process.platform, execImpl = execFile, spawnImpl = spawn } = {}) {
  if (platform !== 'win32') return spawnDetached(exe, args, env, spawnImpl);
  try {
    return watchPid(await startWithPowerShell(exe, args, env, execImpl));
  } catch (err) {
    // Still better than nothing: it runs (without a window) and stops with Quit in Settings.
    log.warn(`  ! Could not open the new version in its own window (${err.message}); starting it in the background.`);
    return spawnDetached(exe, args, env, spawnImpl);
  }
}
