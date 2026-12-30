import { formatTimecode } from '../../src/utils/timecode.ts';

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

export interface CaptionTrack {
  baseUrl: string;
  languageCode: string;
  kind?: string;
}

export interface CaptionCue {
  startSec: number;
  text: string;
}

export type TimingSource = 'chapters' | 'captions' | 'none';

export interface YouTubeContext {
  title: string;
  author: string;
  description: string;
  durationSec: number;
  transcript: string;
  timingSource: TimingSource;
}

/** Three timestamped lines is also YouTube's own minimum for a chapter list. */
export function hasChapters(description: string): boolean {
  const stamped = description
    .split('\n')
    .filter((line) => /(?:^|[\s([-])(?:\d{1,2}:)?\d{1,3}:[0-5]\d(?=$|[\s)\].,:|–—-])/.test(line));
  return stamped.length >= 3;
}

/** Human-written English first, then automatic English, then whatever exists. */
export function pickCaptionTrack(tracks: CaptionTrack[]): CaptionTrack | null {
  const isEnglish = (t: CaptionTrack) => t.languageCode.toLowerCase().startsWith('en');
  const isManual = (t: CaptionTrack) => t.kind !== 'asr';
  return (
    tracks.find((t) => isEnglish(t) && isManual(t)) ||
    tracks.find(isEnglish) ||
    tracks.find(isManual) ||
    tracks[0] ||
    null
  );
}

export function parseJson3Captions(raw: string): CaptionCue[] {
  const data = JSON.parse(raw) as {
    events?: Array<{ tStartMs?: number; segs?: Array<{ utf8?: string }> }>;
  };
  return (data.events || [])
    .map((e) => ({
      startSec: Math.floor((e.tStartMs || 0) / 1000),
      text: (e.segs || [])
        .map((s) => s.utf8 || '')
        .join('')
        .replace(/\s+/g, ' ')
        .trim(),
    }))
    .filter((cue) => cue.text);
}

const COMPLETION_WORDS =
  /quest|collect|chest|secret|hidden|miss(?:ed|able|ing)?\b|boss|\bkey\b|achievement|trophy|point of no return|before (?:you|we)|come back|lock(?:ed|s)? (?:out|you)|upgrade|item|relic|treasure|legendary|optional|unlock|pick up|grab|side (?:mission|path)|note|journal|puzzle/gi;

/**
 * Groups cues into timestamped lines and fits them into `maxChars`. A long video keeps the lines
 * that mention quests, items or warnings, plus evenly spaced ones so no stretch goes missing.
 */
export function buildTranscript(cues: CaptionCue[], maxChars: number, bucketSec = 12): string {
  const buckets: CaptionCue[] = [];
  for (const cue of cues) {
    const last = buckets[buckets.length - 1];
    if (last && cue.startSec - last.startSec < bucketSec) last.text += ` ${cue.text}`;
    else buckets.push({ ...cue });
  }

  const lines = buckets.map((b) => `[${formatTimecode(b.startSec)}] ${b.text}`);
  const totalChars = lines.reduce((sum, line) => sum + line.length + 1, 0);
  if (totalChars <= maxChars) return lines.join('\n');

  const stride = Math.ceil((totalChars / maxChars) * 3);
  const ranked = lines
    .map((line, index) => ({
      index,
      size: line.length + 1,
      score: (line.match(COMPLETION_WORDS)?.length ?? 0) + (index % stride === 0 ? 100 : 0),
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index);

  const kept: number[] = [];
  let used = 0;
  for (const entry of ranked) {
    if (used + entry.size > maxChars) continue;
    used += entry.size;
    kept.push(entry.index);
  }
  return kept
    .sort((a, b) => a - b)
    .map((index) => lines[index])
    .join('\n');
}

const REQUEST_TIMEOUT_MS = 6000;

/** YouTube sometimes leaves a connection hanging; a second try nearly always answers at once. */
async function fetchWithRetry(url: string | URL, init: RequestInit = {}): Promise<Response> {
  const attempt = () => fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  return attempt().catch(attempt);
}

async function fetchCaptionCues(videoId: string): Promise<CaptionCue[]> {
  // Caption links in the watch page now return an empty body; the ones the mobile player
  // endpoint hands out still work.
  const playerResp = await fetchWithRetry('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      context: { client: { clientName: 'ANDROID', clientVersion: '20.10.38', hl: 'en' } },
      videoId,
    }),
  });
  if (!playerResp.ok) return [];
  const player = (await playerResp.json()) as {
    captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: CaptionTrack[] } };
  };
  const track = pickCaptionTrack(
    player.captions?.playerCaptionsTracklistRenderer?.captionTracks || [],
  );
  if (!track) return [];

  const url = new URL(track.baseUrl);
  if (url.hostname !== 'www.youtube.com') return [];
  url.searchParams.set('fmt', 'json3');
  const captionResp = await fetchWithRetry(url);
  if (!captionResp.ok) return [];
  return parseJson3Captions(await captionResp.text());
}

async function fetchOembed(videoId: string): Promise<{ title: string; author: string }> {
  const resp = await fetchWithRetry(
    `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`,
  );
  if (!resp.ok) return { title: '', author: '' };
  const data = (await resp.json()) as { title?: string; author_name?: string };
  return { title: data.title || '', author: data.author_name || '' };
}

async function fetchWatchPage(videoId: string) {
  const resp = await fetchWithRetry(`https://www.youtube.com/watch?v=${videoId}`, {
    headers: { 'User-Agent': BROWSER_USER_AGENT, 'Accept-Language': 'en-US,en;q=0.9' },
  });
  const html = resp.ok ? await resp.text() : '';
  const description = html.match(/"shortDescription":"((?:\\.|[^"\\])*)"/)?.[1];
  return {
    pageTitle: (html.match(/<title>(.*?)<\/title>/i)?.[1] || '')
      .replace(/\s*-\s*YouTube$/i, '')
      .trim(),
    description: description ? (JSON.parse(`"${description}"`) as string) : '',
    durationSec: Number(html.match(/"lengthSeconds":"(\d+)"/)?.[1] || 0),
  };
}

/** Text-only context for a video: no media is downloaded, and each source may fail on its own. */
export async function fetchYouTubeLightweightContext(
  videoId: string,
  maxTranscriptChars: number,
): Promise<YouTubeContext> {
  const [oembed, page] = await Promise.all([
    fetchOembed(videoId).catch(() => ({ title: '', author: '' })),
    fetchWatchPage(videoId).catch(() => ({ pageTitle: '', description: '', durationSec: 0 })),
  ]);

  const chaptersFound = hasChapters(page.description);
  const cues = chaptersFound ? [] : await fetchCaptionCues(videoId).catch(() => []);

  return {
    title: oembed.title || page.pageTitle,
    author: oembed.author,
    description: page.description.slice(0, 12_000),
    durationSec: page.durationSec,
    transcript: buildTranscript(cues, maxTranscriptChars),
    timingSource: chaptersFound ? 'chapters' : cues.length > 0 ? 'captions' : 'none',
  };
}
