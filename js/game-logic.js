/**
 * Pure bingo rules. This module deliberately has no DOM or Firebase code.
 * Everything here can be tested with `npm test`.
 */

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

export const GAME_MODES = Object.freeze(['classic', 'normal', 'blackout', 'pattern']);
export const DEFAULT_MODE = 'classic';

export const MODE_META = Object.freeze({
  classic: Object.freeze({
    id: 'classic',
    name: 'Classic',
    shortName: 'Classic',
    description: 'Three rounds: LINE, DOUBLE, then BLACKOUT.',
    rounds: 3,
  }),
  normal: Object.freeze({
    id: 'normal',
    name: 'Normal',
    shortName: 'Normal',
    description: 'One round. Complete any line to win.',
    rounds: 1,
  }),
  blackout: Object.freeze({
    id: 'blackout',
    name: 'Blackout only',
    shortName: 'Blackout',
    description: 'One round. The first full card wins.',
    rounds: 1,
  }),
  pattern: Object.freeze({
    id: 'pattern',
    name: 'Pattern',
    shortName: 'Pattern',
    description: 'One round. Complete the host’s pattern.',
    rounds: 1,
  }),
});

/** Host-selectable patterns. Cell indices are row-major on a 5x5 card. */
export const PATTERN_PRESETS = Object.freeze([
  Object.freeze({
    id: 'corners',
    name: 'Four Corners',
    cells: Object.freeze([0, 4, 20, 24]),
  }),
  Object.freeze({
    id: 'x',
    name: 'X',
    cells: Object.freeze([0, 4, 6, 8, 12, 16, 18, 20, 24]),
  }),
  Object.freeze({
    id: 'plus',
    name: 'Plus',
    cells: Object.freeze([2, 7, 10, 11, 12, 13, 14, 17, 22]),
  }),
  Object.freeze({
    id: 'frame',
    name: 'Frame',
    cells: Object.freeze([0, 1, 2, 3, 4, 5, 9, 10, 14, 15, 19, 20, 21, 22, 23, 24]),
  }),
  Object.freeze({
    id: 't',
    name: 'Letter T',
    cells: Object.freeze([0, 1, 2, 3, 4, 7, 12, 17, 22]),
  }),
  Object.freeze({
    id: 'l',
    name: 'Letter L',
    cells: Object.freeze([0, 5, 10, 15, 20, 21, 22, 23, 24]),
  }),
]);

export function normalizeMode(mode) {
  return GAME_MODES.includes(mode) ? mode : DEFAULT_MODE;
}

export function getModeMeta(mode) {
  return MODE_META[normalizeMode(mode)];
}

export function isSingleRoundMode(mode) {
  return normalizeMode(mode) !== 'classic';
}

/** Keep only unique, valid cell indices, sorted row-major. */
export function normalizePattern(pattern) {
  if (!Array.isArray(pattern)) return [];
  const cells = new Set();
  pattern.forEach((cell) => {
    const index = Number(cell);
    if (Number.isInteger(index) && index >= 0 && index < 25) cells.add(index);
  });
  return [...cells].sort((a, b) => a - b);
}

/**
 * A playable pattern needs at least one selected cell besides the free center.
 * A center-only pattern would already be complete before the first draw.
 */
export function isValidPattern(pattern) {
  return normalizePattern(pattern).some((index) => index !== FREE_INDEX);
}

export function getRoundName(mode, round) {
  const normalized = normalizeMode(mode);
  if (normalized === 'normal') return 'LINE';
  if (normalized === 'blackout') return 'BLACKOUT';
  if (normalized === 'pattern') return 'PATTERN';
  return getRoundMeta(round).name;
}

export function isGameComplete({ mode, round } = {}) {
  return normalizeMode(mode) === 'classic' ? Number(round) >= ROUNDS.length : true;
}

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

/**
 * Single source of truth for every win condition. Classic uses the round
 * sequence, blackout needs the whole card, and pattern needs every selected
 * cell (the free center counts when selected). Extra marks are always fine.
 */
export function checkWin({ mode = DEFAULT_MODE, round = 1, pattern = [], card, marks } = {}) {
  const normalized = normalizeMode(mode);

  if (normalized === 'classic') {
    return satisfiesRound(card, marks, round);
  }

  if (normalized === 'normal') {
    return satisfiesRound(card, marks, 1);
  }

  if (normalized === 'blackout') {
    return isBlackout(card, marks);
  }

  const cells = normalizePattern(pattern);
  if (!isValidPattern(cells)) return false;
  if (!Array.isArray(card) || card.length !== 25) return false;
  return cells.every((index) => isMarked(card, marks, index));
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
export function validateClaim({
  card,
  marks,
  drawn,
  round,
  mode = DEFAULT_MODE,
  pattern = [],
}) {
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
  const normalizedMode = normalizeMode(mode);

  if (!checkWin({ mode: normalizedMode, round: roundNumber, pattern, card, marks })) {
    const reason =
      normalizedMode === 'pattern'
        ? 'That card has not completed the host’s pattern yet.'
        : `That card has not completed the ${getRoundName(normalizedMode, roundNumber)} pattern yet.`;
    return { valid: false, reason, lineCount };
  }

  return { valid: true, reason: null, lineCount };
}

export function getPlayerInitial(name) {
  const normalized = normalizeName(name);
  return normalized ? Array.from(normalized)[0].toUpperCase() : '?';
}

/**
 * Normalize the winner shapes used across rounds:
 *   { name }                       legacy single winner
 *   { playerId: { name, ... } }    per-player winner map (current schema)
 *   [{ name, ... }]                ordered winner list
 */
export function getRoundWinners(roundWinners, round) {
  const value = roundWinners?.[round] ?? roundWinners?.[String(round)];
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value)) {
    return value.filter((winner) => winner && typeof winner === 'object');
  }
  if (value.name || value.playerId) return [value];
  return Object.entries(value)
    .filter(([, winner]) => winner && typeof winner === 'object')
    .map(([playerId, winner]) => ({ playerId, ...winner }));
}

export function getWinnersByRound(roundWinners = {}) {
  return ROUNDS.map((meta) => {
    const winners = getRoundWinners(roundWinners, meta.round);
    return {
      round: meta.round,
      roundName: meta.name,
      winners,
      winner: winners[0] ?? null,
    };
  });
}


export function pickRandomPatternPreset(random = Math.random) {
  const presets = PATTERN_PRESETS.filter((preset) => preset.id !== 'full-card');
  const index = Math.max(0, Math.min(presets.length - 1, Math.floor(random() * presets.length)));
  return presets[index] ?? PATTERN_PRESETS[0];
}
