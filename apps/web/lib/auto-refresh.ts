/** Calls `refresh` on a timer, only while the page can be seen. */

export interface Visibility {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

/** Returns a function that stops it. */
export function startAutoRefresh(
  page: Visibility,
  refresh: () => void,
  intervalMs: number,
): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
  };
  const start = () => {
    timer ??= setInterval(refresh, intervalMs);
  };
  const onChange = () => {
    if (page.visibilityState !== 'visible') {
      stop();
      return;
    }
    // What is on screen is as old as the time away.
    refresh();
    start();
  };

  if (page.visibilityState === 'visible') start();
  page.addEventListener('visibilitychange', onChange);
  return () => {
    page.removeEventListener('visibilitychange', onChange);
    stop();
  };
}
