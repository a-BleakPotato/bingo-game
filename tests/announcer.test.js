import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ANNOUNCER_STORAGE_KEY,
  DEFAULT_ANNOUNCER_SETTINGS,
  announcementText,
  clampRate,
  createAnnouncer,
  isSpeechSupported,
  loadAnnouncerSettings,
  normalizeAnnouncerSettings,
  pickDefaultVoice,
  saveAnnouncerSettings,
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
  assert.equal(calls.cancel, 1);
  assert.equal(calls.spoken.at(-1).text, 'B, 8');
  assert.equal(calls.spoken.at(-1).rate, 0.9);
  assert.equal(calls.spoken.at(-1).voice.voiceURI, 'en-US');

  assert.equal(announcer.announceBall('I', 22), true);
  assert.equal(calls.cancel, 2);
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
