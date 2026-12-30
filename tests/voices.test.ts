import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeVoice, pickVoice, rankVoices } from '../src/utils/voices.ts';

const voice = (name: string, localService = false, lang = 'en-US') => ({ name, lang, localService });
const DAVID = voice('Microsoft David - English (United States)', true);
const ZIRA = voice('Microsoft Zira - English (United States)', true);
const GOOGLE = voice('Google US English');
const GUY = voice('Microsoft Guy Online (Natural) - English (United States)');
const AVA = voice('Microsoft Ava Online (Natural) - English (United States)');
const MULTI = voice('Microsoft Ava Multilingual Online (Natural) - English (United States)');
const KATJA = voice('Microsoft Katja Online (Natural) - German (Germany)', false, 'de-DE');

test('prefers soft natural voices over the robotic default', () => {
  assert.equal(pickVoice([DAVID, ZIRA, GOOGLE, KATJA, GUY, AVA], ''), AVA);
  assert.equal(pickVoice([DAVID, ZIRA, GOOGLE], ''), GOOGLE);
  assert.equal(pickVoice([MULTI, ZIRA, AVA], ''), AVA, 'the Multilingual variants fail to speak');
  assert.equal(pickVoice([], ''), null);
  assert.equal(rankVoices([KATJA, DAVID]).length, 1);
});

test('honours the chosen voice, and falls back when it is missing or offline', () => {
  assert.equal(pickVoice([DAVID, AVA, GUY], GUY.name), GUY);
  assert.equal(pickVoice([DAVID, GOOGLE], GUY.name), GOOGLE);
  assert.equal(pickVoice([DAVID, ZIRA, AVA], AVA.name, true), ZIRA);
});

test('shortens voice names for the menu', () => {
  assert.equal(describeVoice(AVA), 'Ava (United States), natural');
  assert.equal(describeVoice(DAVID), 'David (United States)');
  assert.equal(describeVoice(GOOGLE), 'Google US English');
});
