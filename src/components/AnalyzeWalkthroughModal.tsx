import { useEffect, useState } from 'react';
import { FileText, Film, Link2, Loader2, Sparkles, Upload, X } from 'lucide-react';
import { PROVIDER_PRESETS } from '../data/providers';
import type { ProviderConfig, WalkthroughRoadmap } from '../types/roadmap';
import { sampleLocalVideoKeyframes } from '../utils/keyframeSampler';

interface AnalyzeWalkthroughModalProps {
  isOpen: boolean;
  providerConfig: ProviderConfig;
  onClose: () => void;
  onAnalyzed: (roadmap: WalkthroughRoadmap, localObjectUrl: string | null) => void;
}

export function AnalyzeWalkthroughModal({
  isOpen,
  providerConfig,
  onClose,
  onAnalyzed,
}: AnalyzeWalkthroughModalProps) {
  const [sourceTab, setSourceTab] = useState<'youtube' | 'local' | 'notes'>('youtube');
  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [keyframeCount, setKeyframeCount] = useState(6);
  const [notesText, setNotesText] = useState('');
  const [gameTitle, setGameTitle] = useState('');
  const [focusNotes, setFocusNotes] = useState(
    'Extract every quest, side quest, collectible, secret entrance, achievement, and missable point-of-no-return trigger for 100% completion.',
  );
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [progressLabel, setProgressLabel] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || isAnalyzing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isAnalyzing, isOpen, onClose]);

  if (!isOpen) return null;

  const activePreset = PROVIDER_PRESETS[providerConfig.providerId];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setProgressLabel('');

    if (sourceTab === 'youtube' && !youtubeUrl.trim()) {
      setError('Paste a public YouTube playthrough URL to index.');
      return;
    }
    if (sourceTab === 'local' && !videoFile) {
      setError('Select a local walkthrough video file (.mp4, .webm, .mov).');
      return;
    }
    if (sourceTab === 'notes' && !notesText.trim()) {
      setError('Paste walkthrough timestamps, chapter list, or guide notes.');
      return;
    }

    setIsAnalyzing(true);
    try {
      let localObjectUrl: string | null = null;
      let sampledFrames: Array<{ timestampSec: number; imageBase64: string }> = [];

      if (sourceTab === 'local' && videoFile) {
        setProgressLabel('Sampling sparse 640px keyframes (low CPU)...');
        const sampled = await sampleLocalVideoKeyframes(videoFile, keyframeCount, (pct) => {
          setProgressLabel(`Sampling keyframes (${pct}%)...`);
        });
        sampledFrames = sampled.frames;
        localObjectUrl = sampled.objectUrl;
      }

      setProgressLabel(`Building 100% roadmap with ${activePreset.shortName}...`);

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'x-provider-id': providerConfig.providerId,
        'x-provider-base-url': providerConfig.baseUrl,
        'x-provider-model': providerConfig.model,
      };
      if (providerConfig.apiKey.trim()) {
        headers['x-provider-api-key'] = providerConfig.apiKey.trim();
      }

      const resp = await fetch('/api/analyze-walkthrough', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          providerId: providerConfig.providerId,
          baseUrl: providerConfig.baseUrl,
          model: providerConfig.model,
          youtubeUrl: sourceTab === 'youtube' ? youtubeUrl.trim() : '',
          notesText: sourceTab === 'notes' ? notesText.trim() : '',
          sourceFilename: sourceTab === 'local' ? videoFile?.name : undefined,
          sampledFrames,
          gameTitle: gameTitle.trim(),
          focusNotes: focusNotes.trim(),
        }),
      });

      const payload = (await resp.json()) as {
        roadmap?: WalkthroughRoadmap;
        error?: string;
      };

      if (!resp.ok || !payload.roadmap) {
        throw new Error(payload.error || 'Walkthrough analysis failed.');
      }

      onAnalyzed(payload.roadmap, localObjectUrl);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to analyze walkthrough.');
    } finally {
      setIsAnalyzing(false);
      setProgressLabel('');
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="analyze-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isAnalyzing) onClose();
      }}
    >
      <div className="modal-card">
        <div className="panel-header">
          <div className="panel-title-group">
            <Film size={17} color="var(--accent-brass)" />
            <h2 id="analyze-modal-title">Index Playthrough for 100% Completion</h2>
          </div>
          <button
            type="button"
            id="btn-close-analyze-modal"
            aria-label="Close analyze modal"
            className="btn btn-sm"
            onClick={onClose}
            disabled={isAnalyzing}
          >
            <X size={14} />
          </button>
        </div>

        <form className="modal-body" onSubmit={handleSubmit}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span className="meta-tag amber">
              ENGINE: {activePreset.shortName.toUpperCase()} · {providerConfig.model}
            </span>
            <span className="field-hint">Zero-transcoding low-CPU indexing</span>
          </div>

          <div
            className="mic-mode-segmented"
            role="tablist"
            aria-label="Walkthrough source"
            style={{ gridTemplateColumns: '1fr 1fr 1fr' }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === 'youtube'}
              id="tab-source-youtube"
              className={`segment-btn ${sourceTab === 'youtube' ? 'active' : ''}`}
              onClick={() => setSourceTab('youtube')}
            >
              <Link2 size={13} style={{ verticalAlign: 'text-bottom', marginRight: 4 }} />
              YouTube URL
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === 'local'}
              id="tab-source-local"
              className={`segment-btn ${sourceTab === 'local' ? 'active' : ''}`}
              onClick={() => setSourceTab('local')}
            >
              <Upload size={13} style={{ verticalAlign: 'text-bottom', marginRight: 4 }} />
              Local Video
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === 'notes'}
              id="tab-source-notes"
              className={`segment-btn ${sourceTab === 'notes' ? 'active' : ''}`}
              onClick={() => setSourceTab('notes')}
            >
              <FileText size={13} style={{ verticalAlign: 'text-bottom', marginRight: 4 }} />
              Timestamps / Guide
            </button>
          </div>

          {sourceTab === 'youtube' && (
            <div className="field-group">
              <label htmlFor="input-youtube-url">YouTube Playthrough URL</label>
              <input
                id="input-youtube-url"
                type="url"
                className="text-input"
                placeholder="https://www.youtube.com/watch?v=..."
                value={youtubeUrl}
                onChange={(e) => setYoutubeUrl(e.target.value)}
                disabled={isAnalyzing}
                autoFocus
              />
              <span className="field-hint">
                Fetches video title &amp; chapter timestamps directly via HTTP (0% video decoding CPU) and embeds the synced YouTube player in the background.
              </span>
            </div>
          )}

          {sourceTab === 'local' && (
            <div className="field-group">
              <label htmlFor="input-video-file">Local Walkthrough Video (.mp4, .webm, .mov)</label>
              <input
                id="input-video-file"
                type="file"
                accept="video/*"
                className="text-input"
                onChange={(e) => setVideoFile(e.target.files?.[0] || null)}
                disabled={isAnalyzing}
              />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <span className="field-hint">
                  Extracts {keyframeCount} sparse 640px keyframes via hardware seek for {activePreset.shortName} Vision.
                </span>
                <select
                  aria-label="Keyframe sample count"
                  className="select-control"
                  style={{ padding: '4px 8px', fontSize: '0.76rem' }}
                  value={keyframeCount}
                  onChange={(e) => setKeyframeCount(Number(e.target.value))}
                  disabled={isAnalyzing}
                >
                  <option value={4}>4 frames (Fastest)</option>
                  <option value={6}>6 frames (Eco Default)</option>
                  <option value={10}>10 frames (Detailed)</option>
                </select>
              </div>
            </div>
          )}

          {sourceTab === 'notes' && (
            <div className="field-group">
              <label htmlFor="input-walkthrough-notes">Paste Chapters, Timestamps, or 100% Guide Notes</label>
              <textarea
                id="input-walkthrough-notes"
                className="text-input"
                rows={4}
                placeholder="00:45 - Golden Seed by Archway&#10;02:10 - MISSABLE: Talk to Scholar Orin before bridge..."
                value={notesText}
                onChange={(e) => setNotesText(e.target.value)}
                disabled={isAnalyzing}
              />
            </div>
          )}

          <div className="field-group">
            <label htmlFor="input-game-title">Game &amp; Zone Hint (Recommended)</label>
            <input
              id="input-game-title"
              type="text"
              className="text-input"
              placeholder="e.g. Elden Ring — Stormveil Castle, Hollow Knight — Greenpath"
              value={gameTitle}
              onChange={(e) => setGameTitle(e.target.value)}
              disabled={isAnalyzing}
            />
          </div>

          <div className="field-group">
            <label htmlFor="input-focus-notes">100% Completion Focus</label>
            <textarea
              id="input-focus-notes"
              className="text-input"
              rows={2}
              value={focusNotes}
              onChange={(e) => setFocusNotes(e.target.value)}
              disabled={isAnalyzing}
            />
          </div>

          {error && (
            <div className="error-banner" role="alert">
              <span>{error}</span>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 9, marginTop: 4 }}>
            <button
              type="button"
              className="btn"
              onClick={onClose}
              disabled={isAnalyzing}
            >
              Cancel
            </button>
            <button
              type="submit"
              id="btn-submit-analyze"
              className="btn btn-primary"
              disabled={isAnalyzing}
            >
              {isAnalyzing ? <Loader2 size={15} /> : <Sparkles size={15} />}
              {isAnalyzing ? progressLabel || 'Indexing...' : 'Extract 100% Roadmap'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
