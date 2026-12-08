import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ANNOUNCER_STORAGE_KEY,
  DEFAULT_ANNOUNCER_SETTINGS,
  announcementText,
  clampRate,
  collectNewWinAnnouncements,
  createAnnouncer,
  isSpeechSupported,
  loadAnnouncerSettings,
  normalizeAnnouncerSettings,
  pickDefaultVoice,
  saveAnnouncerSettings,
  winAnnouncementText,
} from '../js/announcer.js';

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    read: (key) => values.get(key),
  };
}

function fakeSpeech() {
  const calls = { cancel: 0, spoken: [] };
  const voices = [
    { name: 'Deutsch', lang: 'de-DE', voiceURI: 'de-DE' },
    { name: 'Google US English', lang: 'en-US', voiceURI: 'en-US' },
    { name: 'Kokoro', lang: 'ja-JP', voiceURI: 'ja-JP' },
  ];
  const synth = {
    getVoices: () => voices,
    addEventListener: () => {},
    cancel: () => {
      calls.cancel += 1;
    },
    speak: (utterance) => {
      calls.spoken.push(utterance);
    },
  };

  class FakeUtterance {
    constructor(text) {
      this.text = text;
      this.voice = null;
      this.lang = '';
      this.rate = 1;
      this.volume = 1;
    }
  }

  return { synth, calls, FakeUtterance, voices };
}

test('announcement text keeps the letter, comma, number template', () => {
  assert.equal(announcementText('B', 8), 'B, 8');
  assert.equal(announcementText('G', 52), 'G, 52');
});

test('I and O are spelled as clear sounds for speech voices', () => {
  assert.equal(announcementText('I', 22), 'eye, 22');
  assert.equal(announcementText('O', 52), 'oh, 52');
});

test('announcer settings are normalized and clamped', () => {
  assert.deepEqual(normalizeAnnouncerSettings(null), DEFAULT_ANNOUNCER_SETTINGS);
  assert.deepEqual(normalizeAnnouncerSettings({ enabled: false, rate: 99 }), {
    enabled: false,
    voiceURI: '',
    rate: 1.4,
  });
  assert.equal(clampRate('0.1'), 0.6);
  assert.equal(clampRate('not-a-number'), 0.9);
  assert.equal(clampRate(1.234), 1.23);
});

test('settings round-trip through storage and survive bad JSON', () => {
  const storage = memoryStorage();
  saveAnnouncerSettings({ enabled: false, voiceURI: 'en-GB', rate: 1.1 }, storage);
  assert.deepEqual(loadAnnouncerSettings(storage), {
    enabled: false,
    voiceURI: 'en-GB',
    rate: 1.1,
  });

  storage.setItem(ANNOUNCER_STORAGE_KEY, '{not json');
  assert.deepEqual(loadAnnouncerSettings(storage), DEFAULT_ANNOUNCER_SETTINGS);
});

test('an English voice is preferred by default', () => {
  const { voices } = fakeSpeech();
  assert.equal(pickDefaultVoice(voices).voiceURI, 'en-US');
  assert.equal(pickDefaultVoice([]), null);
});

test('speech support detection follows the browser APIs', () => {
  assert.equal(isSpeechSupported({}), false);
  const { synth, FakeUtterance } = fakeSpeech();
  assert.equal(
    isSpeechSupported({ speechSynthesis: synth, SpeechSynthesisUtterance: FakeUtterance }),
    true,
  );
});

test('createAnnouncer speaks calls, replaces previous speech, and persists settings', () => {
  const storage = memoryStorage();
  const { synth, calls, FakeUtterance } = fakeSpeech();
  const announcer = createAnnouncer({
    synthesis: synth,
    Utterance: FakeUtterance,
    storage,
  });

  assert.equal(announcer.supported, true);
  assert.equal(announcer.getSettings().voiceURI, 'en-US');
  assert.equal(announcer.getSettings().rate, 0.9);
  assert.equal(announcer.getState().voices.length, 3);

  assert.equal(announcer.unlock(), true);
  assert.equal(calls.spoken.at(-1).volume, 0);

  assert.equal(announcer.announceBall('B', 8), true);
  assert.equal(calls.cancel >= 1, true); // cancel before speak (unlock may also cancel)
  assert.equal(calls.spoken.at(-1).text, 'B, 8');
  assert.equal(calls.spoken.at(-1).rate, 0.9);
  assert.equal(calls.spoken.at(-1).voice.voiceURI, 'en-US');

  assert.equal(announcer.announceBall('I', 22), true);
  assert.equal(calls.spoken.at(-1).text, 'eye, 22');

  const utterance = calls.spoken.at(-1);
  utterance.onstart();
  assert.equal(announcer.getState().speaking, true);
  utterance.onend();
  assert.equal(announcer.getState().speaking, false);

  assert.equal(announcer.setEnabled(false), false);
  assert.equal(announcer.announceBall('G', 52), false);
  assert.equal(calls.spoken.at(-1).text, 'eye, 22');

  assert.equal(announcer.testVoice(), true);
  assert.equal(calls.spoken.at(-1).text, 'B, 8');

  assert.equal(announcer.setRate('2'), 1.4);
  const stored = JSON.parse(storage.read(ANNOUNCER_STORAGE_KEY));
  assert.equal(stored.enabled, false);
  assert.equal(stored.rate, 1.4);
  assert.equal(stored.voiceURI, 'en-US');

  announcer.destroy();
});

test('win announcement uses sanitized name and is spoken once per game+round', () => {
  assert.equal(winAnnouncementText('  Maria  '), 'Bingo! Maria');
  assert.equal(winAnnouncementText('@@@'), 'Bingo! Player');
  assert.equal(winAnnouncementText('A very very long player name indeed').length <= 'Bingo! '.length + 18, true);

  const tracker = { primed: false, seen: new Set() };
  const room1 = { gameNumber: 1, roundWinners: { 1: { name: 'Maria' } } };
  const first = collectNewWinAnnouncements(room1, tracker);
  assert.deepEqual(first.map((d) => d.reason), ['initial-snapshot']); // no replay on initial snapshot

  const room2 = { gameNumber: 1, roundWinners: { 1: { name: 'Maria' }, 2: { name: 'Jose' } } };
  const second = collectNewWinAnnouncements(room2, tracker);
  assert.deepEqual(second.filter(d => d.announce).map(d => d.round), [2]);
  // replay/re-render
  const third = collectNewWinAnnouncements(room2, tracker);
  assert.deepEqual(third, []);
});

test('win announcement cancels in-flight ball and is not cut off by following ball', () => {
  const { synth, calls, FakeUtterance } = fakeSpeech();
  const storage = memoryStorage();
  const announcer = createAnnouncer({ synthesis: synth, Utterance: FakeUtterance, storage });
  announcer.announceBall('B', 8);
  const ball = calls.spoken.at(-1);
  ball.onstart();
  assert.equal(announcer.getState().speaking, true);
  // win interrupts ball
  announcer.announceWin('Maria', { gameNumber: 1, round: 1 });
  assert.equal(calls.spoken.at(-1).text, 'Bingo! Maria');
  // following ball should not cut off active win
  const win = calls.spoken.at(-1);
  win.onstart();
  const spokenBefore = calls.spoken.length;
  assert.equal(announcer.announceBall('I', 22), false);
  assert.equal(calls.spoken.length, spokenBefore);
  win.onend();
});

test('a win in every mode/round speaks exactly once and never replays on reload', () => {
  const scenarios = [
    { name: 'classic round 1', gameNumber: 1, winners: { 1: { name: 'Alice' } }, expect: [1] },
    { name: 'classic round 2', gameNumber: 1, winners: { 1: { name: 'Alice' }, 2: { name: 'Bob' } }, expect: [2] },
    { name: 'classic round 3', gameNumber: 1, winners: { 1: { name: 'Alice' }, 2: { name: 'Bob' }, 3: { name: 'Cara' } }, expect: [3] },
    { name: 'normal', gameNumber: 7, winners: { 1: { name: 'Nora' } }, expect: [1] },
    { name: 'blackout', gameNumber: 8, winners: { 1: { name: 'Blake' } }, expect: [1] },
    { name: 'pattern', gameNumber: 9, winners: { 1: { name: 'Pat' } }, expect: [1] },
  ];

  for (const scenario of scenarios) {
    const { synth, calls, FakeUtterance } = fakeSpeech();
    const announcer = createAnnouncer({ synthesis: synth, Utterance: FakeUtterance, storage: memoryStorage() });
    const tracker = { primed: false, seen: new Set() };

    // Prime from initial snapshot (reload/reconnect/first subscription) => no speech.
    const primeDecisions = collectNewWinAnnouncements({ gameNumber: scenario.gameNumber, roundWinners: {} }, tracker);
    assert.deepEqual(primeDecisions, []);
    const before = calls.spoken.length;

    // Winner arrives.
    const decisions = collectNewWinAnnouncements({ gameNumber: scenario.gameNumber, roundWinners: scenario.winners }, tracker)
      .filter((d) => d.announce);
    assert.deepEqual(decisions.map((d) => d.round), scenario.expect, scenario.name);
    for (const d of decisions) announcer.announceWin(d.name, { gameNumber: d.gameNumber, round: d.round });
    const winCalls = calls.spoken.slice(before).filter((u) => String(u.text).startsWith('Bingo!'));
    assert.equal(winCalls.length, scenario.expect.length, scenario.name);

    // Re-render / same snapshot again => no replay.
    const replay = collectNewWinAnnouncements({ gameNumber: scenario.gameNumber, roundWinners: scenario.winners }, tracker)
      .filter((d) => d.announce);
    assert.deepEqual(replay, [], `${scenario.name} replay`);
  }

  // Reload case: new tracker primes from snapshot containing existing winner => no replay.
  const reloadTracker = { primed: false, seen: new Set() };
  const primed = collectNewWinAnnouncements({ gameNumber: 3, roundWinners: { 1: { name: 'Winner' } } }, reloadTracker);
  assert.equal(primed.length, 1);
  assert.equal(primed[0].announce, false);
  assert.equal(primed[0].reason, 'initial-snapshot');
  const afterReload = collectNewWinAnnouncements({ gameNumber: 3, roundWinners: { 1: { name: 'Winner' } } }, reloadTracker);
  assert.deepEqual(afterReload, []);
});

test('announcer off/muted speaks no win', () => {
  const { synth, calls, FakeUtterance } = fakeSpeech();
  const storage = memoryStorage();
  const announcer = createAnnouncer({ synthesis: synth, Utterance: FakeUtterance, storage });
  announcer.setEnabled(false);
  const before = calls.spoken.length;
  assert.equal(announcer.announceWin('Maria', { gameNumber: 1, round: 1 }), false);
  assert.equal(calls.spoken.length, before);
});
