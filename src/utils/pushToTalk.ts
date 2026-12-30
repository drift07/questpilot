function blocksShortcut(target: EventTarget | null, code: string): boolean {
  // Checked by shape, not instanceof: elements in the pop-out window belong to another realm.
  const el = target as Partial<HTMLElement> | null;
  if (!el?.tagName) return false;
  if (/^(?:INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable) return true;
  // Space activates a focused button or slider, so only V may talk from there.
  return (
    code === 'Space' && (el.tagName === 'BUTTON' || el.getAttribute?.('role') === 'slider')
  );
}

/** Hold V or Space to talk while `win` has keyboard focus. Returns a cleanup function. */
export function listenForPushToTalk(win: Window, setPressed: (pressed: boolean) => void) {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.code !== 'KeyV' && e.code !== 'Space') return;
    if (e.ctrlKey || e.altKey || e.metaKey || blocksShortcut(e.target, e.code)) return;
    if (e.code === 'Space') e.preventDefault();
    if (!e.repeat) setPressed(true);
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.code === 'KeyV' || e.code === 'Space') setPressed(false);
  };
  // Switching to the game mid-press swallows the key-up, which would leave the mic open.
  const onBlur = () => setPressed(false);

  win.addEventListener('keydown', onKeyDown);
  win.addEventListener('keyup', onKeyUp);
  win.addEventListener('blur', onBlur);
  return () => {
    win.removeEventListener('keydown', onKeyDown);
    win.removeEventListener('keyup', onKeyUp);
    win.removeEventListener('blur', onBlur);
  };
}
