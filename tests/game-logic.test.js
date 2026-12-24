import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_MODE,
  FREE_INDEX,
  GAME_MODES,
  LINES,
  MODE_META,
  PATTERN_PRESETS,
  ROUNDS,
  checkWin,
  countCompletedLines,
  formatBall,
  generateCard,
  generateRoomCode,
  getCompletedLines,
  getModeMeta,
  getPlayerInitial,
  getRoundMeta,
  getRoundName,
  getWinnersByRound,
  isBlackout,
  isGameComplete,
  isMarked,
  isSingleRoundMode,
  isValidCard,
  isValidPattern,
  isValidPlayerName,
  pickRandomPatternPreset,
  namesMatch,
  normalizeMode,
  normalizeName,
  normalizePattern,
  normalizeRoomCode,
  numberToLetter,
  satisfiesRound,
  shuffle,
  validateClaim,
} from '../js/game-logic.js';
import { HOST_GRACE_MS, MAX_PLAYERS, MAX_ROOMS, isRoomStale } from '../js/limits.js';

/** Deterministic RNG so card tests are reproducible. */
function seededRng(seed = 1) {
  let value = seed >>> 0;
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0;
    return value / 0x100000000;
  };
}

/** Build a marks object from a list of numbers. */
function marksFor(numbers) {
  return Object.fromEntries(numbers.map((number) => [number, true]));
}

/** Mark the numbers on the first n entries of a line. */
function marksForLine(card, lineIndex, count = 5) {
  return marksFor(LINES[lineIndex].slice(0, count).map((index) => card[index]).filter(Boolean));
}

test('shared stale-room detection uses the grace period and heartbeat', () => {
  assert.equal(isRoomStale(null, 100_000), false);
  assert.equal(isRoomStale({ hostLastSeenAt: 100_000 }, 100_000), false);
  assert.equal(
    isRoomStale({ hostDisconnectedAt: 100_000 }, 100_000 + HOST_GRACE_MS - 1),
    false,
  );
  assert.equal(
    isRoomStale({ hostDisconnectedAt: 100_000 }, 100_000 + HOST_GRACE_MS),
    true,
  );
  assert.equal(
    isRoomStale({ hostLastSeenAt: 100_000 }, 100_000 + HOST_GRACE_MS * 2 + 1),
    true,
  );
  assert.equal(isRoomStale({ hostDisconnectedAt: 100_000 }, 100_000, 0), true);
});

test('constants describe a standard 75-ball game', () => {
  assert.equal(MAX_PLAYERS, 50);
  assert.equal(MAX_ROOMS, 5);
  assert.equal(LINES.length, 12);
  assert.equal(ROUNDS.length, 3);
  assert.deepEqual(
    ROUNDS.map((round) => round.name),
    ['LINE', 'DOUBLE', 'BLACKOUT'],
  );
  assert.deepEqual(
    LINES.map((line) => line.length),
    Array(12).fill(5),
  );
});

test('generateCard builds a valid card with the free center', () => {
  const rng = seededRng(42);
  for (let i = 0; i < 50; i += 1) {
    const card = generateCard(rng);
    assert.equal(card.length, 25);
    assert.equal(card[FREE_INDEX], 0);
    assert.equal(isValidCard(card), true);
  }
});

test('generateCard keeps every column inside its letter range', () => {
  const card = generateCard(seededRng(7));
  card.forEach((number, index) => {
    if (index === FREE_INDEX) return;
    const column = index % 5;
    const min = column * 15 + 1;
    const max = column * 15 + 15;
    assert.ok(number >= min && number <= max, `${number} is not in ${min}-${max}`);
  });
});

test('isValidCard rejects malformed cards', () => {
  const card = generateCard(seededRng(11));
  assert.equal(isValidCard(null), false);
  assert.equal(isValidCard([]), false);
  assert.equal(isValidCard(card.slice(1)), false);
  assert.equal(isValidCard([...card.slice(0, 12), 5, ...card.slice(13)]), false);

  const duplicate = [...card];
  duplicate[0] = duplicate[1];
  assert.equal(isValidCard(duplicate), false);

  const outOfRange = [...card];
  outOfRange[0] = 16; // B column must be 1-15
  assert.equal(isValidCard(outOfRange), false);
});

test('numberToLetter and formatBall cover the whole board', () => {
  assert.equal(numberToLetter(1), 'B');
  assert.equal(numberToLetter(15), 'B');
  assert.equal(numberToLetter(16), 'I');
  assert.equal(numberToLetter(31), 'N');
  assert.equal(numberToLetter(46), 'G');
  assert.equal(numberToLetter(61), 'O');
  assert.equal(numberToLetter(75), 'O');
  assert.equal(numberToLetter(0), '');
  assert.equal(numberToLetter(76), '');
  assert.equal(formatBall(42), 'N42');
});

test('room codes are five safe characters', () => {
  const rng = seededRng(3);
  for (let i = 0; i < 100; i += 1) {
    const code = generateRoomCode(rng);
    assert.equal(code.length, 5);
    assert.match(code, /^[A-HJ-NP-Z2-9]{5}$/);
  }
});

test('normalizeRoomCode strips punctuation, spaces, and case', () => {
  assert.equal(normalizeRoomCode(' ab-c 12 '), 'ABC12');
  assert.equal(normalizeRoomCode('abc123456'), 'ABC12');
  assert.equal(normalizeRoomCode(null), '');
});

test('player names are trimmed, matched case-insensitively, and capped at 12', () => {
  assert.equal(normalizeName('  Maria  '), 'Maria');
  assert.equal(isValidPlayerName('A'), true);
  assert.equal(isValidPlayerName('  '), false);
  assert.equal(isValidPlayerName('123456789012'), true);
  assert.equal(isValidPlayerName('1234567890123'), false);
  assert.equal(namesMatch('Maria', '  mArIa '), true);
  assert.equal(namesMatch('Maria', 'Mario'), false);
  assert.equal(getPlayerInitial('  maria '), 'M');
  assert.equal(getPlayerInitial(''), '?');
});

test('shuffle returns a permutation without mutating the input', () => {
  const input = [1, 2, 3, 4, 5];
  const shuffled = shuffle(input, seededRng(9));
  assert.deepEqual([...shuffled].sort((a, b) => a - b), input);
  assert.deepEqual(input, [1, 2, 3, 4, 5]);
});

test('line, double, and blackout patterns are detected', () => {
  const card = generateCard(seededRng(21));
  const oneLine = marksForLine(card, 0);
  assert.equal(countCompletedLines(card, oneLine), 1);
  assert.equal(satisfiesRound(card, oneLine, 1), true);
  assert.equal(satisfiesRound(card, oneLine, 2), false);
  assert.equal(satisfiesRound(card, oneLine, 3), false);

  const twoLines = marksFor([
    ...LINES[0].map((index) => card[index]),
    ...LINES[5].map((index) => card[index]),
  ]);
  assert.ok(countCompletedLines(card, twoLines) >= 2);
  assert.equal(satisfiesRound(card, twoLines, 1), true);
  assert.equal(satisfiesRound(card, twoLines, 2), true);
  assert.equal(satisfiesRound(card, twoLines, 3), false);

  const blackout = marksFor(card.filter((number) => number !== 0));
  assert.equal(isBlackout(card, blackout), true);
  assert.equal(satisfiesRound(card, blackout, 3), true);
  assert.equal(countCompletedLines(card, blackout), 12);
});

test('the free center always counts as marked', () => {
  const card = generateCard(seededRng(5));
  assert.equal(isMarked(card, {}, FREE_INDEX), true);
  assert.ok(getCompletedLines(card, {}).length === 0);
});

test('validateClaim accepts a valid, fully drawn line', () => {
  const card = generateCard(seededRng(31));
  const lineNumbers = LINES[0].map((index) => card[index]).filter(Boolean);
  const result = validateClaim({
    card,
    marks: marksFor(lineNumbers),
    drawn: [...lineNumbers, 1, 2, 3],
    round: 1,
  });
  assert.equal(result.valid, true);
  assert.equal(result.reason, null);
});

test('validateClaim rejects undrawn marks', () => {
  const card = generateCard(seededRng(32));
  const lineNumbers = LINES[0].map((index) => card[index]).filter(Boolean);
  const result = validateClaim({
    card,
    marks: marksFor(lineNumbers),
    drawn: lineNumbers.slice(0, 4),
    round: 1,
  });
  assert.equal(result.valid, false);
  assert.match(result.reason, /not been drawn/);
});

test('validateClaim rejects marks that are not on the card', () => {
  const card = generateCard(seededRng(33));
  const drawn = Array.from({ length: 75 }, (_, index) => index + 1);
  const cardNumbers = new Set(card);
  const outsider = drawn.find((number) => !cardNumbers.has(number));
  assert.ok(outsider, 'a 75-ball card always leaves numbers off the card');
  const result = validateClaim({
    card,
    marks: { [outsider]: true },
    drawn,
    round: 1,
  });
  assert.equal(result.valid, false);
  assert.match(result.reason, /not on this player's card/);
});

test('validateClaim rejects an incomplete pattern for the round', () => {
  const card = generateCard(seededRng(34));
  const oneLine = marksForLine(card, 0);
  const drawn = card.filter((number) => number !== 0);

  const doubleResult = validateClaim({ card, marks: oneLine, drawn, round: 2 });
  assert.equal(doubleResult.valid, false);
  assert.match(doubleResult.reason, /DOUBLE/);

  const blackoutResult = validateClaim({ card, marks: oneLine, drawn, round: 3 });
  assert.equal(blackoutResult.valid, false);
  assert.match(blackoutResult.reason, /BLACKOUT/);
});

test('getRoundMeta falls back safely and getWinnersByRound normalizes keys', () => {
  assert.equal(getRoundMeta(1).name, 'LINE');
  assert.equal(getRoundMeta('2').name, 'DOUBLE');
  assert.equal(getRoundMeta(99).name, 'LINE');

  const winners = { 1: { 1: { playerId: '1', name: 'Ana' } }, '3': { 1: { playerId: '1', name: 'Zed' } } };
  const rows = getWinnersByRound(winners);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].winners[0].name, 'Ana');
  assert.equal(rows[1].winners.length, 0);
  assert.equal(rows[0].winner.name, 'Ana');
  assert.equal(rows[1].winner, null);
  assert.equal(rows[2].winner.name, 'Zed');
});

test('validateClaim requires marks when the pattern is otherwise empty', () => {
  const card = generateCard(seededRng(35));
  const result = validateClaim({
    card,
    marks: null,
    drawn: [],
    round: 1,
  });
  assert.equal(result.valid, false);
  assert.match(result.reason, /No marks/);
});

test('game modes expose metadata and normalize unknown values', () => {
  assert.deepEqual([...GAME_MODES], ['classic', 'normal', 'blackout', 'pattern']);
  assert.equal(DEFAULT_MODE, 'classic');
  assert.equal(normalizeMode('pattern'), 'pattern');
  assert.equal(normalizeMode('blackout'), 'blackout');
  assert.equal(normalizeMode('normal'), 'normal');
  assert.equal(normalizeMode('nope'), 'classic');
  assert.equal(normalizeMode(undefined), 'classic');
  assert.equal(normalizeMode(null), 'classic');

  assert.equal(Object.keys(MODE_META).length, 4);
  assert.equal(getModeMeta('classic').rounds, 3);
  assert.equal(getModeMeta('normal').rounds, 1);
  assert.equal(getModeMeta('normal').name, 'Line');
  assert.equal(getModeMeta('blackout').name, 'Blackout');
  assert.equal(getModeMeta('pattern').name, 'Pattern');
  assert.equal(getModeMeta('bogus').id, 'classic');
});

test('single-round modes finish after one round and get mode-aware labels', () => {
  assert.equal(isSingleRoundMode('classic'), false);
  assert.equal(isSingleRoundMode('normal'), true);
  assert.equal(isSingleRoundMode('blackout'), true);
  assert.equal(isSingleRoundMode('pattern'), true);
  assert.equal(isSingleRoundMode('bogus'), false);

  assert.equal(getRoundName('classic', 1), 'LINE');
  assert.equal(getRoundName('classic', 2), 'DOUBLE');
  assert.equal(getRoundName('classic', 3), 'BLACKOUT');
  assert.equal(getRoundName('normal', 1), 'LINE');
  assert.equal(getRoundName('blackout', 2), 'BLACKOUT');
  assert.equal(getRoundName('pattern', 1), 'PATTERN');

  assert.equal(isGameComplete({ mode: 'classic', round: 1 }), false);
  assert.equal(isGameComplete({ mode: 'classic', round: 2 }), false);
  assert.equal(isGameComplete({ mode: 'classic', round: 3 }), true);
  assert.equal(isGameComplete({ mode: 'normal', round: 1 }), true);
  assert.equal(isGameComplete({ mode: 'blackout', round: 1 }), true);
  assert.equal(isGameComplete({ mode: 'pattern', round: 1 }), true);
});

test('patterns normalize to unique sorted valid cells', () => {
  assert.deepEqual(normalizePattern([4, '0', 0, 99, -1, 1.5, 12]), [0, 4, 12]);
  assert.deepEqual(normalizePattern([24, 5, 5]), [5, 24]);
  assert.deepEqual(normalizePattern(null), []);
  assert.deepEqual(normalizePattern('nope'), []);

  assert.equal(isValidPattern([]), false);
  assert.equal(isValidPattern([FREE_INDEX]), false);
  assert.equal(isValidPattern([FREE_INDEX, 99]), false);
  assert.equal(isValidPattern([0]), true);
  assert.equal(isValidPattern([FREE_INDEX, 5]), true);
});

test('host pattern presets match the documented cells', () => {
  const expected = {
    corners: [0, 4, 20, 24],
    x: [0, 4, 6, 8, 12, 16, 18, 20, 24],
    plus: [2, 7, 10, 11, 12, 13, 14, 17, 22],
    frame: [0, 1, 2, 3, 4, 5, 9, 10, 14, 15, 19, 20, 21, 22, 23, 24],
    t: [0, 1, 2, 3, 4, 7, 12, 17, 22],
    l: [0, 5, 10, 15, 20, 21, 22, 23, 24],
  };

  assert.deepEqual(
    PATTERN_PRESETS.map((preset) => preset.id),
    ['corners', 'x', 'plus', 'frame', 't', 'l'],
  );

  PATTERN_PRESETS.forEach((preset) => {
    assert.deepEqual([...preset.cells], expected[preset.id], preset.name);
    assert.equal(isValidPattern(preset.cells), true, `${preset.name} should be playable`);
  });
});

test('checkWin applies the classic round sequence', () => {
  const card = generateCard(seededRng(41));
  const oneLine = marksForLine(card, 0);
  const allMarks = marksFor(card.filter((number) => number !== 0));

  assert.equal(checkWin({ mode: 'classic', round: 1, card, marks: oneLine }), true);
  assert.equal(checkWin({ mode: 'classic', round: 2, card, marks: oneLine }), false);
  assert.equal(checkWin({ mode: 'classic', round: 3, card, marks: oneLine }), false);
  assert.equal(checkWin({ mode: 'classic', round: 3, card, marks: allMarks }), true);

  // Classic is the default when no mode is supplied.
  assert.equal(checkWin({ round: 1, card, marks: oneLine }), true);
  assert.equal(checkWin({ round: 3, card, marks: oneLine }), false);
});

test('checkWin treats normal as a single line round, free center included', () => {
  const card = generateCard(seededRng(44));
  const row = marksForLine(card, 0);
  const centerRow = marksForLine(card, 2);

  assert.equal(checkWin({ mode: 'normal', round: 1, card, marks: row }), true);
  assert.equal(checkWin({ mode: 'normal', round: 1, card, marks: centerRow }), true);
  assert.equal(checkWin({ mode: 'normal', round: 1, card, marks: {} }), false);
  assert.equal(checkWin({ mode: 'normal', round: 2, card, marks: row }), true);
});

test('checkWin needs a full card for blackout regardless of round', () => {
  const card = generateCard(seededRng(42));
  const oneLine = marksForLine(card, 1);
  const allMarks = marksFor(card.filter((number) => number !== 0));

  assert.equal(checkWin({ mode: 'blackout', round: 1, card, marks: oneLine }), false);
  assert.equal(checkWin({ mode: 'blackout', round: 9, card, marks: allMarks }), true);
});

test('checkWin needs every pattern cell and counts the free center', () => {
  const card = generateCard(seededRng(43));
  const corners = PATTERN_PRESETS.find((preset) => preset.id === 'corners').cells;
  const cornerNumbers = corners.map((index) => card[index]).filter(Boolean);
  const cornerMarks = marksFor(cornerNumbers);

  assert.equal(checkWin({ mode: 'pattern', pattern: corners, card, marks: cornerMarks }), true);
  assert.equal(
    checkWin({ mode: 'pattern', pattern: [0, 4, 20, 23], card, marks: cornerMarks }),
    false,
  );

  // Extra marks are allowed as long as the pattern is complete.
  const extraMarks = { ...cornerMarks, ...marksForLine(card, 0) };
  assert.equal(checkWin({ mode: 'pattern', pattern: corners, card, marks: extraMarks }), true);

  // The free center counts when a pattern includes index 12.
  const xPattern = [0, 4, 6, 8, 12, 16, 18, 20, 24];
  const xMarks = marksFor(
    xPattern.filter((index) => index !== FREE_INDEX).map((index) => card[index]),
  );
  assert.equal(checkWin({ mode: 'pattern', pattern: xPattern, card, marks: xMarks }), true);

  // A center-only pattern has no playable cell and can never win.
  assert.equal(checkWin({ mode: 'pattern', pattern: [FREE_INDEX], card, marks: {} }), false);
  assert.equal(checkWin({ mode: 'pattern', pattern: [], card, marks: {} }), false);
});

test('validateClaim uses mode and pattern for pattern wins', () => {
  const card = generateCard(seededRng(44));
  const corners = PATTERN_PRESETS.find((preset) => preset.id === 'corners').cells;
  const numbers = corners.map((index) => card[index]).filter(Boolean);
  const drawn = [...numbers, 1, 2, 3];

  const complete = validateClaim({
    card,
    marks: marksFor(numbers),
    drawn,
    round: 1,
    mode: 'pattern',
    pattern: corners,
  });
  assert.equal(complete.valid, true);
  assert.equal(complete.reason, null);

  const incomplete = validateClaim({
    card,
    marks: marksFor(numbers.slice(0, 3)),
    drawn,
    round: 1,
    mode: 'pattern',
    pattern: corners,
  });
  assert.equal(incomplete.valid, false);
  assert.match(incomplete.reason, /pattern/);
});

test('validateClaim uses mode for blackout-only wins', () => {
  const card = generateCard(seededRng(45));
  const allNumbers = card.filter((number) => number !== 0);
  const oneLine = marksForLine(card, 0);

  const partial = validateClaim({
    card,
    marks: oneLine,
    drawn: allNumbers,
    round: 1,
    mode: 'blackout',
  });
  assert.equal(partial.valid, false);
  assert.match(partial.reason, /BLACKOUT/);

  const full = validateClaim({
    card,
    marks: marksFor(allNumbers),
    drawn: allNumbers,
    round: 1,
    mode: 'blackout',
  });
  assert.equal(full.valid, true);
});


test('pickRandomPatternPreset returns a non-full preset with valid cells', () => {
  const pick = pickRandomPatternPreset(() => 0);
  assert.ok(pick);
  assert.notEqual(pick.id, 'full-card');
  assert.equal(Array.isArray(pick.cells), true);
  assert.equal(pick.cells.includes(12), false);
  assert.equal(pick.cells.length > 0, true);

  const picks = new Set();
  const seq = [0, 0.2, 0.4, 0.6, 0.8, 0.99];
  for (const n of seq) picks.add(pickRandomPatternPreset(() => n).id);
  assert.equal(picks.size > 1, true);
});
