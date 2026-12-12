// The shared shape of the four scans (compare, search, analyze, duplicates): a
// Server-Sent Events stream that reports phases and progress, allows one scan at
// a time, stops when the page goes away, and ends with "done" or "fail".

const PROGRESS_INTERVAL_MS = 120;

/**
 * @param {{ scanRunning: boolean }} state shared with the other routes
 * @param {string} busyMessage shown when another scan is still running
 * @param {(ctx: { query: object, send: Function, signal: AbortSignal, startedAt: number }) => Promise<object | undefined>} work
 *   returns the "done" payload, or undefined when the scan was stopped
 */
export function scanStream(state, busyMessage, work) {
  return async (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const ac = new AbortController();
    res.on('close', () => ac.abort());

    if (state.scanRunning) {
      send('fail', { message: busyMessage });
      return res.end();
    }
    state.scanRunning = true;
    try {
      const result = await work({ query: req.query, send, signal: ac.signal, startedAt: Date.now() });
      if (result && !ac.signal.aborted) send('done', result);
    } catch (err) {
      send('fail', { message: err.message });
    } finally {
      state.scanRunning = false;
      res.end();
    }
  };
}

/**
 * Counts finished files across one or more extractAll() calls, remembers each as
 * known (so it may be previewed or edited later), and sends at most one progress
 * event per 120 ms (plus the last one).
 */
export function progressCounter({ total, send, knownFiles }) {
  let done = 0;
  let lastEmit = 0;
  return (rec, extra = {}) => {
    done++;
    knownFiles.add(rec.path);
    const now = Date.now();
    if (now - lastEmit > PROGRESS_INTERVAL_MS || done === total) {
      lastEmit = now;
      send('progress', { done, total, ...extra, current: rec.name });
    }
  };
}
