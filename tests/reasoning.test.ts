import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createReasoningFilter, stripReasoning } from '../src/utils/reasoningFilter.ts';
import { createSentenceChunker, toSpeakable } from '../src/utils/sentences.ts';
import { createSseParser } from '../src/utils/sse.ts';

/** Streams `input` one character at a time, the harshest chunking a provider could use. */
function streamChars(input: string, options?: { startInThink?: boolean }) {
  const filter = createReasoningFilter(options);
  let text = '';
  for (const ch of input) {
    const out = filter.push(ch);
    if (out.reset) text = '';
    text += out.text;
  }
  return { text: text + filter.flush(), filter };
}

test('strips reasoning whole or split across chunks', () => {
  const reply = '<think>Bridge? No...</think>Go left. <THINK>hm</THINK>Then down.';
  assert.equal(stripReasoning(reply), 'Go left. Then down.');
  assert.equal(streamChars(reply).text, 'Go left. Then down.');
});

test('never releases unfinished reasoning', () => {
  assert.equal(stripReasoning('Hi. <think>the token budget ran out'), 'Hi.');
  assert.equal(streamChars('<think>ran out </thi').text, '');
});

test('discards reasoning when only the closing tag arrives', () => {
  const { text, filter } = streamChars('the player is near...</think>Turn back.');
  assert.equal(text, 'Turn back.');
  assert.equal(filter.sawOrphanClose, true);
});

test('a wrong guess that reasoning comes first loses nothing', () => {
  assert.equal(streamChars('Plain answer.', { startInThink: true }).text, 'Plain answer.');
  assert.equal(streamChars('hmm</think>Answer.', { startInThink: true }).text, 'Answer.');
});

test('leaves ordinary angle brackets alone', () => {
  assert.equal(streamChars('HP < 50 and x <b> y <th').text, 'HP < 50 and x <b> y <th');
});

test('collects tool calls written as text instead of speaking them', () => {
  const { text, filter } = streamChars('Done.<tool_call>{"name":"x"}</tool_call> Next.');
  assert.equal(text, 'Done. Next.');
  assert.deepEqual(filter.toolBlocks, ['{"name":"x"}']);
});

test('releases each sentence as soon as it is complete', () => {
  const chunker = createSentenceChunker();
  assert.deepEqual(chunker.push('Turn ba'), []);
  assert.deepEqual(chunker.push('ck now! Orin is'), ['Turn back now!']);
  assert.deepEqual(chunker.push(' 3.5 meters away. '), ['Orin is 3.5 meters away.']);
  assert.deepEqual(chunker.push('Ask Dr. Vale'), []);
  assert.deepEqual(chunker.flush(), ['Ask Dr. Vale']);
});

test('does not split numbered lists after the number', () => {
  const chunker = createSentenceChunker();
  assert.deepEqual(chunker.push('1. Take the seed.\n2. Leave.\n'), ['1. Take the seed.', '2. Leave.']);
});

test('removes markup and control tokens from speech', () => {
  assert.equal(toSpeakable('**Grab** the `seed` at [the arch](http://x). NO_ALERT'), 'Grab the seed at the arch.');
  assert.equal(toSpeakable('- item_key is _here_'), 'item_key is here');
});

test('parses server-sent events across any chunk boundary', () => {
  const stream = ': keep-alive\r\n\r\nevent: delta\r\ndata: {"a":1}\r\n\r\ndata: x\ndata: y\n\ndata: [DONE]';
  for (const size of [1, 3, 7, stream.length]) {
    const parser = createSseParser();
    const events = [];
    for (let i = 0; i < stream.length; i += size) events.push(...parser.push(stream.slice(i, i + size)));
    events.push(...parser.flush());
    assert.deepEqual(events, [
      { event: 'delta', data: '{"a":1}' },
      { event: 'message', data: 'x\ny' },
      { event: 'message', data: '[DONE]' },
    ]);
  }
});
