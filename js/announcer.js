/**
 * Host-screen ball announcer.
 *
 * Wraps the browser's Web Speech API so the rest of the host code only calls
 * announceBall(letter, number). Player pages never import this module.
 */

import { getRoundWinners } from './game-logic.js';

export const ANNOUNCER_STORAGE_KEY = 'bingoNight.announcer';
export const RATE_MIN = 0.6;
export const RATE_MAX = 1.4;

export const DEFAULT_ANNOUNCER_SETTINGS = Object.freeze({
  enabled: true,
  voiceURI: '',
  rate: 0.9,
});

export const SAMPLE_BALL = Object.freeze({ letter: 'B', number: 8 });

// "I" and "O" are single-letter words in English, so some voices read them as
// the pronoun or an exclamation. Spelling the sound keeps calls unambiguous.
const LETTER_WORDS = Object.freeze({
  I: 'eye',
  O: 'oh',
});

const TEMPLATE = (letter, number) => `${letter}, ${number}`;

const ANNOUNCER_LOG = Boolean(globalThis?.__BINGO_DEV__ ?? (typeof import.meta !== 'undefined' && import.meta?.env?.DEV));

export function logAnnouncerDecision(decision, detail = {}) {
  if (!ANNOUNCER_LOG) return;
  try {
    console.info('[announcer]', decision, detail);
  } catch {
    // Logging must never affect gameplay.
  }
}

export function sanitizeSpeechName(name, maxLength = 18) {
  const cleaned = String(name ?? '')
    .replace(/[^\p{L}\p{N}\s'?.\-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Player';
  return cleaned.slice(0, maxLength).trim() || 'Player';
}

/** Build the spoken text for a call. Keep the template in this one place. */
export function announcementText(letter, number) {
  const upper = String(letter ?? '').toUpperCase();
  const spokenLetter = LETTER_WORDS[upper] ?? upper;
  return TEMPLATE(spokenLetter, number);
}

export function winAnnouncementText() {
  // Multiple winners may share a round, so the announcer never speaks names.
  return 'BINGO!';
}

export function makeWinKey(gameNumber, round) {
  return `${Number(gameNumber ?? 1)}:${Number(round ?? 0)}`;
}

/**
 * Pure-ish tracker: decides which round-winner entries are new speakable wins.
 * Prime with the current room snapshot to avoid replaying historical wins.
 */
export function collectNewWinAnnouncements(room, tracker) {
  const t = tracker && typeof tracker === 'object' ? tracker : { primed: false, seen: new Set() };
  if (!(t.seen instanceof Set)) t.seen = new Set(Array.isArray(t.seen) ? t.seen : []);
  const winners = room?.roundWinners && typeof room.roundWinners === 'object' ? room.roundWinners : {};
  const rounds = Object.keys(winners)
    .map((k) => Number(k))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
  const gameNumber = Number(room?.gameNumber ?? 1);
  const out = [];
  const namesFor = (round) =>
    getRoundWinners(winners, round)
      .map((winner) => winner?.name)
      .filter(Boolean)
      .join(', ');

  if (!t.primed) {
    for (const round of rounds) {
      t.seen.add(makeWinKey(gameNumber, round));
      out.push({ gameNumber, round, name: namesFor(round), announce: false, reason: 'initial-snapshot' });
    }
    t.primed = true;
    return out;
  }
  const newRounds = [];
  for (const round of rounds) {
    const key = makeWinKey(gameNumber, round);
    if (t.seen.has(key)) continue;
    t.seen.add(key);
    newRounds.push({ round, key, name: namesFor(round) });
  }
  // Announce only the latest newly-seen winner. Earlier unseen rounds are marked
  // seen but not spoken (prevents replay storms after missed snapshots/reconnects).
  const latest = newRounds.length ? newRounds[newRounds.length - 1] : null;
  for (const item of newRounds) {
    const isLatest = latest && item.round === latest.round;
    out.push({
      gameNumber,
      round: item.round,
      name: item.name,
      key: item.key,
      announce: Boolean(item.name) && isLatest,
      reason: item.name ? (isLatest ? 'win' : 'stale-round') : 'missing-name',
    });
  }
  return out;
}

export function isSpeechSupported(scope = globalThis) {
  try {
    return Boolean(
      scope &&
        scope.speechSynthesis &&
        typeof scope.SpeechSynthesisUtterance === 'function',
    );
  } catch {
    return false;
  }
}

export function clampRate(value) {
  const rate = Number(value);
  if (!Number.isFinite(rate)) return DEFAULT_ANNOUNCER_SETTINGS.rate;
  const clamped = Math.min(RATE_MAX, Math.max(RATE_MIN, rate));
  return Math.round(clamped * 100) / 100;
}

export function normalizeAnnouncerSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: source.enabled !== false,
    voiceURI: typeof source.voiceURI === 'string' ? source.voiceURI : '',
    rate: clampRate(source.rate),
  };
}

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadAnnouncerSettings(storage = defaultStorage()) {
  try {
    const raw = storage?.getItem?.(ANNOUNCER_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ANNOUNCER_SETTINGS };
    return normalizeAnnouncerSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_ANNOUNCER_SETTINGS };
  }
}

export function saveAnnouncerSettings(settings, storage = defaultStorage()) {
  try {
    storage?.setItem?.(ANNOUNCER_STORAGE_KEY, JSON.stringify(normalizeAnnouncerSettings(settings)));
  } catch {
    // Storage can be unavailable (private mode, embedded webview); settings
    // simply stay in memory for this session.
  }
}

export function pickDefaultVoice(voices, langPrefix = 'en') {
  const list = Array.isArray(voices) ? voices.filter(Boolean) : [];
  if (list.length === 0) return null;

  const prefix = String(langPrefix).toLowerCase();
  const english = list.filter((voice) => {
    const lang = String(voice.lang ?? '').toLowerCase();
    return lang.startsWith(prefix) || /english/i.test(String(voice.name ?? ''));
  });
  const pool = english.length > 0 ? english : list;

  const preferred = pool.find((voice) =>
    /google (us|uk) english|microsoft (aria|jenny|zira|david|mark)|samantha|alex/i.test(
      String(voice.name ?? ''),
    ),
  );

  return preferred ?? pool[0];
}

/**
 * Create the announcer controller for the host page.
 *
 * @param {object} [options]
 * @param {object} [options.synthesis] - speechSynthesis-compatible object
 * @param {Function} [options.Utterance] - SpeechSynthesisUtterance constructor
 * @param {object} [options.scope] - global object that owns the speech APIs
 * @param {object} [options.storage] - localStorage-compatible object
 */
export function createAnnouncer(options = {}) {
  const scope = options.scope ?? globalThis;
  const synth = options.synthesis ?? scope.speechSynthesis ?? null;
  const Utterance = options.Utterance ?? scope.SpeechSynthesisUtterance ?? null;
  const storage = options.storage ?? defaultStorage();
  const supported = Boolean(synth && typeof Utterance === 'function');

  let settings = loadAnnouncerSettings(storage);
  let voices = [];
  let unlocked = false;
  let speaking = false;
  let currentUtterance = null;
  let currentPriority = 0; // 0 none, 1 ball, 2 win
  const listeners = new Set();

  function snapshot() {
    return {
      supported,
      enabled: settings.enabled,
      voiceURI: settings.voiceURI,
      rate: settings.rate,
      speaking,
      voices: voices.map((voice) => ({
        name: String(voice.name ?? ''),
        lang: String(voice.lang ?? ''),
        voiceURI: String(voice.voiceURI ?? ''),
        default: voice.default === true,
      })),
    };
  }

  function emit() {
    const next = snapshot();
    for (const listener of listeners) {
      try {
        listener(next);
      } catch {
        // A broken UI listener must never stop the game.
      }
    }
  }

  function persist() {
    saveAnnouncerSettings(settings, storage);
  }

  function refreshVoices() {
    if (!supported) return voices;

    try {
      voices = Array.from(synth.getVoices?.() ?? []).filter(
        (voice) => voice && typeof voice.voiceURI === 'string',
      );
    } catch {
      voices = [];
    }

    if (voices.length > 0 && !voices.some((voice) => voice.voiceURI === settings.voiceURI)) {
      const fallback = pickDefaultVoice(voices);
      if (fallback?.voiceURI) {
        settings.voiceURI = fallback.voiceURI;
        persist();
      }
    }

    emit();
    return voices;
  }

  function listenForVoices() {
    if (!supported) return;
    try {
      if (typeof synth.addEventListener === 'function') {
        synth.addEventListener('voiceschanged', refreshVoices);
        return;
      }
      const previous = synth.onvoiceschanged;
      synth.onvoiceschanged = (event) => {
        if (typeof previous === 'function') previous.call(synth, event);
        refreshVoices();
      };
    } catch {
      // Some webviews expose a partial speech object; try voices again on unlock.
    }
  }

  function unlock() {
    if (!supported) return false;
    if (unlocked) return true;

    try {
      // A near-silent, single-space utterance satisfies the browser's
      // user-gesture requirement without saying anything to the room.
      const utterance = new Utterance(' ');
      utterance.volume = 0;
      utterance.rate = 2;
      synth.speak(utterance);
      unlocked = true;
      refreshVoices();
      return true;
    } catch {
      return false;
    }
  }

  function speak(text, { force = false, priority = 1, kind = 'ball', meta = {} } = {}) {
    if (!supported) {
      logAnnouncerDecision('skipped', { kind, reason: 'unsupported', ...meta });
      return false;
    }
    if (!settings.enabled && !force) {
      logAnnouncerDecision('skipped', { kind, reason: 'disabled', ...meta });
      return false;
    }
    if (currentPriority > priority && speaking) {
      logAnnouncerDecision('skipped', { kind, reason: 'lower-priority-than-active', activePriority: currentPriority, ...meta });
      return false;
    }

    try {
      synth.cancel?.();
    } catch {
      // Ignore cancel failures; speaking may still work.
    }

    let utterance;
    try {
      utterance = new Utterance(text);
      refreshVoices();
      const voice =
        voices.find((candidate) => candidate.voiceURI === settings.voiceURI) ??
        pickDefaultVoice(voices);
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang || 'en-US';
      } else {
        utterance.lang = 'en-US';
      }
      utterance.rate = settings.rate;
    } catch {
      logAnnouncerDecision('skipped', { kind, reason: 'utterance-create-failed', ...meta });
      return false;
    }

    currentUtterance = utterance;
    currentPriority = priority;

    utterance.onstart = () => {
      if (currentUtterance !== utterance) return;
      speaking = true;
      logAnnouncerDecision('spoken', { kind, priority, text, ...meta });
      emit();
    };

    const finish = (reason) => {
      if (currentUtterance !== utterance) return;
      currentUtterance = null;
      currentPriority = 0;
      speaking = false;
      if (reason && reason !== 'ended') {
        logAnnouncerDecision('ended', { kind, reason, ...meta });
      }
      emit();
    };
    utterance.onend = () => finish('ended');
    utterance.onerror = (event) => finish(event?.error || 'error');

    try {
      synth.speak(utterance);
    } catch {
      if (currentUtterance === utterance) {
        currentUtterance = null;
        currentPriority = 0;
      }
      speaking = false;
      logAnnouncerDecision('skipped', { kind, reason: 'speak-threw', ...meta });
      return false;
    }
    return true;
  }

  function announceBall(letter, number) {
    if (!Number.isInteger(Number(number))) return false;
    return speak(announcementText(letter, number), { kind: 'ball', priority: 1, meta: { letter, number } });
  }

  function announceWin(_name, meta = {}) {
    return speak(winAnnouncementText(), { kind: 'win', priority: 2, meta });
  }

  function testVoice() {
    return speak(announcementText(SAMPLE_BALL.letter, SAMPLE_BALL.number), { force: true, kind: 'test', priority: 1 });
  }

  function setEnabled(enabled) {
    settings = normalizeAnnouncerSettings({ ...settings, enabled: Boolean(enabled) });
    persist();
    emit();
    return settings.enabled;
  }

  function setVoiceURI(voiceURI) {
    settings = normalizeAnnouncerSettings({ ...settings, voiceURI });
    persist();
    emit();
    return settings.voiceURI;
  }

  function setRate(rate) {
    settings = normalizeAnnouncerSettings({ ...settings, rate });
    persist();
    emit();
    return settings.rate;
  }

  function getSettings() {
    return { ...settings };
  }

  function getState() {
    return snapshot();
  }

  function onChange(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function destroy() {
    try {
      synth?.cancel?.();
    } catch {
      // Nothing to clean up.
    }
    currentUtterance = null;
    speaking = false;
    listeners.clear();
  }

  refreshVoices();
  listenForVoices();

  return {
    supported,
    announceBall,
    announceWin,
    testVoice,
    unlock,
    refreshVoices,
    setEnabled,
    setVoiceURI,
    setRate,
    getSettings,
    getState,
    onChange,
    destroy,
  };
}
