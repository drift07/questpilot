const WORKER_SOURCE =
  'let t;onmessage=(e)=>{clearTimeout(t);if(e.data>=0)t=setTimeout(()=>postMessage(0),e.data)}';

/**
 * One-shot timer that keeps its pace while the game covers the browser. Chrome slows page timers
 * to as little as one per minute in a hidden tab, but not the timers of a worker. The worker
 * sleeps between ticks, so it costs no CPU.
 */
export function createSteadyTimer(onFire: () => void) {
  let worker: Worker | null = null;
  let fallback: number | undefined;
  try {
    const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
    worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.onmessage = onFire;
  } catch {
    worker = null;
  }

  return {
    schedule(delayMs: number) {
      if (worker) {
        worker.postMessage(delayMs);
        return;
      }
      window.clearTimeout(fallback);
      fallback = window.setTimeout(onFire, delayMs);
    },
    dispose() {
      window.clearTimeout(fallback);
      worker?.terminate();
      worker = null;
    },
  };
}
