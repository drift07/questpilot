import { useCallback, useEffect, useRef, useState } from 'react';

interface DocumentPictureInPicture {
  requestWindow: (options: { width: number; height: number }) => Promise<Window>;
}

const SIZE = { width: 340, height: 290 };

function copyStyles(target: Window) {
  for (const node of document.querySelectorAll('link[rel="stylesheet"], style')) {
    target.document.head.append(target.document.importNode(node, true));
  }
  target.document.title = 'QuestPilot Mini-HUD';
  target.document.documentElement.lang = 'en';
  target.document.body.className = 'mini-hud-window';
}

/** Always-on-top window where the browser offers one, otherwise an ordinary small popup. */
async function openWindow(): Promise<{ win: Window | null; isAlwaysOnTop: boolean }> {
  const pip = (window as unknown as { documentPictureInPicture?: DocumentPictureInPicture })
    .documentPictureInPicture;
  if (pip) {
    try {
      return { win: await pip.requestWindow(SIZE), isAlwaysOnTop: true };
    } catch {
      // Unavailable here (for example an embedded browser): use a popup instead.
    }
  }
  const features = `popup,width=${SIZE.width},height=${SIZE.height}`;
  return { win: window.open('', 'questpilot-mini-hud', features), isAlwaysOnTop: false };
}

export function useMiniHudWindow(onNotice: (title: string, message: string) => void) {
  const [hudWindow, setHudWindow] = useState<Window | null>(null);
  const windowRef = useRef<Window | null>(null);

  const close = useCallback(() => {
    windowRef.current?.close();
    windowRef.current = null;
    setHudWindow(null);
  }, []);

  const open = useCallback(async () => {
    const { win, isAlwaysOnTop } = await openWindow();
    if (!win) {
      onNotice(
        'Mini-HUD Blocked',
        'Your browser blocked the pop-out window. Allow pop-ups for localhost, or use Chrome or Edge.',
      );
      return;
    }
    win.document.head.replaceChildren();
    win.document.body.replaceChildren();
    copyStyles(win);
    win.addEventListener('pagehide', () => {
      if (windowRef.current !== win) return;
      windowRef.current = null;
      setHudWindow(null);
    });
    windowRef.current = win;
    setHudWindow(win);
    if (!isAlwaysOnTop) {
      onNotice(
        'Mini-HUD Opened as a Normal Window',
        'This browser cannot keep it above your game. Open QuestPilot in Chrome or Edge for an always-on-top HUD.',
      );
    }
  }, [onNotice]);

  useEffect(() => {
    window.addEventListener('pagehide', close);
    return () => {
      window.removeEventListener('pagehide', close);
      close();
    };
  }, [close]);

  return { hudWindow, openMiniHud: open, closeMiniHud: close };
}
