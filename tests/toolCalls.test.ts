import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createToolCallAccumulator,
  executeToolCalls,
  parseTextToolCall,
  type ToolCallbacks,
} from '../src/utils/toolCalls.ts';

const milestones = [{ id: 'm-02', title: 'Scholar Orin' }];

function run(calls: Array<[string, Record<string, unknown>]>) {
  const log: unknown[][] = [];
  const callbacks: ToolCallbacks = {
    onUpdateMilestoneStatus: (...args) => log.push(['status', ...args]),
    onSeekVideo: (...args) => log.push(['seek', ...args]),
    onControlPlayback: (...args) => log.push(['playback', ...args]),
    onPushAlert: (alert) => log.push(['alert', alert]),
  };
  const performed = executeToolCalls(
    calls.map(([name, args], i) => ({ id: String(i), name, arguments: args })),
    milestones,
    callbacks,
  );
  return { log, performed };
}

test('runs all four tools', () => {
  const { log, performed } = run([
    ['mark_objective_status', { milestone_id: 'm-02', status: 'completed', note: 'seen' }],
    ['seek_walkthrough_video', { timestamp_sec: '54', reason: 'stairs' }],
    ['control_walkthrough_playback', { action: 'pause' }],
    ['trigger_hud_alert', { urgency: 'critical_missable', title: 'Stop', message: 'Orin first', milestone_id: 'm-02' }],
  ]);
  assert.deepEqual(log, [
    ['status', 'm-02', 'completed', 'seen'],
    ['seek', 54, true, 'stairs'],
    ['playback', 'pause'],
    ['alert', { milestoneId: 'm-02', urgency: 'critical_missable', title: 'Stop', message: 'Orin first', timestampSec: undefined }],
  ]);
  assert.equal(performed[0], 'Marked Scholar Orin as completed.');
});

test('ignores unknown objectives, statuses, tools and empty arguments', () => {
  const { log, performed } = run([
    ['mark_objective_status', { milestone_id: 'm-99', status: 'completed' }],
    ['mark_objective_status', { milestone_id: 'm-02', status: 'failed' }],
    ['seek_walkthrough_video', {}],
    ['control_walkthrough_playback', {}],
    ['trigger_hud_alert', {}],
    ['format_disk', {}],
  ]);
  assert.deepEqual(log, []);
  assert.deepEqual(performed, []);
});

test('rebuilds interleaved streamed calls', () => {
  const acc = createToolCallAccumulator();
  acc.add([{ index: 0, id: 'a', function: { name: 'one', arguments: '{"x"' } }]);
  acc.add([{ index: 1, id: 'b', function: { name: 'two', arguments: '{"y":2}' } }]);
  acc.add([{ index: 0, function: { arguments: ':1}' } }]);
  assert.deepEqual(acc.finish(), [
    { id: 'a', name: 'one', arguments: { x: 1 } },
    { id: 'b', name: 'two', arguments: { y: 2 } },
  ]);
});

test('copes with missing indexes, reused indexes and object arguments', () => {
  const noIndex = createToolCallAccumulator();
  noIndex.add([{ function: { name: 'one', arguments: { x: 1 } } }]);
  noIndex.add([{ function: { name: 'two', arguments: '{}' } }]);
  assert.deepEqual(noIndex.finish().map((c) => c.name), ['one', 'two']);

  const reused = createToolCallAccumulator();
  reused.add([{ index: 0, id: 'a', function: { name: 'one', arguments: '{}' } }]);
  reused.add([{ index: 0, id: 'b', function: { name: 'two', arguments: '{}' } }]);
  assert.deepEqual(reused.finish().map((c) => c.name), ['one', 'two']);
});

test('drops a call whose arguments were cut off', () => {
  const acc = createToolCallAccumulator();
  acc.add([{ index: 0, id: 'a', function: { name: 'control_walkthrough_playback', arguments: '{"act' } }]);
  assert.deepEqual(acc.finish(), []);
});

test('reads tool calls written as text in both common formats', () => {
  const expected = { id: 't', name: 'seek', arguments: { timestamp_sec: 54, reason: 'stairs' } };
  assert.deepEqual(
    parseTextToolCall('{"name":"seek","arguments":{"timestamp_sec":54,"reason":"stairs"}}', 't'),
    expected,
  );
  assert.deepEqual(
    parseTextToolCall(
      '<function=seek>\n<parameter=timestamp_sec>\n54\n</parameter>\n<parameter=reason>\nstairs\n</parameter>\n</function>',
      't',
    ),
    expected,
  );
  assert.equal(parseTextToolCall('nonsense', 't'), null);
});
