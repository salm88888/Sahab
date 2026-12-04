// Unthrottled Web Worker heartbeat for Miyah Al Sahab Driver GPS tracking
// Keeps periodic GPS sampling signals firing even when the browser tab is backgrounded.

let timerId = null;

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'START') {
    const intervalMs = typeof data.intervalMs === 'number' && data.intervalMs >= 5000
      ? data.intervalMs
      : 10000;
    if (timerId !== null) {
      clearInterval(timerId);
    }
    timerId = setInterval(() => {
      self.postMessage({ type: 'TICK', ts: Date.now() });
    }, intervalMs);
    self.postMessage({ type: 'STARTED', intervalMs });
  } else if (data.type === 'STOP') {
    if (timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }
    self.postMessage({ type: 'STOPPED' });
  }
});
