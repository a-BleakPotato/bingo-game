import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FREE_INDEX,
  LINES,
  MAX_PLAYERS,
  ROUNDS,
  countCompletedLines,
  formatBall,
  generateCard,
  generateRoomCode,
  getCompletedLines,
  getPlayerInitial,
  getRoundMeta,
  getWinnersByRound,
  isBlackout,
  isMarked,
  isValidCard,
  isValidPlayerName,
  namesMatch,
  normalizeName,
  normalizeRoomCode,
  numberToLetter,
  satisfiesRound,
  shuffle,
  validateClaim,
} from '../js/game-logic.js';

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

test('constants describe a standard 75-ball game', () => {
  assert.equal(MAX_PLAYERS, 20);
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

  const winners = { 1: { name: 'Ana' }, '3': { name: 'Zed' } };
  const rows = getWinnersByRound(winners);
  assert.equal(rows.length, 3);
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
