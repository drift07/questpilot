import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Mic, MicOff, ShieldAlert } from 'lucide-react';
import type { MicMode } from '../hooks/useLocalCoPilot';
import type { MiniHudView } from '../utils/miniHud';
import { listenForPushToTalk } from '../utils/pushToTalk';

interface MiniHudProps {
  hudWindow: Window;
  view: MiniHudView;
  isActive: boolean;
  micMode: MicMode;
  isPttPressed: boolean;
  onPttChange: (pressed: boolean) => void;
}

export function MiniHud({
  hudWindow,
  view,
  isActive,
  micMode,
  isPttPressed,
  onPttChange,
}: MiniHudProps) {
  const isPtt = isActive && micMode === 'push_to_talk';

  useEffect(() => {
    if (!isPtt) return;
    return listenForPushToTalk(hudWindow, onPttChange);
  }, [hudWindow, isPtt, onPttChange]);

  const micLabel = !isActive
    ? 'Co-Pilot off'
    : micMode === 'muted'
      ? 'Mic muted'
      : micMode === 'open_mic'
        ? 'Listening'
        : isPttPressed
          ? 'Listening, release to send'
          : 'Hold to talk (V / Space)';

  return createPortal(
    <div className="mini-hud">
      <div className="mini-hud-progress">
        <div className="progress-track">
          <div className="progress-fill" style={{ width: `${view.pct}%` }} />
        </div>
        <span className="completion-meter-numbers">
          {view.completed}/{view.total} ({view.pct}%)
        </span>
      </div>

      {view.warning && (
        <div className="mini-hud-warning" role="alert">
          <ShieldAlert size={14} />
          <div>
            <strong>{view.warning.title}</strong>
            <p>{view.warning.message}</p>
          </div>
        </div>
      )}

      <ol className="mini-hud-objectives" aria-label="Next objectives">
        {view.nextObjectives.map((m) => (
          <li key={m.id} className={m.status === 'in_progress' ? 'active' : ''}>
            <strong>{m.title}</strong>
            <span>{m.location}</span>
          </li>
        ))}
        {view.nextObjectives.length === 0 && !view.warning && <li>All objectives complete.</li>}
      </ol>

      <button
        type="button"
        className={`ptt-hold-btn ${isPttPressed ? 'transmitting' : ''}`}
        disabled={!isPtt}
        onPointerDown={() => onPttChange(true)}
        onPointerUp={() => onPttChange(false)}
        onPointerLeave={() => onPttChange(false)}
        onPointerCancel={() => onPttChange(false)}
      >
        {isActive && micMode !== 'muted' ? <Mic size={12} /> : <MicOff size={12} />} {micLabel}
      </button>
    </div>,
    hudWindow.document.body,
  );
}
