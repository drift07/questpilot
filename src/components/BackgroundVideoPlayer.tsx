import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { FolderOpen, Pause, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import type { WalkthroughMilestone, WalkthroughRoadmap } from '../types/roadmap';
import { formatTimecode } from '../utils/timecode';

export interface BackgroundVideoPlayerHandle {
  seekTo: (seconds: number, autoPlay?: boolean) => void;
  play: () => void;
  pause: () => void;
  getCurrentTime: () => number;
}

interface BackgroundVideoPlayerProps {
  roadmap: WalkthroughRoadmap;
  localVideoObjectUrl: string | null;
  onReattachLocalVideo: (objectUrl: string) => void;
  onTimeUpdate: (seconds: number) => void;
  onSelectMilestone: (milestone: WalkthroughMilestone) => void;
}

interface YouTubePlayerInstance {
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  mute: () => void;
  unMute: () => void;
  isMuted: () => boolean;
  getCurrentTime: () => number;
  getDuration: () => number;
  destroy: () => void;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        elementId: string | HTMLElement,
        options: {
          videoId: string;
          playerVars?: Record<string, number | string>;
          events?: {
            onReady?: () => void;
            onStateChange?: (e: { data: number }) => void;
          };
        },
      ) => YouTubePlayerInstance;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

function extractYouTubeId(url?: string): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.hostname === 'youtu.be') {
      return parsed.pathname.replace(/^\//, '') || null;
    }
    if (parsed.searchParams.get('v')) {
      return parsed.searchParams.get('v');
    }
    if (parsed.pathname.startsWith('/embed/')) {
      return parsed.pathname.replace('/embed/', '').split('/')[0] || null;
    }
  } catch {
    return null;
  }
  return null;
}

export const BackgroundVideoPlayer = forwardRef<
  BackgroundVideoPlayerHandle,
  BackgroundVideoPlayerProps
>(function BackgroundVideoPlayer(
  { roadmap, localVideoObjectUrl, onReattachLocalVideo, onTimeUpdate, onSelectMilestone },
  ref,
) {
  const youtubeId = useMemo(() => extractYouTubeId(roadmap.source_url), [roadmap.source_url]);
  const needsLocalReattach =
    roadmap.source_type === 'local_video' && !localVideoObjectUrl;
  const mode: 'youtube' | 'local' | 'local_reattach' | 'preset_sim' = youtubeId
    ? 'youtube'
    : localVideoObjectUrl
      ? 'local'
      : needsLocalReattach
        ? 'local_reattach'
        : 'preset_sim';

  const htmlVideoRef = useRef<HTMLVideoElement | null>(null);
  const ytContainerRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<YouTubePlayerInstance | null>(null);
  const reattachInputRef = useRef<HTMLInputElement | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);

  const estimatedMaxDuration = useMemo(() => {
    const maxMilestone = roadmap.milestones.reduce(
      (acc, m) => Math.max(acc, m.timestamp_sec),
      180,
    );
    return maxMilestone + 45;
  }, [roadmap.milestones]);

  const [duration, setDuration] = useState(estimatedMaxDuration);

  useEffect(() => {
    if (mode !== 'youtube' || !youtubeId || !ytContainerRef.current) return;

    let cancelled = false;

    const mountPlayer = () => {
      if (cancelled || !ytContainerRef.current || !window.YT?.Player) return;
      ytContainerRef.current.innerHTML = '';
      const targetDiv = document.createElement('div');
      ytContainerRef.current.appendChild(targetDiv);

      const player = new window.YT.Player(targetDiv, {
        videoId: youtubeId,
        playerVars: {
          autoplay: 0,
          controls: 1,
          rel: 0,
          modestbranding: 1,
        },
        events: {
          onReady: () => {
            if (cancelled) return;
            player.mute();
            setIsMuted(true);
            const dur = player.getDuration();
            if (dur > 0) setDuration(dur);
          },
          onStateChange: (e) => {
            if (cancelled) return;
            setIsPlaying(e.data === 1);
            const dur = player.getDuration();
            if (dur > 0) setDuration(dur);
          },
        },
      });
      ytPlayerRef.current = player;
    };

    if (window.YT?.Player) {
      mountPlayer();
    } else {
      const existingScript = document.querySelector(
        'script[src="https://www.youtube.com/iframe_api"]',
      );
      if (!existingScript) {
        const tag = document.createElement('script');
        tag.src = 'https://www.youtube.com/iframe_api';
        document.head.appendChild(tag);
      }
      const prevCb = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        prevCb?.();
        mountPlayer();
      };
    }

    const pollTimer = window.setInterval(() => {
      const p = ytPlayerRef.current;
      if (p && typeof p.getCurrentTime === 'function') {
        const t = p.getCurrentTime() || 0;
        setCurrentTime(t);
        onTimeUpdate(t);
      }
    }, 500);

    return () => {
      cancelled = true;
      window.clearInterval(pollTimer);
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {
          // Ignore destroy race
        }
        ytPlayerRef.current = null;
      }
    };
  }, [mode, youtubeId, onTimeUpdate]);

  useEffect(() => {
    if (mode !== 'preset_sim' || !isPlaying) return;
    const timer = window.setInterval(() => {
      setCurrentTime((prev) => {
        const next = prev + 0.5;
        if (next >= duration) {
          setIsPlaying(false);
          onTimeUpdate(duration);
          return duration;
        }
        onTimeUpdate(next);
        return next;
      });
    }, 500);
    return () => window.clearInterval(timer);
  }, [mode, isPlaying, duration, onTimeUpdate]);

  const seekTo = useCallback(
    (seconds: number, autoPlay = true) => {
      const clamped = Math.max(0, Math.min(duration, seconds));
      setCurrentTime(clamped);
      onTimeUpdate(clamped);

      if (mode === 'youtube' && ytPlayerRef.current) {
        ytPlayerRef.current.seekTo(clamped, true);
        if (autoPlay) {
          ytPlayerRef.current.playVideo();
          setIsPlaying(true);
        }
      } else if (mode === 'local' && htmlVideoRef.current) {
        htmlVideoRef.current.currentTime = clamped;
        if (autoPlay) {
          htmlVideoRef.current.play().catch(() => {});
          setIsPlaying(true);
        }
      } else if (mode === 'preset_sim' && autoPlay) {
        setIsPlaying(true);
      }
    },
    [duration, mode, onTimeUpdate],
  );

  const play = useCallback(() => {
    if (mode === 'youtube' && ytPlayerRef.current) {
      ytPlayerRef.current.playVideo();
    } else if (mode === 'local' && htmlVideoRef.current) {
      htmlVideoRef.current.play().catch(() => {});
    }
    setIsPlaying(true);
  }, [mode]);

  const pause = useCallback(() => {
    if (mode === 'youtube' && ytPlayerRef.current) {
      ytPlayerRef.current.pauseVideo();
    } else if (mode === 'local' && htmlVideoRef.current) {
      htmlVideoRef.current.pause();
    }
    setIsPlaying(false);
  }, [mode]);

  const toggleMute = useCallback(() => {
    if (mode === 'youtube' && ytPlayerRef.current) {
      if (isMuted) {
        ytPlayerRef.current.unMute();
        setIsMuted(false);
      } else {
        ytPlayerRef.current.mute();
        setIsMuted(true);
      }
    } else if (mode === 'local' && htmlVideoRef.current) {
      htmlVideoRef.current.muted = !isMuted;
      setIsMuted(!isMuted);
    } else {
      setIsMuted((m) => !m);
    }
  }, [isMuted, mode]);

  useImperativeHandle(
    ref,
    () => ({
      seekTo,
      play,
      pause,
      getCurrentTime: () => currentTime,
    }),
    [currentTime, pause, play, seekTo],
  );

  const activeStageMilestone = useMemo(() => {
    if (roadmap.milestones.length === 0) return null;
    return (
      roadmap.milestones.find((m) => currentTime <= m.timestamp_sec + 18) ||
      roadmap.milestones[roadmap.milestones.length - 1]
    );
  }, [currentTime, roadmap.milestones]);

  const handleScrubClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    seekTo(ratio * duration, isPlaying);
  };

  const handleScrubKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      seekTo(currentTime + 5, isPlaying);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      seekTo(currentTime - 5, isPlaying);
    } else if (e.key === 'Home') {
      e.preventDefault();
      seekTo(0, isPlaying);
    } else if (e.key === 'End') {
      e.preventDefault();
      seekTo(duration, false);
    }
  };

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div className="video-deck-body">
      <div className="video-viewport" id="walkthrough-video-viewport">
        {mode === 'youtube' && <div ref={ytContainerRef} style={{ width: '100%', height: '100%' }} />}

        {mode === 'local' && localVideoObjectUrl && (
          <video
            ref={htmlVideoRef}
            src={localVideoObjectUrl}
            muted={isMuted}
            controls
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onLoadedMetadata={(e) => {
              if (e.currentTarget.duration > 0) setDuration(e.currentTarget.duration);
            }}
            onTimeUpdate={(e) => {
              const t = e.currentTarget.currentTime;
              setCurrentTime(t);
              onTimeUpdate(t);
            }}
          />
        )}

        {mode === 'local_reattach' && (
          <div className="screen-feed-empty" style={{ height: '100%', justifyContent: 'center' }}>
            <FolderOpen size={24} color="var(--accent-brass)" />
            <div>
              <strong>Re-attach Local Walkthrough Video</strong>
              <div style={{ fontSize: '0.77rem', color: 'var(--text-muted)', marginTop: 3 }}>
                Your 100% checklist for{' '}
                <em>{roadmap.source_filename || roadmap.game_title}</em> is saved. Select the local video file to resume synced playback without re-analyzing.
              </div>
            </div>
            <input
              ref={reattachInputRef}
              type="file"
              accept="video/*"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  onReattachLocalVideo(URL.createObjectURL(file));
                }
              }}
            />
            <button
              type="button"
              id="btn-reattach-local-video"
              className="btn btn-sm btn-primary"
              onClick={() => reattachInputRef.current?.click()}
            >
              <FolderOpen size={14} />
              Choose Video File
            </button>
          </div>
        )}

        {mode === 'preset_sim' && (
          <div
            className="preset-stage"
            style={{ backgroundImage: 'url(/demo-gameplay.jpg)' }}
          >
            <div className="preset-stage-top">
              <span className="meta-tag amber">
                {isPlaying ? 'BACKGROUND GUIDE PLAYING' : 'INTERACTIVE WALKTHROUGH DECK'}
              </span>
              <span className="meta-tag">
                {roadmap.game_title} · {formatTimecode(currentTime)}
              </span>
            </div>

            {activeStageMilestone && (
              <div className="preset-stage-bottom">
                <span className="preset-now-caption">
                  At {activeStageMilestone.timestamp_label} · {activeStageMilestone.location}
                </span>
                <div className="preset-now-title">{activeStageMilestone.title}</div>
                <div className="preset-now-desc">{activeStageMilestone.action_steps}</div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Keyboard-Accessible Milestone-Pinned Scrubber Timeline */}
      <div className="timeline-bar-wrap">
        <div
          className="timeline-track-outer"
          id="walkthrough-timeline-scrubber"
          role="slider"
          tabIndex={0}
          aria-label="Walkthrough video timeline scrubber"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(currentTime)}
          aria-valuetext={`${formatTimecode(currentTime)} of ${formatTimecode(duration)}`}
          onClick={handleScrubClick}
          onKeyDown={handleScrubKeyDown}
          title="Click or use Left/Right Arrow keys (±5s) to scrub playthrough video"
        >
          <div className="timeline-rail">
            <div className="timeline-progress" style={{ width: `${progressPct}%` }} />
            {roadmap.milestones.map((m) => {
              const leftPct = duration > 0 ? Math.min(98.5, (m.timestamp_sec / duration) * 100) : 0;
              return (
                <button
                  key={m.id}
                  type="button"
                  id={`timeline-pin-${m.id}`}
                  aria-label={`Jump to ${m.timestamp_label}: ${m.title}`}
                  className={`timeline-pin ${m.is_missable ? 'missable' : ''} ${
                    m.status === 'completed' ? 'completed' : ''
                  }`}
                  style={{ left: `${leftPct}%` }}
                  title={`${m.timestamp_label} — ${m.title}${m.is_missable ? ' (MISSABLE)' : ''}`}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    seekTo(m.timestamp_sec, true);
                    onSelectMilestone(m);
                  }}
                />
              );
            })}
          </div>
        </div>

        <div className="video-controls-row">
          <div className="playback-left">
            <button
              type="button"
              id="btn-toggle-walkthrough-play"
              className="btn btn-sm"
              onClick={() => (isPlaying ? pause() : play())}
            >
              {isPlaying ? <Pause size={14} /> : <Play size={14} />}
              {isPlaying ? 'Pause Guide' : 'Play in Background'}
            </button>

            <button
              type="button"
              id="btn-restart-walkthrough"
              className="btn btn-sm"
              aria-label="Rewind walkthrough video to 00:00"
              onClick={() => seekTo(0, false)}
              title="Rewind to 00:00"
            >
              <RotateCcw size={14} />
            </button>

            <button
              type="button"
              id="btn-mute-walkthrough"
              className="btn btn-sm"
              onClick={toggleMute}
              title={isMuted ? 'Unmute background video' : 'Mute background video so AI voice is clear'}
            >
              {isMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
              {isMuted ? 'Guide Muted' : 'Guide Audio On'}
            </button>
          </div>

          <div className="playback-right">
            <span className="timecode-readout">
              {formatTimecode(currentTime)} / {formatTimecode(duration)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
});
