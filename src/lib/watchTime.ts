/** Les navigateurs mobiles suspendent les minuteurs en arrière-plan. */
export function watchTime(deadlineMs: number | null, refresh: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function sync() {
    clearTimeout(timer);
    const delay = deadlineMs === null ? 0 : deadlineMs - Date.now();
    if (delay > 0) timer = setTimeout(sync, Math.min(delay, 2_147_483_647));
    refresh();
  }
  sync();
  window.addEventListener('focus', sync);
  window.addEventListener('pageshow', sync);
  document.addEventListener('visibilitychange', sync);
  return () => {
    clearTimeout(timer);
    window.removeEventListener('focus', sync);
    window.removeEventListener('pageshow', sync);
    document.removeEventListener('visibilitychange', sync);
  };
}
