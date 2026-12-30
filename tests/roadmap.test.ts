import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractJsonObject, normalizeMilestones } from '../server/lib/jsonRoadmap.ts';
import {
  buildTranscript,
  hasChapters,
  parseJson3Captions,
  pickCaptionTrack,
} from '../server/lib/youtube.ts';
import { selectMiniHud } from '../src/utils/miniHud.ts';
import { extractYouTubeId } from '../src/utils/youtubeId.ts';

test('extracts JSON from bare, fenced, prefixed and reasoned replies', () => {
  const json = '{"game_title":"Ash","milestones":[]}';
  for (const reply of [
    json,
    `\`\`\`json\n${json}\n\`\`\``,
    `Here is your roadmap:\n${json}\nGood luck!`,
    `<think>Maybe {"game_title":"Wrong"}?</think>${json}`,
    `reasoning without an opening tag {"a":1}</think>\n${json}`,
  ]) {
    assert.equal(extractJsonObject(reply).game_title, 'Ash', reply);
  }
});

test('keeps finished milestones when the reply is cut off', () => {
  const cut =
    '{"game_title":"Ash","milestones":[{"id":"m-01","title":"Seed {gold}"},{"id":"m-02","title":"Bell"},{"id":"m-03","tit';
  const { milestones } = extractJsonObject(cut);
  assert.deepEqual(
    (milestones as Array<{ id: string }>).map((m) => m.id),
    ['m-01', 'm-02'],
  );
  assert.equal(extractJsonObject(`\`\`\`json\n${cut}`).game_title, 'Ash');
});

test('rejects replies without JSON', () => {
  assert.throws(() => extractJsonObject('Sorry, I cannot help.'), /readable roadmap/);
});

test('normalizes timestamps, categories, duplicate ids and order', () => {
  const result = normalizeMilestones(
    [
      { id: 'm-01', timestamp_sec: 5000, title: 'Past the end' },
      { id: 'm-01', timestamp_label: '1:02', category: 'missable', title: 'Label only' },
      { id: 'm-03', timestamp_sec: '0:30', category: 'nonsense', title: 'Text seconds' },
      null,
    ],
    600,
  );
  assert.deepEqual(
    result.map((m) => [m.title, m.timestamp_sec, m.timestamp_label]),
    [
      ['Text seconds', 30, '00:30'],
      ['Label only', 62, '01:02'],
      ['Past the end', 600, '10:00'],
    ],
  );
  assert.equal(new Set(result.map((m) => m.id)).size, 3);
  assert.equal(result[0].category, 'main_quest');
  assert.equal(result[1].is_missable, true);
});

test('trusts a copied time label over seconds the model worked out itself', () => {
  const times = (raw: unknown[]) => normalizeMilestones(raw, 884).map((m) => m.timestamp_sec);
  assert.deepEqual(times([{ timestamp_sec: 732, timestamp_label: '[07:32]' }]), [452]);
  assert.deepEqual(times([{ timestamp_sec: 90, timestamp_label: 'near the start' }]), [90]);
  assert.deepEqual(times([{ timestamp_label: '07:16 - 07:29' }]), [436]);
});

test('detects chapter lists but not stray times', () => {
  assert.equal(hasChapters('0:00 Intro\n4:10 - Boss\n1:02:33 Ending'), true);
  assert.equal(hasChapters('I stream at 18:00.\nSubscribe!'), false);
});

test('prefers written English captions over automatic ones', () => {
  const track = (languageCode: string, kind?: string) => ({ baseUrl: '', languageCode, kind });
  assert.equal(pickCaptionTrack([track('de'), track('en', 'asr'), track('en-GB')])?.languageCode, 'en-GB');
  assert.equal(pickCaptionTrack([track('de'), track('en', 'asr')])?.kind, 'asr');
  assert.equal(pickCaptionTrack([]), null);
});

test('condenses long captions without losing key lines or whole stretches', () => {
  const cues = parseJson3Captions(
    JSON.stringify({
      events: Array.from({ length: 600 }, (_, i) => ({
        tStartMs: i * 12_000,
        segs: [{ utf8: i === 433 ? 'grab the hidden relic\n' : 'just walking along here' }],
      })),
    }),
  );
  const full = buildTranscript(cues, 1_000_000);
  assert.equal(full.split('\n').length, 600);

  const short = buildTranscript(cues, 6000);
  assert.ok(short.length <= 6000);
  assert.match(short, /\[1:26:36\] grab the hidden relic/);
  const minutes = short.split('\n').map((l) => l.match(/^\[(.*?)\]/)![1]);
  assert.ok(minutes.some((m) => m.startsWith('1:5')), 'covers the end of the video');
});

test('reads video ids from YouTube links only', () => {
  const id = 'dQw4w9WgXcQ';
  for (const url of [
    `https://www.youtube.com/watch?v=${id}&t=4`,
    `https://youtu.be/${id}?si=x`,
    `https://m.youtube.com/shorts/${id}`,
    `https://www.youtube.com/live/${id}`,
    `https://www.youtube.com/embed/${id}`,
  ]) {
    assert.equal(extractYouTubeId(url), id, url);
  }
  assert.equal(extractYouTubeId(`https://evil.example/watch?v=${id}`), null);
  assert.equal(extractYouTubeId('not a url'), null);
});

test('Mini-HUD shows one open missable and the next two objectives', () => {
  const milestones = normalizeMilestones([
    { id: 'a', timestamp_sec: 1, title: 'A' },
    { id: 'b', timestamp_sec: 2, title: 'B', is_missable: true },
    { id: 'c', timestamp_sec: 3, title: 'C' },
    { id: 'd', timestamp_sec: 4, title: 'D' },
  ]);
  milestones[0].status = 'completed';
  milestones[3].status = 'in_progress';
  const alert = (milestoneId: string, title: string) => ({
    id: title,
    milestoneId,
    urgency: 'critical_missable' as const,
    title,
    message: '',
    createdAt: 0,
  });

  const view = selectMiniHud(milestones, [alert('a', 'Stale')]);
  assert.equal(view.warning?.title, 'B');
  assert.deepEqual(view.nextObjectives.map((m) => m.id), ['d', 'c']);
  assert.equal(view.pct, 25);
  assert.equal(selectMiniHud(milestones, [alert('b', 'Live')]).warning?.title, 'Live');
});
