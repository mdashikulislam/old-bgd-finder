// Stopping cleanly: closing the window, Ctrl+C, the Quit button or an update all
// run the same steps (stop the server, close the database, release the lock).

import { log } from './log.js';

// Closing a console window sends SIGHUP (Windows gives ~10 s); Ctrl+Break sends
// SIGBREAK on Windows; nodemon restarts with SIGUSR2.
const SIGNALS = process.platform === 'win32'
  ? ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']
  : ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGUSR2'];

/**
 * @param {{ exit?: (code: number) => void }} [options]
 */
export function createLifecycle({ exit = (code) => process.exit(code) } = {}) {
  const steps = [];
  let stopping = null;

  /** Runs the stop steps (last added first) once, then exits. */
  function stop(code = 0) {
    stopping ??= (async () => {
      for (const step of [...steps].reverse()) {
        try {
          await step();
        } catch (err) {
          log.error('A shutdown step failed:', err);
        }
      }
      exit(code);
    })();
    return stopping;
  }

  return {
    stop,
    /** Adds a step to run when the app stops. */
    onStop(step) {
      steps.push(step);
    },
    listenForSignals() {
      for (const signal of SIGNALS) process.on(signal, () => stop(0));
    },
  };
}
