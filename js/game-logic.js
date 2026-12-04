/**
 * Pure bingo rules. This module deliberately has no DOM or Firebase code.
 * Everything here can be tested with `npm test`.
 */

export const MAX_PLAYERS = 20;
export const CARD_SIZE = 5;
export const FREE_INDEX = 12;

export const COLUMNS = Object.freeze([
  Object.freeze({ letter: 'B', min: 1, max: 15 }),
  Object.freeze({ letter: 'I', min: 16, max: 30 }),
  Object.freeze({ letter: 'N', min: 31, max: 45 }),
  Object.freeze({ letter: 'G', min: 46, max: 60 }),
  Object.freeze({ letter: 'O', min: 61, max: 75 }),
]);

export const ROUNDS = Object.freeze([
  Object.freeze({
    round: 1,
    name: 'LINE',
    kicker: 'Round one',
    description: 'Complete any one line — across, down, or diagonally.',
    shortDescription: 'Any 1 completed line',
  }),
  Object.freeze({
    round: 2,
    name: 'DOUBLE',
    kicker: 'Round two',
    description: 'Complete any two distinct lines. They can cross, so an X counts.',
    shortDescription: 'Any 2 completed lines',
  }),
  Object.freeze({
    round: 3,
    name: 'BLACKOUT',
    kicker: 'Final round',
    description: 'Mark every single space on your card. The center is free.',
    shortDescription: 'All 25 spaces',
  }),
]);

export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** All 12 winning lines, expressed as indexes into the flat 25-cell card. */
export const LINES = Object.freeze([
  // Rows
  Object.freeze([0, 1, 2, 3, 4]),
  Object.freeze([5, 6, 7, 8, 9]),
  Object.freeze([10, 11, 12, 13, 14]),
  Object.freeze([15, 16, 17, 18, 19]),
  Object.freeze([20, 21, 22, 23, 24]),
  // Columns
  Object.freeze([0, 5, 10, 15, 20]),
  Object.freeze([1, 6, 11, 16, 21]),
  Object.freeze([2, 7, 12, 17, 22]),
  Object.freeze([3, 8, 13, 18, 23]),
  Object.freeze([4, 9, 14, 19, 24]),
  // Diagonals
  Object.freeze([0, 6, 12, 18, 24]),
  Object.freeze([4, 8, 12, 16, 20]),
]);

function randomIndex(length, rng) {
  return Math.floor(rng() * length);
}

export function shuffle(values, rng = Math.random) {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = randomIndex(i + 1, rng);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Build a standard 5x5 card. Columns are B, I, N, G, O and the center is 0
 * (the free space). Card layout is row-major: index 0 is the top-left cell.
 */
export function generateCard(rng = Math.random) {
  const card = new Array(25).fill(0);

  COLUMNS.forEach((column, columnIndex) => {
    const range = [];
    for (let number = column.min; number <= column.max; number += 1) {
      range.push(number);
    }

    const picks = shuffle(range, rng).slice(0, 5);
    picks.forEach((number, rowIndex) => {
      card[rowIndex * CARD_SIZE + columnIndex] = number;
    });
  });

  card[FREE_INDEX] = 0;
  return card;
}

export function isValidCard(card) {
  if (!Array.isArray(card) || card.length !== 25) return false;
  if (card[FREE_INDEX] !== 0) return false;

  const seen = new Set();

  for (let index = 0; index < card.length; index += 1) {
    const value = card[index];
    const columnIndex = index % CARD_SIZE;

    if (index === FREE_INDEX) continue;
    if (!Number.isInteger(value)) return false;
    if (value < COLUMNS[columnIndex].min || value > COLUMNS[columnIndex].max) {
      return false;
    }
    if (seen.has(value)) return false;
    seen.add(value);
  }

  return true;
}

export function numberToLetter(number) {
  if (!Number.isInteger(number) || number < 1 || number > 75) return '';
  return COLUMNS[Math.floor((number - 1) / 15)].letter;
}

export function formatBall(number) {
  return `${numberToLetter(number)}${number}`;
}

export function getRoundMeta(round) {
  return ROUNDS.find((entry) => entry.round === Number(round)) ?? ROUNDS[0];
}

export function normalizeRoomCode(code) {
  return String(code ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 5);
}

export function generateRoomCode(rng = Math.random) {
  let code = '';
  for (let i = 0; i < 5; i += 1) {
    code += ROOM_CODE_ALPHABET[randomIndex(ROOM_CODE_ALPHABET.length, rng)];
  }
  return code;
}

export function normalizeName(name) {
  return String(name ?? '').trim();
}

export function isValidPlayerName(name) {
  const normalized = normalizeName(name);
  return normalized.length >= 1 && normalized.length <= 12;
}

export function namesMatch(a, b) {
  return normalizeName(a).toLocaleLowerCase() === normalizeName(b).toLocaleLowerCase();
}

export function getCardNumber(card, index) {
  return Array.isArray(card) ? card[index] : undefined;
}

export function isMarked(card, marks, index) {
  const number = getCardNumber(card, index);
  if (number === 0) return true;
  if (!Number.isInteger(number)) return false;
  return Boolean(marks && (marks[number] === true || marks[String(number)] === true));
}

export function getMarkedIndices(card, marks) {
  if (!Array.isArray(card)) return [];
  return card.map((_, index) => index).filter((index) => isMarked(card, marks, index));
}

export function getCompletedLines(card, marks) {
  if (!Array.isArray(card) || card.length !== 25) return [];
  return LINES.filter((line) => line.every((index) => isMarked(card, marks, index)));
}

export function countCompletedLines(card, marks) {
  return getCompletedLines(card, marks).length;
}

export function isBlackout(card, marks) {
  if (!Array.isArray(card) || card.length !== 25) return false;
  return card.every((_, index) => isMarked(card, marks, index));
}

export function satisfiesRound(card, marks, round) {
  const roundNumber = Number(round);
  if (roundNumber === 1) return countCompletedLines(card, marks) >= 1;
  if (roundNumber === 2) return countCompletedLines(card, marks) >= 2;
  if (roundNumber === 3) return isBlackout(card, marks);
  return false;
}

export function getRoundProgress(card, marks, round) {
  const roundNumber = Number(round);
  const lineCount = countCompletedLines(card, marks);
  if (roundNumber === 3) {
    const marked = getMarkedIndices(card, marks).length;
    return { lineCount, marked, total: 25, complete: marked === 25 };
  }
  return {
    lineCount,
    marked: getMarkedIndices(card, marks).length,
    total: roundNumber === 2 ? 2 : 1,
    complete: roundNumber === 1 ? lineCount >= 1 : lineCount >= 2,
  };
}

/**
 * Validate a BINGO claim against the authoritative drawn list and the round.
 * A valid card, every "true" mark on that card, and the round's pattern are all
 * required. The free center is always considered marked.
 */
export function validateClaim({ card, marks, drawn, round }) {
  const lineCount = Array.isArray(card) ? countCompletedLines(card, marks) : 0;

  if (!isValidCard(card)) {
    return { valid: false, reason: 'That card is not a valid bingo card.', lineCount };
  }

  if (!marks || typeof marks !== 'object' || Array.isArray(marks)) {
    return { valid: false, reason: 'No marks were found on that card.', lineCount };
  }

  const drawnSet = new Set(Array.isArray(drawn) ? drawn.filter(Number.isInteger) : []);
  const cardNumbers = new Set(card.filter((number) => number !== 0));

  for (const [key, value] of Object.entries(marks)) {
    if (value !== true) continue;

    const number = Number(key);
    if (!Number.isInteger(number) || number === 0) continue;

    if (!cardNumbers.has(number)) {
      return {
        valid: false,
        reason: `The mark ${number} is not on this player's card.`,
        lineCount,
      };
    }

    if (!drawnSet.has(number)) {
      return {
        valid: false,
        reason: `The number ${number} has not been drawn yet.`,
        lineCount,
      };
    }
  }

  const roundNumber = Number(round);
  if (!satisfiesRound(card, marks, roundNumber)) {
    const meta = getRoundMeta(roundNumber);
    return {
      valid: false,
      reason: `That card has not completed the ${meta.name} pattern yet.`,
      lineCount,
    };
  }

  return { valid: true, reason: null, lineCount };
}

export function getPlayerInitial(name) {
  const normalized = normalizeName(name);
  return normalized ? Array.from(normalized)[0].toUpperCase() : '?';
}

export function getWinnersByRound(roundWinners = {}) {
  return ROUNDS.map((meta) => ({
    round: meta.round,
    roundName: meta.name,
    winner: roundWinners?.[meta.round] ?? roundWinners?.[String(meta.round)] ?? null,
  }));
}
