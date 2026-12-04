import QRCode from 'qrcode';
import { getBackend } from './backend/index.js';
import { getClaimKey } from './backend/claim-key.js';
import {
  COLUMNS,
  MAX_PLAYERS,
  ROUNDS,
  formatBall,
  generateRoomCode,
  getPlayerInitial,
  getRoundMeta,
  getWinnersByRound,
  normalizeName,
  normalizeRoomCode,
  numberToLetter,
  shuffle,
  validateClaim,
} from './game-logic.js';

const HOST_ID_KEY = 'bingoNight.hostId';
const ALL_NUMBERS = Array.from({ length: 75 }, (_, index) => index + 1);
const AVATAR_COLORS = ['#ff4f86', '#f8c84a', '#5ce7d3', '#a69fff', '#ff9d61', '#71d6ff'];
const DEFAULT_INTERVAL = 12;

const $ = (id) => document.getElementById(id);

const dom = {
  lanWarning: $('lanWarning'),
  roomCodeDisplay: $('roomCodeDisplay'),
  joinCode: $('joinCode'),
  joinUrlDisplay: $('joinUrlDisplay'),
  roomQr: $('roomQr'),
  qrLoading: $('qrLoading'),
  copyJoinBtn: $('copyJoinBtn'),
  playerCountDisplay: $('playerCountDisplay'),
  playerTotal: $('playerTotal'),
  playerList: $('playerList'),
  roundKicker: $('roundKicker'),
  roundName: $('roundName'),
  roundDescription: $('roundDescription'),
  gameStatePill: $('gameStatePill'),
  countdownCard: $('countdownCard'),
  countdownCaption: $('countdownCaption'),
  countdownValue: $('countdownValue'),
  currentBall: $('currentBall'),
  currentLetter: $('currentLetter'),
  currentNumber: $('currentNumber'),
  currentBallNote: $('currentBallNote'),
  historyCount: $('historyCount'),
  historyList: $('historyList'),
  numberBoard: $('numberBoard'),
  startGameBtn: $('startGameBtn'),
  nextRoundBtn: $('nextRoundBtn'),
  drawBtn: $('drawBtn'),
  pauseBtn: $('pauseBtn'),
  intervalRange: $('intervalRange'),
  intervalValue: $('intervalValue'),
  intervalHint: $('intervalHint'),
  controlHint: $('controlHint'),
  closeRoomBtn: $('closeRoomBtn'),
  winnerOverlay: $('winnerOverlay'),
  overlayEyebrow: $('overlayEyebrow'),
  overlayTitle: $('overlayTitle'),
  overlayMessage: $('overlayMessage'),
  summaryList: $('summaryList'),
  overlayNextBtn: $('overlayNextBtn'),
  overlayCloseBtn: $('overlayCloseBtn'),
  hostFatal: $('hostFatal'),
  hostToast: $('hostToast'),
  connectionPill: $('connectionPill'),
};

let backend = null;

const state = {
  hostId: null,
  roomCode: null,
  room: null,
  lastRoom: null,
  pool: [],
  poolReady: false,
  roomUnsub: null,
  connectionUnsub: null,
  everConnected: false,
  autoTimer: null,
  countdownTimer: null,
  toastTimer: null,
  drawInFlight: false,
  validatingClaim: false,
  handledClaimKey: null,
  joinRenderedFor: null,
  qrToken: 0,
  closing: false,
  fatal: false,
  lastBallNumber: null,
  playerRenderKey: '',
  historyRenderKey: '',
  boardCells: new Map(),
};

function makeId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `host-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function getHostId() {
  try {
    let id = localStorage.getItem(HOST_ID_KEY);
    if (!id) {
      id = makeId();
      localStorage.setItem(HOST_ID_KEY, id);
    }
    return id;
  } catch {
    return makeId();
  }
}

function clampInterval(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds)) return DEFAULT_INTERVAL;
  return Math.min(15, Math.max(10, Math.round(seconds)));
}

function buildJoinUrl(code) {
  const url = new URL('/player.html', window.location.origin);
  url.searchParams.set('room', code);
  return url.toString();
}

function showLanWarning() {
  const hostname = window.location.hostname.toLowerCase();
  const isLocal =
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '[::1]';
  dom.lanWarning.hidden = !isLocal;
}

function setupBoard() {
  COLUMNS.forEach((column, columnIndex) => {
    const container = dom.numberBoard.querySelector(`[data-column="${columnIndex}"]`);
    if (!container) return;
    for (let number = column.min; number <= column.max; number += 1) {
      const cell = document.createElement('span');
      cell.className = 'board-number';
      cell.dataset.number = String(number);
      cell.textContent = String(number);
      cell.setAttribute('aria-label', `${column.letter} ${number}`);
      container.append(cell);
      state.boardCells.set(number, cell);
    }
  });
}

function showToast(message, tone = 'info') {
  clearTimeout(state.toastTimer);
  dom.hostToast.textContent = message;
  dom.hostToast.dataset.tone = tone;
  dom.hostToast.classList.add('is-visible');
  state.toastTimer = setTimeout(() => {
    dom.hostToast.classList.remove('is-visible');
  }, 3600);
}

function stopTimers() {
  clearTimeout(state.autoTimer);
  state.autoTimer = null;
  clearInterval(state.countdownTimer);
  state.countdownTimer = null;
  clearTimeout(state.toastTimer);
  state.toastTimer = null;
}

function detachRoomListeners() {
  if (state.roomUnsub) {
    state.roomUnsub();
    state.roomUnsub = null;
  }
  if (state.connectionUnsub) {
    state.connectionUnsub();
    state.connectionUnsub = null;
  }
}

function updateConnectionPill(connected) {
  if (connected) state.everConnected = true;
  if (!dom.connectionPill) return;
  dom.connectionPill.hidden = connected || !state.everConnected;
}

function showFatal(message) {
  if (state.closing) return;
  state.fatal = true;
  stopTimers();
  detachRoomListeners();
  dom.winnerOverlay.hidden = true;
  const title = dom.hostFatal.querySelector('h1');
  const copy = dom.hostFatal.querySelector('p');
  if (title) title.textContent = 'This room isn’t here anymore.';
  if (copy) copy.textContent = message;
  dom.hostFatal.hidden = false;
}

async function createRoom() {
  state.hostId = getHostId();
  const createdAt = await backend.serverTime();

  for (let attempt = 0; attempt < 12; attempt += 1) {
    const code = generateRoomCode();
    const initialRoom = {
      createdAt,
      hostId: state.hostId,
      status: 'lobby',
      round: 1,
      playerCount: 0,
      drawn: [],
      current: null,
      timer: {
        intervalSec: DEFAULT_INTERVAL,
        nextDrawAt: null,
        pausedRemainingMs: 0,
      },
      claim: null,
      roundWinners: {},
      hostDisconnectedAt: null,
    };

    const result = await backend.createRoom(code, initialRoom);
    if (result.ok) return code;
  }

  throw new Error('Could not find an available room code.');
}

async function openExistingRoom(code) {
  state.hostId = getHostId();
  const room = await backend.get(`rooms/${code}`);

  if (!room) {
    showFatal('This room was closed or cleaned up. Head back to the lobby to make a new one.');
    return false;
  }

  if (room.hostId !== state.hostId) {
    showFatal('This browser is not the host for that room. Create a fresh room from the lobby.');
    return false;
  }

  return true;
}

function subscribeToConnection() {
  if (state.connectionUnsub) state.connectionUnsub();

  state.connectionUnsub = backend.onStatus((connected) => {
    updateConnectionPill(connected);
    if (!connected || state.closing || state.fatal || !state.roomCode) return;

    void (async () => {
      try {
        const room = await backend.get(`rooms/${state.roomCode}`);
        if (!room) {
          showFatal('This room was cleaned up while you were away. Start a new one from the lobby.');
          return;
        }
        if (room.hostId !== state.hostId) {
          showFatal('This browser is not the host for that room anymore.');
          return;
        }
        backend.registerHostPresence(state.roomCode);
      } catch {
        // The status listener will fire again after a reconnect.
      }
    })();
  });

  backend.registerHostPresence(state.roomCode);
}

function attachRoom(code) {
  state.roomCode = code;
  state.poolReady = false;
  state.pool = [];
  state.playerRenderKey = '';
  state.historyRenderKey = '';
  state.lastBallNumber = null;

  const url = new URL(window.location.href);
  if (url.searchParams.get('room') !== code) {
    url.searchParams.set('room', code);
    history.replaceState({}, '', url);
  }

  if (state.roomUnsub) state.roomUnsub();
  state.roomUnsub = backend.subscribe(`rooms/${code}`, (room) => {
    if (state.closing) return;
    if (!room) {
      showFatal('The room was closed. Head back to the lobby to start another game.');
      return;
    }
    if (room.hostId !== state.hostId) {
      showFatal('This browser is not the host for that room anymore.');
      return;
    }
    handleRoomSnapshot(room);
  });

  subscribeToConnection();
  updateJoinDetails();
}

function handleRoomSnapshot(room) {
  state.room = room;
  state.lastRoom = room;

  const drawn = new Set(Array.isArray(room.drawn) ? room.drawn : []);
  if (!state.poolReady) {
    state.pool = shuffle(ALL_NUMBERS.filter((number) => !drawn.has(number)));
    state.poolReady = true;
  } else {
    state.pool = state.pool.filter((number) => !drawn.has(number));
  }

  render();
  scheduleAutoDraw();
  void maybeHandleClaim(room);
}

function updateJoinDetails() {
  if (!state.roomCode) return;
  dom.roomCodeDisplay.textContent = state.roomCode;
  dom.joinCode.textContent = state.roomCode;
  dom.joinCode.setAttribute('aria-label', `Room code ${state.roomCode}`);

  if (state.joinRenderedFor === state.roomCode) return;
  state.joinRenderedFor = state.roomCode;
  const joinUrl = buildJoinUrl(state.roomCode);
  dom.joinUrlDisplay.textContent = joinUrl;
  dom.copyJoinBtn.dataset.url = joinUrl;
  renderQr(joinUrl);
}

async function renderQr(joinUrl) {
  const token = ++state.qrToken;
  dom.roomQr.classList.remove('is-ready');
  dom.qrLoading.hidden = false;
  dom.qrLoading.textContent = 'Making the magic square…';

  try {
    const dataUrl = await QRCode.toDataURL(joinUrl, {
      width: 384,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#171a3a', light: '#fffdf8' },
    });
    if (token !== state.qrToken) return;
    dom.roomQr.onload = () => {
      if (token !== state.qrToken) return;
      dom.roomQr.classList.add('is-ready');
      dom.qrLoading.hidden = true;
    };
    dom.roomQr.src = dataUrl;
  } catch {
    if (token !== state.qrToken) return;
    dom.qrLoading.textContent = 'QR unavailable — share the link below.';
  }
}

function render() {
  const room = state.room;
  if (!room) return;
  updateJoinDetails();
  renderRound(room);
  renderPlayers(room);
  renderBoard(room);
  renderCurrentBall(room);
  renderHistory(room);
  renderControls(room);
  renderOverlay(room);
  updateCountdown();
}

function renderRound(room) {
  const meta = getRoundMeta(room.round);
  const status = room.status;
  const stateLabels = {
    lobby: 'Lobby',
    playing: 'Playing',
    paused: 'Paused',
    roundOver: 'Round over',
    finished: 'Finished',
  };

  dom.gameStatePill.textContent = stateLabels[status] ?? 'Lobby';
  dom.gameStatePill.dataset.state = status;

  if (status === 'lobby') {
    dom.roundKicker.textContent = 'Waiting room';
    dom.roundName.textContent = 'Set the scene';
    dom.roundDescription.textContent =
      room.playerCount > 0
        ? `${room.playerCount} ${room.playerCount === 1 ? 'player is' : 'players are'} in. Start when everyone has a card.`
        : 'Share the room code and start when your players are ready.';
    return;
  }

  if (status === 'paused') {
    dom.roundKicker.textContent = `${meta.kicker} · Paused`;
    dom.roundName.textContent = meta.name;
    dom.roundDescription.textContent = `Game paused. ${meta.description}`;
    return;
  }

  if (status === 'roundOver') {
    const winner = room.roundWinners?.[room.round];
    dom.roundKicker.textContent = 'Round complete';
    dom.roundName.textContent = meta.name;
    dom.roundDescription.textContent = winner
      ? `${winner.name} called BINGO! Start the next round when you’re ready.`
      : 'Checking the winning card against the called numbers…';
    return;
  }

  if (status === 'finished') {
    dom.roundKicker.textContent = 'Final scores';
    dom.roundName.textContent = 'That’s a wrap';
    dom.roundDescription.textContent = 'All three rounds are in the books. What a night.';
    return;
  }

  dom.roundKicker.textContent = meta.kicker;
  dom.roundName.textContent = meta.name;
  dom.roundDescription.textContent = meta.description;
}

function renderPlayers(room) {
  const players = Object.entries(room.players ?? {}).sort(
    ([, a], [, b]) => Number(a.joinedAt ?? 0) - Number(b.joinedAt ?? 0),
  );
  const count = Number(room.playerCount ?? players.length ?? 0);
  dom.playerCountDisplay.textContent = String(count);
  dom.playerTotal.textContent = `${count} / ${MAX_PLAYERS}`;

  const renderKey = `${count}|${players.map(([id, player]) => `${id}:${player.name}`).join('|')}`;
  if (renderKey === state.playerRenderKey) return;
  state.playerRenderKey = renderKey;

  dom.playerList.replaceChildren();
  if (players.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-note';
    empty.textContent = 'Invite the group. Their names will pop up here.';
    dom.playerList.append(empty);
    return;
  }

  players.forEach(([id, player], index) => {
    const row = document.createElement('div');
    row.className = 'player-row';

    const avatar = document.createElement('span');
    avatar.className = 'player-avatar';
    avatar.style.setProperty('--avatar-color', AVATAR_COLORS[index % AVATAR_COLORS.length]);
    avatar.textContent = getPlayerInitial(player.name);
    avatar.setAttribute('aria-hidden', 'true');

    const name = document.createElement('span');
    name.className = 'player-name';
    name.textContent = normalizeName(player.name) || 'Player';

    const ready = document.createElement('span');
    ready.className = 'player-ready';
    ready.textContent = 'Ready';
    ready.title = id;

    row.append(avatar, name, ready);
    dom.playerList.append(row);
  });
}

function renderBoard(room) {
  const drawn = new Set(Array.isArray(room.drawn) ? room.drawn : []);
  state.boardCells.forEach((cell, number) => {
    const called = drawn.has(number);
    cell.classList.toggle('is-called', called);
    cell.setAttribute('aria-label', `${numberToLetter(number)} ${number}${called ? ', called' : ''}`);
  });
}

function renderCurrentBall(room) {
  const current = room.current;
  const hasBall = Boolean(
    current && Number.isInteger(current.number) && Number.isInteger(room.drawn?.length),
  );

  if (!hasBall) {
    dom.currentBall.classList.add('is-empty');
    dom.currentBall.classList.remove('is-popping');
    dom.currentBall.removeAttribute('data-letter');
    dom.currentLetter.textContent = '–';
    dom.currentNumber.textContent = '--';
    dom.currentBallNote.textContent =
      room.status === 'lobby'
        ? 'The first ball is waiting for its cue.'
        : 'No ball has been called yet.';
    state.lastBallNumber = null;
    return;
  }

  const letter = current.letter || numberToLetter(current.number);
  dom.currentBall.classList.remove('is-empty');
  dom.currentBall.dataset.letter = letter;
  dom.currentLetter.textContent = letter;
  dom.currentNumber.textContent = String(current.number);

  if (state.lastBallNumber !== current.number) {
    state.lastBallNumber = current.number;
    dom.currentBall.classList.remove('is-popping');
    void dom.currentBall.offsetWidth;
    dom.currentBall.classList.add('is-popping');
  }

  const ballNumber = Array.isArray(room.drawn) ? room.drawn.length : 0;
  const suffix =
    room.status === 'finished'
      ? 'Final call.'
      : room.status === 'roundOver'
        ? 'The round is in the books.'
        : `${ballNumber} of 75 called.`;
  dom.currentBallNote.textContent = `${formatBall(current.number)} · ${suffix}`;
}

function renderHistory(room) {
  const drawn = Array.isArray(room.drawn) ? room.drawn : [];
  const renderKey = drawn.join(',');
  if (renderKey === state.historyRenderKey) {
    dom.historyCount.textContent = `${drawn.length} called`;
    return;
  }
  state.historyRenderKey = renderKey;
  dom.historyCount.textContent = `${drawn.length} called`;
  dom.historyList.replaceChildren();

  if (drawn.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-note';
    empty.textContent = 'No numbers called yet.';
    dom.historyList.append(empty);
    return;
  }

  drawn
    .slice(-10)
    .reverse()
    .forEach((number) => {
      const ball = document.createElement('span');
      ball.className = 'history-ball';
      ball.dataset.letter = numberToLetter(number);
      ball.setAttribute('aria-label', formatBall(number));

      const letter = document.createElement('small');
      letter.textContent = numberToLetter(number);
      ball.append(letter, document.createTextNode(String(number)));
      dom.historyList.append(ball);
    });
}

function renderControls(room) {
  const status = room.status;
  const roundWinners = room.roundWinners ?? {};
  const canStartNext =
    status === 'roundOver' && Number(room.round) < 3 && Boolean(roundWinners[room.round]);

  dom.startGameBtn.hidden = status !== 'lobby';
  dom.nextRoundBtn.hidden = !canStartNext;
  if (canStartNext) {
    dom.nextRoundBtn.textContent = `Start ${getRoundMeta(Number(room.round) + 1).name}`;
  }

  const noBalls = state.pool.length === 0;
  dom.drawBtn.disabled = status !== 'playing' || noBalls || state.drawInFlight;
  dom.pauseBtn.disabled = status !== 'playing' && status !== 'paused';
  dom.pauseBtn.textContent = status === 'paused' ? 'Resume' : 'Pause';

  const serverInterval = clampInterval(room.timer?.intervalSec ?? DEFAULT_INTERVAL);
  if (document.activeElement !== dom.intervalRange) {
    dom.intervalRange.value = String(serverInterval);
  }
  dom.intervalValue.textContent = `${clampInterval(dom.intervalRange.value)}s`;
  dom.intervalRange.disabled = status === 'finished' || state.fatal;

  if (status === 'lobby') {
    dom.controlHint.textContent = 'Players can join while the room is in the lobby.';
  } else if (status === 'paused') {
    dom.controlHint.textContent = 'Everything is frozen. Resume to restart the draw clock.';
  } else if (status === 'roundOver') {
    dom.controlHint.textContent = canStartNext
      ? 'The winner is locked in. Start the next round when the room is ready.'
      : 'Checking the winning claim…';
  } else if (status === 'finished') {
    dom.controlHint.textContent = 'Final scores are in. Close the room when you’re done.';
  } else if (noBalls) {
    dom.controlHint.textContent = 'All 75 balls have been called.';
  } else if (typeof room.timer?.nextDrawAt === 'number') {
    dom.controlHint.textContent =
      'Auto-draw is live. Press Draw to call one now and restart the clock.';
  } else {
    dom.controlHint.textContent =
      'Press Draw to start the first ball and begin the auto-draw countdown.';
  }
}

function makeSummaryRows(roundWinners) {
  const rows = getWinnersByRound(roundWinners);
  return rows.map(({ roundName, winner }) => {
    const row = document.createElement('div');
    row.className = 'summary-row';
    if (!winner?.name) row.classList.add('is-empty');

    const label = document.createElement('span');
    label.className = 'summary-round';
    label.textContent = roundName;

    const name = document.createElement('span');
    name.className = 'summary-name';
    name.textContent = winner?.name ?? '—';

    row.append(label, name);
    return row;
  });
}

function renderOverlay(room) {
  const status = room.status;
  const meta = getRoundMeta(room.round);
  const winner = room.roundWinners?.[room.round];
  const nextMeta = Number(room.round) < 3 ? getRoundMeta(Number(room.round) + 1) : null;

  if (status === 'finished') {
    dom.winnerOverlay.hidden = false;
    dom.overlayEyebrow.textContent = 'Final scores';
    dom.overlayTitle.textContent = 'That’s a wrap!';
    dom.overlayMessage.textContent = 'Three rounds, one unforgettable night. Here’s who took each crown.';
    dom.summaryList.replaceChildren(...makeSummaryRows(room.roundWinners));
    dom.summaryList.hidden = false;
    dom.overlayNextBtn.hidden = true;
    dom.overlayCloseBtn.hidden = false;
    return;
  }

  if (status === 'roundOver') {
    if (winner) {
      dom.winnerOverlay.hidden = false;
      dom.overlayEyebrow.textContent = `${meta.name} winner`;
      dom.overlayTitle.textContent = `${winner.name} got ${meta.name}!`;
      dom.overlayMessage.textContent =
        meta.round === 1
          ? 'One line down, one round in the books. Cards and calls carry into DOUBLE.'
          : 'Two lines, one winner. BLACKOUT is next — every space on the card.';
      dom.summaryList.hidden = true;
      dom.summaryList.replaceChildren();
      dom.overlayNextBtn.hidden = !nextMeta;
      if (nextMeta) dom.overlayNextBtn.textContent = `Start ${nextMeta.name}`;
      dom.overlayCloseBtn.hidden = true;
      return;
    }

    if (room.claim) {
      dom.winnerOverlay.hidden = false;
      dom.overlayEyebrow.textContent = 'Checking bingo';
      dom.overlayTitle.textContent = `${room.claim.name} called BINGO…`;
      dom.overlayMessage.textContent = 'Verifying every mark against the called numbers.';
      dom.summaryList.hidden = true;
      dom.summaryList.replaceChildren();
      dom.overlayNextBtn.hidden = true;
      dom.overlayCloseBtn.hidden = true;
      return;
    }
  }

  dom.winnerOverlay.hidden = true;
  dom.summaryList.replaceChildren();
  dom.summaryList.hidden = true;
  dom.overlayNextBtn.hidden = true;
  dom.overlayCloseBtn.hidden = true;
}

function updateCountdown() {
  const room = state.room;
  if (!room) return;

  dom.countdownCard.classList.remove('is-live', 'is-paused');
  const status = room.status;

  if (status === 'playing') {
    const nextDrawAt = Number(room.timer?.nextDrawAt);
    if (Number.isFinite(nextDrawAt) && nextDrawAt > 0) {
      const seconds = Math.max(0, Math.ceil((nextDrawAt - Date.now()) / 1000));
      dom.countdownCaption.textContent = 'Next draw';
      dom.countdownValue.textContent = seconds > 0 ? `${seconds}s` : 'Now';
      dom.countdownCard.classList.add('is-live');
    } else {
      dom.countdownCaption.textContent = 'Draw to start';
      dom.countdownValue.textContent = '—';
    }
    return;
  }

  if (status === 'paused') {
    const remaining = Number(room.timer?.pausedRemainingMs);
    dom.countdownCaption.textContent = 'Paused';
    dom.countdownValue.textContent =
      Number.isFinite(remaining) && remaining > 0
        ? `${Math.max(1, Math.ceil(remaining / 1000))}s`
        : 'Frozen';
    dom.countdownCard.classList.add('is-paused');
    return;
  }

  if (status === 'roundOver') {
    dom.countdownCaption.textContent = 'Round over';
    dom.countdownValue.textContent = '★';
    return;
  }

  if (status === 'finished') {
    dom.countdownCaption.textContent = 'Game over';
    dom.countdownValue.textContent = '—';
    return;
  }

  dom.countdownCaption.textContent = 'Next draw';
  dom.countdownValue.textContent = '—';
}

function scheduleAutoDraw() {
  clearTimeout(state.autoTimer);
  state.autoTimer = null;

  const room = state.room;
  if (!room || room.status !== 'playing' || state.closing || state.fatal) return;
  if (room.claim) return;
  if (state.pool.length === 0) return;

  const nextDrawAt = Number(room.timer?.nextDrawAt);
  if (!Number.isFinite(nextDrawAt) || nextDrawAt <= 0) return;

  const delay = Math.max(0, nextDrawAt - Date.now());
  state.autoTimer = setTimeout(() => {
    state.autoTimer = null;
    void drawBall('auto');
  }, delay);
}

async function drawBall(source = 'manual') {
  if (state.drawInFlight || state.closing || state.fatal) return;

  const room = state.room;
  if (!room || room.status !== 'playing') return;

  if (state.pool.length === 0) {
    if (source === 'manual') showToast('Every ball has already been called.', 'info');
    clearTimeout(state.autoTimer);
    state.autoTimer = null;
    return;
  }

  state.drawInFlight = true;
  clearTimeout(state.autoTimer);
  state.autoTimer = null;
  renderControls(room);

  try {
    const chosen = state.pool[0] ?? null;
    if (!chosen) return;

    const intervalSec = clampInterval(
      state.room?.timer?.intervalSec ?? room.timer?.intervalSec ?? DEFAULT_INTERVAL,
    );
    const result = await backend.drawBall(state.roomCode, chosen, intervalSec);

    if (result.ok) {
      state.pool = state.pool.filter((number) => number !== chosen);
    } else {
      if (result.error === 'drawn') {
        state.pool = state.pool.filter((number) => number !== chosen);
      }
      if (source === 'manual') {
        const latest = state.room;
        if (latest?.status === 'playing' && !latest.claim) {
          showToast('The ball couldn’t be drawn. Try again.', 'error');
        }
      }
    }
  } catch {
    showToast('Could not draw a ball. Check the connection and try again.', 'error');
  } finally {
    state.drawInFlight = false;
    renderControls(state.room ?? room);
    scheduleAutoDraw();
  }
}

async function startGame() {
  const room = state.room;
  if (!room || room.status !== 'lobby' || state.closing) return;

  try {
    const result = await backend.startGame(state.roomCode);

    if (result.ok) {
      showToast('The room is live. Press Draw when you’re ready for the first ball.', 'success');
    }
  } catch {
    showToast('Could not start the game. Check the connection and try again.', 'error');
  }
}

async function startNextRound() {
  const room = state.room;
  if (!room || room.status !== 'roundOver' || Number(room.round) >= ROUNDS.length) return;
  if (!room.roundWinners?.[room.round]) {
    showToast('The winning card is still being checked.', 'info');
    return;
  }

  try {
    const result = await backend.startNextRound(state.roomCode);

    if (result.ok) {
      state.handledClaimKey = null;
      const nextMeta = getRoundMeta(Number(result.round ?? room.round + 1));
      showToast(`Round ${nextMeta.round} — ${nextMeta.name} is live.`, 'success');
    }
  } catch {
    showToast('Could not start the next round. Check the connection and try again.', 'error');
  }
}

async function togglePause() {
  const room = state.room;
  if (!room || (room.status !== 'playing' && room.status !== 'paused') || state.closing) return;

  const wasPlaying = room.status === 'playing';
  if (wasPlaying) {
    clearTimeout(state.autoTimer);
    state.autoTimer = null;
  }

  try {
    const result = await backend.setPaused(state.roomCode, wasPlaying);

    if (!result.ok) {
      showToast('The game changed before that could happen. Try again.', 'info');
    }
  } catch {
    showToast('Could not update the pause state. Check the connection.', 'error');
  } finally {
    scheduleAutoDraw();
  }
}

async function updateIntervalSetting(value) {
  const intervalSec = clampInterval(value);
  dom.intervalValue.textContent = `${intervalSec}s`;
  dom.intervalRange.value = String(intervalSec);

  const room = state.room;
  if (!room || !state.roomCode || state.fatal) return;
  if (clampInterval(room.timer?.intervalSec ?? DEFAULT_INTERVAL) === intervalSec) return;

  try {
    await backend.setInterval(state.roomCode, intervalSec);
  } catch {
    showToast('Could not update the auto-draw interval.', 'error');
  }
}

async function copyJoinLink() {
  const joinUrl = dom.copyJoinBtn.dataset.url || (state.roomCode ? buildJoinUrl(state.roomCode) : '');
  if (!joinUrl) return;

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(joinUrl);
    } else {
      const helper = document.createElement('textarea');
      helper.value = joinUrl;
      helper.setAttribute('readonly', '');
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.append(helper);
      helper.select();
      document.execCommand('copy');
      helper.remove();
    }
    showToast('Join link copied.', 'success');
  } catch {
    showToast('Could not copy automatically. Select the link above instead.', 'error');
  }
}

function claimKey(claim) {
  return getClaimKey(claim);
}

async function maybeHandleClaim(room) {
  const claim = room?.claim;
  if (!claim) {
    state.handledClaimKey = null;
    return;
  }
  if (room.roundWinners?.[room.round]) return;
  if (state.validatingClaim) return;

  const key = claimKey(claim);
  if (!key || state.handledClaimKey === key) return;

  state.handledClaimKey = key;
  state.validatingClaim = true;

  try {
    await resolveClaim(key);
  } catch {
    state.handledClaimKey = null;
    showToast('Could not verify that BINGO. The host will try again.', 'error');
  } finally {
    state.validatingClaim = false;
  }
}

async function resolveClaim(key) {
  const room = await backend.get(`rooms/${state.roomCode}`);
  if (!room || state.closing) return;

  const claim = room.claim;
  if (!claim || claimKey(claim) !== key) return;
  if (room.roundWinners?.[room.round]) return;

  if (room.status === 'paused') {
    await backend.clearClaim(state.roomCode, key);
    showToast('A BINGO arrived while the game was paused and was cleared.', 'info');
    return;
  }

  if (Number(claim.round) !== Number(room.round)) {
    await rejectClaim(room, 'That claim was for a different round.');
    return;
  }

  if (room.status !== 'playing' && room.status !== 'roundOver') return;

  const player = room.players?.[claim.playerId];
  if (!player) {
    await rejectClaim(room, 'That player is no longer in the room.');
    return;
  }

  const validation = validateClaim({
    card: player.card,
    marks: player.marks,
    drawn: room.drawn,
    round: room.round,
  });

  if (!validation.valid) {
    await rejectClaim(room, validation.reason || 'That BINGO was not valid.');
    return;
  }

  const result = await backend.finalizeClaim(state.roomCode, key);

  if (!result.ok) {
    showToast('The claim changed before it could be finalised.', 'info');
  }
}

async function rejectClaim(room, reason) {
  const intervalSec = clampInterval(room.timer?.intervalSec ?? DEFAULT_INTERVAL);
  const wasPaused = room.status === 'paused';

  if (wasPaused) {
    await backend.clearClaim(state.roomCode, claimKey(room.claim));
  } else {
    await backend.rejectClaim(state.roomCode, claimKey(room.claim), intervalSec);
  }
  state.handledClaimKey = null;
  showToast(`${reason} The round continues.`, 'error');
}

async function closeRoom() {
  if (state.closing) return;
  state.closing = true;
  stopTimers();
  dom.winnerOverlay.hidden = true;

  detachRoomListeners();

  try {
    await backend.closeRoom(state.roomCode);
  } catch {
    // Removing locally still lets the host leave cleanly; the server cleans up on disconnect.
  }

  window.location.replace('/');
}

function bindEvents() {
  dom.startGameBtn.addEventListener('click', () => {
    void startGame();
  });
  dom.nextRoundBtn.addEventListener('click', () => {
    void startNextRound();
  });
  dom.overlayNextBtn.addEventListener('click', () => {
    void startNextRound();
  });
  dom.drawBtn.addEventListener('click', () => {
    void drawBall('manual');
  });
  dom.pauseBtn.addEventListener('click', () => {
    void togglePause();
  });
  dom.intervalRange.addEventListener('input', () => {
    dom.intervalValue.textContent = `${clampInterval(dom.intervalRange.value)}s`;
  });
  dom.intervalRange.addEventListener('change', () => {
    void updateIntervalSetting(dom.intervalRange.value);
  });
  dom.copyJoinBtn.addEventListener('click', () => {
    void copyJoinLink();
  });
  dom.closeRoomBtn.addEventListener('click', () => {
    void closeRoom();
  });
  dom.overlayCloseBtn.addEventListener('click', () => {
    void closeRoom();
  });
}

async function init() {
  state.hostId = getHostId();
  state.countdownTimer = setInterval(updateCountdown, 250);
  setupBoard();
  showLanWarning();
  bindEvents();

  try {
    backend = await getBackend();
    const requestedCode = normalizeRoomCode(new URLSearchParams(window.location.search).get('room'));
    if (requestedCode.length === 5) {
      const canAttach = await openExistingRoom(requestedCode);
      if (!canAttach) return;
      attachRoom(requestedCode);
      return;
    }

    const code = await createRoom();
    attachRoom(code);
  } catch {
    showFatal('The room could not be opened. Check that `npm run dev` is running and reload.');
  }
}

window.addEventListener('beforeunload', () => {
  stopTimers();
  detachRoomListeners();
});

void init();


