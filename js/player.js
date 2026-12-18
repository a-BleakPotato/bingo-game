import { getBackend } from "./backend/index.js";
import { getElapsedMs, formatElapsed } from "./elapsed.js";
import { requestFullscreenSafe, setupFullscreenToggle } from "./fullscreen.js";
import { createAudioManager } from "./audio.js";
import { createConfirmModal } from "./modal.js";
import {
    announcementText,
    collectNewWinAnnouncements,
    logAnnouncerDecision,
    sanitizeSpeechName,
    winAnnouncementText,
} from "./announcer.js";
import { INACTIVITY_PROMPT_MS, INACTIVITY_REMOVE_MS } from "./limits.js";
import {
    COLUMNS,
    FREE_INDEX,
    formatBall,
    generateCard,
    getModeMeta,
    getRoundMeta,
    getRoundName,
    getRoundWinners,
    getWinnersByRound,
    isSingleRoundMode,
    isValidPlayerName,
    normalizeMode,
    normalizeName,
    normalizePattern,
    normalizeRoomCode,
    numberToLetter,
    validateClaim,
} from "./game-logic.js";

const PLAYER_ID_KEY = "bingoNight.playerId";
const HOST_LEFT_MESSAGE = "Host left, room closed.";
const ROOM_CLOSED_MESSAGE = "Room closed.";
const FLASH_KEY = "bingoNight.flash";

const $ = (id) => document.getElementById(id);

const dom = {
    codeScreen: $("codeScreen"),
    codeForm: $("codeForm"),
    joinCodeInput: $("joinCodeInput"),
    codeError: $("codeError"),
    nameScreen: $("nameScreen"),
    nameForm: $("nameForm"),
    playerNameInput: $("playerNameInput"),
    nameCounter: $("nameCounter"),
    nameError: $("nameError"),
    joinedRoomLabel: $("joinedRoomLabel"),
    joinRoomBtn: $("joinRoomBtn"),
    changeRoomBtn: $("changeRoomBtn"),
    waitlistScreen: $("waitlistScreen"),
    waitlistRoomLabel: $("waitlistRoomLabel"),
    waitlistPosition: $("waitlistPosition"),
    waitlistNote: $("waitlistNote"),
    leaveWaitlistBtn: $("leaveWaitlistBtn"),
    playerSettingsBtn: $("playerSettingsBtn"),
    playerSettingsSheet: $("playerSettingsSheet"),
    playerSettingsPanel: $("playerSettingsPanel"),
    playerSettingsCloseBtn: $("playerSettingsCloseBtn"),
    muteSoundsToggle: $("muteSoundsToggle"),
    muteMusicToggle: $("muteMusicToggle"),
    settingsLeaveBtn: $("settingsLeaveBtn"),
    soundHint: $("soundHint"),
    soundHintBtn: $("soundHintBtn"),
    soundHintDismissBtn: $("soundHintDismissBtn"),
    inactivityOverlay: $("inactivityOverlay"),
    inactivityCountdown: $("inactivityCountdown"),
    inactivityStayBtn: $("inactivityStayBtn"),
    playerTopNotice: $("playerTopNotice"),
    playerTopNoticeText: $("playerTopNoticeText"),
    rerollCardBtn: $("rerollCardBtn"),
    gameScreen: $("gameScreen"),
    playerDrawHeader: $("playerDrawHeader"),
    playerElapsed: $("playerElapsed"),
    drawCurrentBall: $("drawCurrentBall"),
    drawCurrentLetter: $("drawCurrentLetter"),
    drawCurrentNumber: $("drawCurrentNumber"),
    drawHistory: $("drawHistory"),
    drawWaiting: $("drawWaiting"),
    boardSheetOpenBtn: $("boardSheetOpenBtn"),
    boardSheet: $("boardSheet"),
    boardSheetPanel: $("boardSheetPanel"),
    boardSheetHandle: $("boardSheetHandle"),
    boardSheetCloseBtn: $("boardSheetCloseBtn"),
    boardSheetGrid: $("boardSheetGrid"),
    boardSheetFoot: $("boardSheetFoot"),
    roundLabel: $("roundLabel"),
    drawCountdown: $("drawCountdown"),
    playerPatternPreview: $("playerPatternPreview"),
    playerPatternGrid: $("playerPatternGrid"),
    bingoCard: $("bingoCard"),
    playerCardWrap: $("playerCardWrap"),
    bingoDock: $("bingoDock"),
    bingoBtn: $("bingoBtn"),
    bingoBtnLabel: $("bingoBtnLabel"),
    bingoHint: $("bingoHint"),
    freezeOverlay: $("freezeOverlay"),
    freezeEyebrow: $("freezeEyebrow"),
    freezeIcon: $("freezeIcon"),
    freezeTitle: $("freezeTitle"),
    freezeMessage: $("freezeMessage"),
    playerSummary: $("playerSummary"),
    playerFinishPattern: $("playerFinishPattern"),
    playerFinishPatternGrid: $("playerFinishPatternGrid"),
    playerWaitingNote: $("playerWaitingNote"),
    closedScreen: $("closedScreen"),
    closedTitle: $("closedTitle"),
    closedMessage: $("closedMessage"),
    playerToast: $("playerToast"),
    playerLive: $("playerLive"),
    connectionPill: $("connectionPill"),
};

const codeSubmitButton = dom.codeForm.querySelector('button[type="submit"]');

const state = {
    playerId: null,
    roomCode: null,
    room: null,
    lastRoom: null,
    roomUnsub: null,
    connectionUnsub: null,
    everConnected: false,
    wasDisconnected: false,
    joined: false,
    resolvingRoom: false,
    joining: false,
    claiming: false,
    bingoClaimedKey: "",
    hostCleanupTimer: null,
    toastTimer: null,
    queuedToast: null,
    newCardNoticeTimer: null,
    topNoticeTimer: null,
    renderedCardKey: "",
    screen: "code",
    cleanupReason: null,
    freezeMode: null,
    lastRoundKey: "",
    drawHistoryKey: "",
    pausedNoticeKey: "",
    newCardNoticeKey: "",
    lastAnnouncedBingoKey: "",
    lastRoomStatus: "",
    topNoticeKey: "",
    pauseToastKey: "",
    claimWindowToastKey: "",
    waitlisted: false,
    waitlistPosition: 0,
    boardSheetOpen: false,
    boardSheetCells: new Map(),
    boardSheetKey: "",
    boardSheetPreviousFocus: null,
    serverOffset: 0,
    clockSyncedAt: 0,
    elapsedText: "",
    fullscreenButton: null,

    // settings / audio / speech
    audio: null,
    confirmModal: null,
    settingsSheetOpen: false,
    settingsSheetPreviousFocus: null,
    soundHintDismissed: false,
    speechUnlocked: false,
    speechActive: false,
    speechActivePriority: 0,
    speechPrimedForRestore: false,
    lastSpokenDrawKey: "",
    winSpeechTracker: { primed: false, seen: new Set() },
    announcerRoomConfig: null,

    // inactivity
    inactivityPromptShownAt: 0,
    inactivityTickTimer: null,
    inactivityCountdownTimer: null,
    inactivityRemoving: false,

    inactivityModalOpen: false,
    inactivityRemoveTimer: null,
    inactivityListenersBound: false,
    inactivityTick: null,
    restoredSession: false,

    playerLastClaimNote: null,
};

function makeId() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return `player-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function getPlayerId() {
    // Firebase Auth owns the identity there, so the anonymous uid must be the
    // player key; RTDB rules only let that uid write its own player record.
    if (backend?.userId) return backend.userId;
    try {
        let id = localStorage.getItem(PLAYER_ID_KEY);
        if (!id) {
            id = makeId();
            localStorage.setItem(PLAYER_ID_KEY, id);
        }
        return id;
    } catch {
        return makeId();
    }
}

let backend = null;

const REMOVAL_MARKER_KEY = "bingoNight.removedSession";

function clearRemovalMarker() {
    try {
        localStorage.removeItem(REMOVAL_MARKER_KEY);
    } catch {}
}

function removalMessage(reason) {
    switch (reason) {
        case "inactive":
            return "You were removed from the room due to inactivity.";
        case "left":
            return "You left the room.";
        case "host":
            return "The host removed you from the room.";
        default:
            return "You were removed from this room.";
    }
}

function serverNow() {
    return Date.now() + state.serverOffset;
}

function winnerNames(winners) {
    return (winners || [])
        .map((winner) => winner?.name)
        .filter(Boolean);
}

async function syncServerClock() {
    if (!backend?.serverTime) return;
    const sentAt = Date.now();
    try {
        const value = await backend.serverTime();
        const receivedAt = Date.now();
        const offset =
            Number(value) + Math.round((receivedAt - sentAt) / 2) - receivedAt;
        if (Number.isFinite(offset)) {
            state.serverOffset = offset;
            state.clockSyncedAt = receivedAt;
        }
    } catch {
        // Keep the last offset; the backend still owns the timestamps.
    }
}

function waitlistPositionFor(waitlist, playerId) {
    const entries = Object.entries(waitlist ?? {})
        .filter(([, entry]) => entry && typeof entry === "object")
        .sort(
            ([aId, a], [bId, b]) =>
                Number(a.joinedAt ?? 0) - Number(b.joinedAt ?? 0) ||
                String(aId).localeCompare(String(bId)),
        );
    const index = entries.findIndex(([id]) => id === playerId);
    return index < 0 ? 0 : index + 1;
}

function showToast(message, tone = "info", durationMs = 3400, opts = {}) {
    // While a BINGO claim window is open, keep its countdown toast on screen;
    // other toasts wait until the window closes.
    if (state.claimWindowToastKey && !opts.claimToast) {
        state.queuedToast = { message, tone, durationMs };
        return;
    }
    clearTimeout(state.toastTimer);
    dom.playerToast.textContent = message;
    dom.playerToast.dataset.tone = tone;
    dom.playerToast.classList.add("is-visible");
    if (opts.sticky) {
        state.toastTimer = null;
        return;
    }
    state.toastTimer = setTimeout(() => {
        dom.playerToast.classList.remove("is-visible");
    }, Math.max(0, Number(durationMs) || 0));
}

function flushQueuedToast() {
    const queued = state.queuedToast;
    state.queuedToast = null;
    if (!queued) return;
    window.setTimeout(() => {
        showToast(queued.message, queued.tone, queued.durationMs);
    }, 220);
}

function hideToast() {
    clearTimeout(state.toastTimer);
    state.toastTimer = null;
    dom.playerToast?.classList.remove("is-visible");
}

function setInlineError(element, message) {
    if (!message) {
        element.textContent = "";
        element.hidden = true;
        return;
    }
    element.textContent = message;
    element.hidden = false;
}

function updateLeaveButton() {
    if (!dom.playerSettingsBtn) return;
    // Show settings while in/joining a room, but hide it when a round/game
    // winner overlay is showing.
    const show =
        (state.screen === "name" ||
            state.screen === "waitlist" ||
            state.screen === "game" ||
            state.joined ||
            state.waitlisted) &&
        state.freezeMode !== "roundOver" &&
        state.freezeMode !== "finished";
    dom.playerSettingsBtn.hidden = !show;
    dom.playerSettingsBtn.style.display = show ? "inline-grid" : "none";
    dom.playerSettingsBtn.setAttribute(
        "aria-expanded",
        String(dom.playerSettingsSheet?.hidden === false),
    );
}

function hideAllScreens() {
    dom.codeScreen.hidden = true;
    dom.nameScreen.hidden = true;
    dom.waitlistScreen.hidden = true;
    dom.gameScreen.hidden = true;
    dom.closedScreen.hidden = true;
}

function hideFreeze() {
    state.freezeMode = null;
    dom.freezeOverlay.hidden = true;
    dom.playerSummary.hidden = true;
    dom.playerSummary.replaceChildren();
    dom.playerFinishPattern.hidden = true;
    dom.playerFinishPatternGrid.replaceChildren();
    dom.playerWaitingNote.hidden = true;
    updateLeaveButton();
}

function resetDrawHeader() {
    if (dom.drawCurrentLetter) dom.drawCurrentLetter.textContent = "?";
    if (dom.drawCurrentNumber) dom.drawCurrentNumber.textContent = "--";
    if (dom.drawCurrentBall) dom.drawCurrentBall.classList.remove("is-fresh");
    if (dom.drawHistory) dom.drawHistory.replaceChildren();
    if (dom.drawWaiting) dom.drawWaiting.hidden = false;
}

function renderMiniPattern(container, pattern) {
    if (!container) return;
    const selected = new Set(normalizePattern(pattern));
    container.replaceChildren();

    for (let index = 0; index < 25; index += 1) {
        const cell = document.createElement("span");
        cell.className = "mini-pattern-cell";
        if (selected.has(index)) cell.classList.add("is-on");
        if (index === FREE_INDEX) cell.classList.add("is-free");
        container.append(cell);
    }
}

function showCodeScreen({ message = "", preserveCode = true } = {}) {
    hideFreeze();
    hideAllScreens();
    state.screen = "code";
    state.joined = false;
    dom.codeScreen.hidden = false;
    dom.joinCodeInput.value = preserveCode
        ? (state.roomCode ?? dom.joinCodeInput.value ?? "")
        : "";
    setInlineError(dom.codeError, message);
    dom.joinCodeInput.disabled = false;
    codeSubmitButton.disabled = false;
    codeSubmitButton.textContent = "Find my room";
    if (dom.codeForm) dom.codeForm.hidden = false;
    const card = dom.codeScreen?.querySelector(".screen-card");
    const eyebrow = card?.querySelector(".screen-eyebrow");
    const title = card?.querySelector("h1");
    const subtitle = card?.querySelector(".screen-subtitle");
    if (eyebrow) eyebrow.textContent = "Ready when you are";
    if (title) title.textContent = "Join the room";
    if (subtitle) subtitle.textContent = "Ask the host for the five-character code on the big screen.";
    const footnote = dom.codeScreen?.querySelector(".screen-footnote");
    if (footnote) {
        footnote.hidden = false;
        footnote.textContent = "Ask the host for the room code.";
    }
    const backLink = dom.codeScreen?.querySelector('.player-back-link');
    if (backLink) backLink.textContent = "Back to landing page";
    updateLeaveButton();
}

function showJoinScreen({
    title = "Join the room",
    message = "",
    roomCode = state.roomCode ?? "-----",
    keepInput = false,
} = {}) {
    hideFreeze();
    hideAllScreens();
    state.screen = "name";
    dom.nameScreen.hidden = false;
    dom.joinedRoomLabel.textContent = roomCode;
    const titleEl = dom.nameScreen.querySelector(".card-title");
    const subtitleEl = dom.nameScreen.querySelector(".card-subtitle");
    if (titleEl) titleEl.textContent = title;
    if (subtitleEl)
        subtitleEl.textContent =
            message || "Pick a name your friends will recognise.";
    setInlineError(dom.nameError, "");
    if (!keepInput) dom.playerNameInput.value = "";
    dom.playerNameInput.disabled = false;
    dom.joinRoomBtn.disabled = false;
    dom.joinRoomBtn.textContent = "Join waitlist";
    dom.nameCounter.textContent = String(
        normalizeName(dom.playerNameInput.value).length,
    );
    window.setTimeout(
        () => dom.playerNameInput.focus({ preventScroll: true }),
        80,
    );
    updateLeaveButton();
}

function showNameScreen() {
    hideFreeze();
    hideAllScreens();
    state.screen = "name";
    dom.nameScreen.hidden = false;
    dom.joinedRoomLabel.textContent = state.roomCode ?? "-----";
    setInlineError(dom.nameError, "");
    dom.playerNameInput.disabled = false;
    dom.joinRoomBtn.disabled = false;
    dom.joinRoomBtn.textContent = "Grab my card";
    dom.nameCounter.textContent = String(
        normalizeName(dom.playerNameInput.value).length,
    );
    window.setTimeout(
        () => dom.playerNameInput.focus({ preventScroll: true }),
        80,
    );
    updateLeaveButton();
}

function showWaitlistScreen({ position = 0, note = "" } = {}) {
    hideFreeze();
    hideAllScreens();
    state.screen = "waitlist";
    state.waitlisted = true;
    state.waitlistPosition = Number(position) || state.waitlistPosition || 1;
    dom.waitlistRoomLabel.textContent = state.roomCode ?? "·····";
    dom.waitlistPosition.textContent = `#${state.waitlistPosition}`;
    dom.waitlistNote.textContent =
        note ||
        (state.room?.status === "lobby"
            ? "Keep this page open. A seat opens up as soon as someone leaves."
            : "The game is running. You’ll be seated automatically when the room returns to the lobby.");
    dom.waitlistScreen.hidden = false;
    updateLeaveButton();
}

function setupBoardSheet() {
    COLUMNS.forEach((column, columnIndex) => {
        const columnEl = document.createElement("div");
        columnEl.className = "board-sheet-column";
        columnEl.dataset.letter = column.letter;

        const label = document.createElement("span");
        label.className = "board-sheet-column-label";
        label.textContent = column.letter;

        const numbers = document.createElement("div");
        numbers.className = "board-sheet-numbers";

        for (let number = column.min; number <= column.max; number += 1) {
            const cell = document.createElement("span");
            cell.className = "board-sheet-cell";
            cell.dataset.number = String(number);
            cell.setAttribute("aria-label", `${column.letter} ${number}`);
            cell.textContent = String(number);
            numbers.append(cell);
            state.boardSheetCells.set(number, cell);
        }

        columnEl.append(label, numbers);
        dom.boardSheetGrid.append(columnEl);
    });

    dom.boardSheetOpenBtn.addEventListener("click", () => {
        recordInteraction("board-open");
        openBoardSheet();
    });
    dom.boardSheetCloseBtn.addEventListener("click", () => {
        recordInteraction("board-close");
        closeBoardSheet();
    });
    dom.boardSheetHandle.addEventListener("click", () => {
        recordInteraction("board-handle");
        closeBoardSheet();
    });
    dom.boardSheet.addEventListener("click", (event) => {
        if (event.target.hasAttribute("data-sheet-dismiss")) closeBoardSheet();
    });

    document.addEventListener("keydown", (event) => {
        if (!state.boardSheetOpen) return;
        if (event.key === "Escape") {
            event.preventDefault();
            closeBoardSheet();
            return;
        }
        if (event.key !== "Tab") return;

        const items = [
            ...dom.boardSheetPanel.querySelectorAll(
                "button, [href], [tabindex]",
            ),
        ].filter((element) => !element.disabled && !element.hidden);
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    });

    let swipeStartY = null;
    dom.boardSheetHandle.addEventListener(
        "touchstart",
        (event) => {
            swipeStartY = event.touches[0]?.clientY ?? null;
        },
        { passive: true },
    );
    dom.boardSheetHandle.addEventListener(
        "touchend",
        (event) => {
            if (swipeStartY === null) return;
            const endY = event.changedTouches[0]?.clientY ?? swipeStartY;
            if (endY - swipeStartY > 48) closeBoardSheet();
            swipeStartY = null;
        },
        { passive: true },
    );
}

function openBoardSheet() {
    if (!state.room || state.screen !== "game" || !dom.boardSheet.hidden)
        return;
    state.boardSheetPreviousFocus = document.activeElement;
    dom.boardSheet.hidden = false;
    state.boardSheetOpen = true;
    document.body.classList.add("has-modal");
    state.boardSheetKey = "";
    renderBoardSheet(state.room);
    window.setTimeout(
        () => dom.boardSheetCloseBtn.focus({ preventScroll: true }),
        30,
    );
}

function closeBoardSheet({ restoreFocus = true } = {}) {
    if (dom.boardSheet.hidden) return;
    dom.boardSheet.hidden = true;
    state.boardSheetOpen = false;
    document.body.classList.remove("has-modal");
    if (restoreFocus && state.boardSheetPreviousFocus?.isConnected) {
        state.boardSheetPreviousFocus.focus({ preventScroll: true });
    }
    state.boardSheetPreviousFocus = null;
}

function renderBoardSheet(room) {
    if (!room) return;
    const drawn = new Set(Array.isArray(room.drawn) ? room.drawn : []);
    const latest = Number.isInteger(room.current?.number)
        ? room.current.number
        : null;
    const key = `${[...drawn].sort((a, b) => a - b).join(",")}|${latest}`;
    dom.boardSheetFoot.textContent = `${drawn.size} of 75 called`;
    if (key === state.boardSheetKey) return;
    state.boardSheetKey = key;

    state.boardSheetCells.forEach((cell, number) => {
        cell.classList.toggle("is-called", drawn.has(number));
        cell.classList.toggle("is-latest", number === latest);
    });
}

function showGameScreen() {
    startInactivityWatch();
    hideFreeze();
    hideAllScreens();
    state.screen = "game";
    state.joined = true;
    dom.gameScreen.hidden = false;
    hideTopNotice();
    updateLeaveButton();
}

function showClosedScreen(message = ROOM_CLOSED_MESSAGE) {
    hideFreeze();
    hideAllScreens();
    state.screen = "closed";
    state.joined = false;
    dom.closedTitle.textContent = message;
    dom.closedMessage.textContent =
        message === HOST_LEFT_MESSAGE
            ? "The host didn’t make it back in time, so the room was cleaned up."
            : "The host closed the room. Thanks for playing!";
    dom.closedScreen.hidden = false;
    dom.playerLive.textContent = message;
    updateLeaveButton();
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
    clearTimeout(state.hostCleanupTimer);
    state.hostCleanupTimer = null;
}

function updateRoomUrl(code) {
    const url = new URL(window.location.href);
    if (url.searchParams.get("room") !== code) {
        url.searchParams.set("room", code);
        history.replaceState({}, "", url);
    }
}

function updateConnectionPill(connected) {
    if (connected) state.everConnected = true;
    if (!dom.connectionPill) return;
    dom.connectionPill.hidden = connected || !state.everConnected;
}

function connectToRoom(code) {
    detachRoomListeners();
    state.roomCode = code;
    state.cleanupReason = null;

    state.connectionUnsub = backend.onStatus((connected) => {
        const wasConnected = state.everConnected;
        updateConnectionPill(connected);
        if (connected) {
            if (state.wasDisconnected) showToast("Reconnected.", "success");
            state.wasDisconnected = false;
        } else if (wasConnected) {
            state.wasDisconnected = true;
            showToast("Connection lost. Reconnecting…", "error");
        }
    });

    state.roomUnsub = backend.subscribe(`rooms/${code}`, (room) => {
        if (!room) {
            handleRoomGone();
            return;
        }
        handleRoomSnapshot(room);
    });
}

function clearLocalRoomState(code = state.roomCode) {
    clearStoredRoomState();
    try {
        if (code) {
            localStorage.removeItem(`bingoNight.room.${code}`);
            localStorage.removeItem(`bingoNight.player.${code}`);
        }
    } catch {}
}

function clearStoredRoomState() {
    try {
        for (let index = localStorage.length - 1; index >= 0; index -= 1) {
            const key = localStorage.key(index);
            if (key && /^bingoNight\.(room|playerRoom|roomCode)/i.test(key)) {
                localStorage.removeItem(key);
            }
        }
    } catch {
        // localStorage can be unavailable in private/locked-down browsers.
    }

    const url = new URL(window.location.href);
    if (url.searchParams.has("room")) {
        url.searchParams.delete("room");
        history.replaceState({}, "", url);
    }
}

function returnToLanding(message) {
    try {
        sessionStorage.setItem(FLASH_KEY, message || ROOM_CLOSED_MESSAGE);
    } catch {
        // sessionStorage can be unavailable; the redirect still works.
    }
    detachRoomListeners();
    clearLocalRoomState(state.roomCode);
    window.location.replace("./");
}

function handleRoomGone() {
    const last = state.lastRoom;
    const wasInRoom =
        state.joined ||
        state.waitlisted ||
        state.screen === "game" ||
        state.screen === "waitlist" ||
        state.screen === "name";
    const inferred = last?.hostDisconnectedAt
        ? HOST_LEFT_MESSAGE
        : ROOM_CLOSED_MESSAGE;
    const message = state.cleanupReason || inferred;

    detachRoomListeners();
    clearLocalRoomState(state.roomCode);
    state.room = null;
    state.lastRoom = null;
    state.cleanupReason = null;
    state.joined = false;
    state.waitlisted = false;
    state.waitlistPosition = 0;
    state.card = [];
    state.marks = {};

    if (wasInRoom) {
        returnToLanding(message);
        return;
    }

    showCodeScreen({
        message:
            message === HOST_LEFT_MESSAGE
                ? HOST_LEFT_MESSAGE
                : "That room closed before you joined. Ask the host for a current code.",
    });
}

async function scheduleHostCleanup(room) {
    clearTimeout(state.hostCleanupTimer);
    state.hostCleanupTimer = null;

    const disconnectedAt = Number(room.hostDisconnectedAt);
    if (
        !state.joined ||
        !Number.isFinite(disconnectedAt) ||
        !room.hostDisconnectedAt
    ) {
        if (!room.hostDisconnectedAt) state.cleanupReason = null;
        return;
    }

    let now = Date.now();
    try {
        now = await backend.serverTime();
    } catch {
        // Fall back to the local clock; the server still enforces the grace period.
    }

    const elapsed = now - disconnectedAt;
    const delay = Math.max(0, HOST_GRACE_MS - elapsed) + 120;

    state.hostCleanupTimer = setTimeout(() => {
        void cleanupAbandonedRoom();
    }, delay);
}

async function cleanupAbandonedRoom() {
    if (!state.joined || !state.roomCode) return;

    state.cleanupReason = HOST_LEFT_MESSAGE;

    try {
        const result = await backend.cleanupAbandonedRoom(state.roomCode);
        if (!result.ok) state.cleanupReason = null;
    } catch {
        state.cleanupReason = null;
    }
}

async function resolveRoom(rawCode) {
    if (state.resolvingRoom) return;
    const code = normalizeRoomCode(rawCode);

    if (code.length !== 5) {
        showCodeScreen({
            message: "Enter the 5-character room code from the host screen.",
        });
        return;
    }

    state.resolvingRoom = true;
    state.roomCode = code;
    dom.joinCodeInput.value = code;
    setInlineError(dom.codeError, "");
    dom.joinCodeInput.disabled = true;
    codeSubmitButton.disabled = true;
    codeSubmitButton.textContent = "Checking…";

    try {
        const room = await backend.get(`rooms/${code}`);

        if (!room) {
            state.room = null;
            state.lastRoom = null;
            showCodeScreen({
                message: "Room not found. Check the code on the host screen.",
            });
            return;
        }

        const me = room.players?.[state.playerId];
        const waitlistEntry = room.waitlist?.[state.playerId];

        if (!me && room.status !== "lobby" && !waitlistEntry) {
            // Mid-game room: let the player join the waitlist (capacity enforced on submit).
            state.room = room;
            state.lastRoom = room;
            updateRoomUrl(code);
            connectToRoom(code);
            if (room.status === "finished") {
                showCodeScreen({
                    message:
                        "That game has already finished. Ask the host for a new room.",
                });
            } else {
                showJoinScreen({
                    title: "Game in progress",
                    message:
                        "This game is already running. Enter your name to join the waitlist — you’ll get a fresh card when the host starts another game (if a seat is open).",
                    roomCode: code,
                    keepInput: false,
                });
                dom.joinRoomBtn.disabled = false;
                dom.joinRoomBtn.textContent = "Join waitlist";
                dom.playerNameInput.disabled = false;
            }
            return;
        }

        updateRoomUrl(code);
        state.room = room;
        state.lastRoom = room;
        state.joined = Boolean(me);

        connectToRoom(code);
        handleRoomSnapshot(room);
    } catch {
        showCodeScreen({
            message:
                "Could not reach the room. Check the Wi-Fi connection and try again.",
        });
    } finally {
        state.resolvingRoom = false;
        dom.joinCodeInput.disabled = false;
        codeSubmitButton.disabled = false;
        codeSubmitButton.textContent = "Find my room";
    }
}

function handleRoomSnapshot(room) {
    const prevStatus = state.room?.status ?? state.lastRoomStatus ?? "";
    state.room = room;
    state.lastRoom = room;
    // Match the host's announcer voice/rate as closely as this device allows.
    state.announcerRoomConfig =
        room?.announcer && typeof room.announcer === "object"
            ? room.announcer
            : null;
    const status = room?.status ?? "";
    if (status === "roundOver" && prevStatus !== "roundOver") {
        // Fallback trigger in case freeze rendering is skipped by UI state.
        const winner = room.roundWinners?.[room.round];
        const claim = room.claim;
        const bingoKey = `${room.roomCode || state.roomCode || ""}:${status}:${room.round}:${winner?.name || claim?.name || ""}:${winner?.calledAt || claim?.claimedAt || ""}`;
        if (state.lastAnnouncedBingoKey !== bingoKey) {
            state.lastAnnouncedBingoKey = bingoKey;
            // win speech handled by announceWinsFromRoom()
        }
    }
    state.lastRoomStatus = status;
    if (prevStatus === "lobby" && status !== "lobby") {
        // The game just began: start the inactivity clock fresh so time spent
        // waiting in the lobby never counts against the player.
        state.inactivityLastActiveAt = Date.now();
        if (state.inactivityModalOpen) hideInactivityPrompt(true);
    }
    const me = room.players?.[state.playerId];

    if (me) {
        const enteringGame = !state.joined || state.screen !== "game";
        state.joined = true;
        state.waitlisted = false;
        if (!state.inactivityTick) startInactivityWatch();
        if (enteringGame) showGameScreen();
        renderGame(room, me);
        // Announcements prime on the first snapshot, so reloads never replay
        // old balls/wins; later snapshots call out new draws and winners.
        announceBallFromRoom(room);
        announceWinsFromRoom(room);
    } else {
        if (
            state.joined ||
            state.waitlisted ||
            state.screen === "game" ||
            state.screen === "waitlist"
        ) {
            showRemovedScreen("removed", {
                title: "Removed from room",
                message: "You were removed from this room.",
                buttonLabel: "Back to home",
            });
            return;
        }

        const waitEntry = room.waitlist?.[state.playerId];
        if (waitEntry && typeof waitEntry === "object") {
            if (state.playerId) {
                if (!state.inactivityTick) startInactivityWatch();
            }
            const position = waitlistPositionFor(room.waitlist, state.playerId);
            if (state.screen === "waitlist") {
                state.waitlisted = true;
                state.waitlistPosition = position;
                dom.waitlistPosition.textContent = `#${position}`;
                dom.waitlistNote.textContent =
                    room.status === "lobby"
                        ? "Keep this page open. A seat opens up as soon as someone leaves."
                        : "The game is running. You’ll be seated automatically when the room returns to the lobby.";
            } else {
                showWaitlistScreen({ position });
            }
        } else if (room.status === "lobby") {
            state.waitlisted = false;
            if (state.screen !== "name") {
                showNameScreen();
            } else {
                dom.playerNameInput.disabled = false;
                dom.joinRoomBtn.disabled = false;
                dom.joinRoomBtn.textContent = "Grab my card";
            }
        } else if (state.screen === "name") {
            // Game is in progress (or finished): allow joining the waitlist from this screen.
            if (room.status === "finished") {
                dom.playerNameInput.disabled = true;
                dom.joinRoomBtn.disabled = true;
                dom.joinRoomBtn.textContent = "Game finished";
                setInlineError(
                    dom.nameError,
                    "That game has already finished. Ask the host for a new room.",
                );
            } else {
                dom.playerNameInput.disabled = false;
                dom.joinRoomBtn.disabled = false;
                dom.joinRoomBtn.textContent = "Join waitlist";
                setInlineError(
                    dom.nameError,
                    "This game is in progress. Join the waitlist to get in when the next game starts (if a seat is open).",
                );
            }
        } else if (state.screen === "waitlist") {
            state.waitlisted = false;
            showCodeScreen({
                message:
                    "You’ve left the waitlist. Ask the host for a room with an open seat.",
            });
        } else {
            showCodeScreen({
                message:
                    room.status === "finished"
                        ? "That game has already finished. Ask the host for a new room."
                        : "Game already started. Joining is closed for this room.",
            });
        }
    }

    void scheduleHostCleanup(room);
}

const JOIN_ERRORS = {
    full: "This room is full — 50 players max.",
    duplicate: "That name is already taken in this room. Try a different one.",
    started: "The host already started the game. Joining is closed.",
    missing: "This room closed before you could join.",
    already:
        "You are already in this room. Refresh if your card does not appear.",
    name: "Pick a name between 1 and 12 characters.",
    card: "Your card could not be saved. Try again.",
};

async function joinRoom(event) {
    event.preventDefault();
    if (state.joining) return;

    const name = normalizeName(dom.playerNameInput.value);
    setInlineError(dom.nameError, "");

    if (!isValidPlayerName(name)) {
        setInlineError(
            dom.nameError,
            "Pick a name between 1 and 12 characters.",
        );
        dom.playerNameInput.focus();
        return;
    }

    if (!state.roomCode) {
        setInlineError(dom.nameError, "Enter a room code first.");
        return;
    }

    state.joining = true;
    dom.joinRoomBtn.disabled = true;
    dom.joinRoomBtn.textContent = "Grabbing your card…";

    try {
        const card = generateCard();
        const result = await backend.joinRoom(
            state.roomCode,
            state.playerId,
            name,
            card,
        );

        if (!result.ok) {
            if (result.error === "full") {
                // Total capacity (players + waitlist) is full. Do not create a waitlist entry.
                setInlineError(dom.nameError, "This room is full.");
                showToast("This room is full.", "error");
                return;
            }

            if (result.error === "started") {
                // Mid-game join: add to waitlist only if there is remaining capacity.
                const wait = await backend.joinWaitlist(
                    state.roomCode,
                    state.playerId,
                    name,
                );
                if (wait.ok) {
                    state.waitlisted = true;
                    showWaitlistScreen({
                        position: wait.position,
                        note: "This game is in progress. You’ll get a fresh card when the host starts another game.",
                    });
                    showToast(
                        `Game in progress — you’re #${wait.position || 1} on the waitlist.`,
                        "info",
                    );
                    return;
                }
                if (wait.error === "full") {
                    setInlineError(dom.nameError, "This room is full.");
                    showToast("This room is full.", "error");
                    return;
                }
                if (wait.error === "duplicate") {
                    setInlineError(
                        dom.nameError,
                        "That name is already taken in this room. Try a different one.",
                    );
                    dom.playerNameInput.focus();
                    return;
                }
                if (wait.error === "name") {
                    setInlineError(
                        dom.nameError,
                        "Pick a name between 1 and 12 characters.",
                    );
                    return;
                }
                setInlineError(
                    dom.nameError,
                    JOIN_ERRORS[wait.error] ?? JOIN_ERRORS.started,
                );
                return;
            }

            if (result.error === "already") {
                const latest = await backend.get(`rooms/${state.roomCode}`);
                if (latest) handleRoomSnapshot(latest);
                return;
            }

            setInlineError(
                dom.nameError,
                JOIN_ERRORS[result.error] ?? JOIN_ERRORS.started,
            );
            if (result.error === "missing") {
                dom.playerNameInput.disabled = true;
                dom.joinRoomBtn.disabled = true;
                dom.joinRoomBtn.textContent = "Room closed";
            }
            return;
        }

        state.joined = true;
        showGameScreen();
        showToast(`You’re in, ${name}. Good luck!`, "success");

        const latest = await backend.get(`rooms/${state.roomCode}`);
        if (latest) handleRoomSnapshot(latest);
    } catch {
        setInlineError(
            dom.nameError,
            "Could not join the room. Check the connection and try again.",
        );
    } finally {
        state.joining = false;
        if (state.screen === "name") {
            dom.playerNameInput.disabled = state.room?.status !== "lobby";
            dom.joinRoomBtn.disabled = state.room?.status !== "lobby";
            dom.joinRoomBtn.textContent =
                state.room?.status === "lobby"
                    ? "Grab my card"
                    : "Joining closed";
        }
    }
}

function clearTransientUi() {
    closeBoardSheet();
    closeSettingsSheet();
    hideInactivityPrompt();
    hideSoundHint();
    cancelSpeech();
    stopInactivityWatch();
    window.clearTimeout(state.toastTimer);
    state.queuedToast = null;
    state.claimWindowToastKey = "";
    state.bingoClaimedKey = "";
    window.clearTimeout(state.newCardNoticeTimer);
}

function leaveRoomLocally({
    message = "",
    goLanding = false,
    landingMessage = "",
    removalReason = null,
    removed = false,
} = {}) {
    const code = state.roomCode;
    clearTransientUi();
    detachRoomListeners();
    clearLocalRoomState(code);
    clearRemovalMarker();
    state.room = null;
    state.lastRoom = null;
    state.joined = false;
    state.waitlisted = false;
    state.waitlistPosition = 0;
    state.roomCode = null;
    state.renderedCardKey = "";
    state.lastRoundKey = "";
    state.lastSpokenDrawKey = "";
    state.drawAnnouncePrimed = false;
    state.winSpeechTracker = { primed: false, seen: new Set() };
    resetDrawHeader();
    if (goLanding) {
        try {
            sessionStorage.setItem(
                FLASH_KEY,
                landingMessage || message || "You left the room.",
            );
        } catch {}
        window.location.replace("./");
        return;
    }
    showCodeScreen({ message, preserveCode: false });
}

function askConfirm(options) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            resolve(value);
        };
        const modal = state.confirmModal;
        if (!modal?.open) {
            resolve(window.confirm(options?.message || "Are you sure?"));
            return;
        }
        modal.open({
            ...options,
            onConfirm: () => {
                modal.close({ restored: false });
                finish(true);
            },
            onCancel: () => finish(false),
        });
    });
}

async function performLeave(reason = "left", { confirm = true } = {}) {
    if (!state.roomCode || state.screen === "code") {
        window.location.replace("./");
        return;
    }
    if (confirm) {
        const ok = await askConfirm({
            title: "Leave this room?",
            message: "You'll lose your card and your seat.",
            confirmLabel: "Leave",
            cancelLabel: "Cancel",
            tone: "danger",
        });
        if (!ok) return;
    }

    const roomCode = state.roomCode;
    const playerId = state.playerId;
    try {
        if (state.screen === "waitlist") {
            // Prefer removePlayer for tombstone semantics; fall back to leaveWaitlist.
            let result = null;
            try {
                result = await backend.removePlayer(roomCode, playerId, reason);
            } catch {}
            if (!result) {
                try {
                    await backend.leaveWaitlist(roomCode, playerId);
                    result = { ok: true, removed: true };
                } catch {}
            }
            if (result?.ok === false && result.error === "pending-claim") {
                showToast(
                    "A BINGO claim is being checked. Try again in a moment.",
                    "info",
                );
                return;
            }
            // Keep the anonymous Auth account: deleting it could invalidate a
            // host session that shares the same Firebase app/storage.
            leaveRoomLocally({
                goLanding: true,
                landingMessage: "You left the room.",
                removed: true,
                removalReason: "left",
            });
            return;
        }

        // Lobby/name/game: remove self (idempotent).
        let result = null;
        try {
            result = await backend.removePlayer(roomCode, playerId, reason);
        } catch {}
        if (result?.ok === false && result.error === "pending-claim") {
            showToast(
                "A BINGO claim is being checked. Try again in a moment.",
                "info",
            );
            return;
        }
        // If room is gone or missing, treat as success. Keep the anonymous Auth
        // account so a host in the same browser is never signed out by leaving.
        leaveRoomLocally({
            goLanding: true,
            landingMessage: "You left the room.",
            removed: true,
            removalReason: "left",
        });
    } catch {
        showToast("Could not leave the room. Try again.", "error");
    }
}

async function leaveWaitlist() {
    await performLeave("left", { confirm: false });
}

async function leaveRoom() {
    await performLeave("left", { confirm: true });
}

async function rerollCard() {
    if (!state.roomCode || !state.joined) return;
    if (state.room?.status !== "lobby") {
        showToast("Cards can only be randomized in the lobby.", "info");
        return;
    }
    if (dom.rerollCardBtn) {
        dom.rerollCardBtn.disabled = true;
        // dom.rerollCardBtn.textContent = 'Randomizing...';
    }
    try {
        const result = await backend.rerollPlayerCard(
            state.roomCode,
            state.playerId,
        );
        if (!result?.ok) {
            showToast(
                result?.error === "started"
                    ? "The game already started."
                    : "Could not randomize your card.",
                "error",
            );
            return;
        }
        showTopNotice("New card ready", {
            tone: "success",
            key: `new-card-${Date.now()}`,
        });
        window.clearTimeout(state.newCardNoticeTimer);
        state.newCardNoticeTimer = window.setTimeout(() => {
            if (String(state.topNoticeKey || "").startsWith("new-card-"))
                hideTopNotice(state.topNoticeKey);
        }, 2200);
    } catch {
        showToast("Could not randomize your card. Try again.", "error");
    } finally {
        if (dom.rerollCardBtn) {
            dom.rerollCardBtn.disabled = state.room?.status !== "lobby";
            dom.rerollCardBtn.textContent = "Randomize";
        }
    }
}

function cardMarked(card, marks, index) {
    const number = card[index];
    if (number === 0) return true;
    return Boolean(
        marks?.[number] === true || marks?.[String(number)] === true,
    );
}

function renderCard(card, marks) {
    const cardKey = `${state.playerId}|${card?.join(",")}`;
    if (cardKey !== state.renderedCardKey) {
        state.renderedCardKey = cardKey;
        dom.bingoCard.replaceChildren();

        card.forEach((number, index) => {
            const cell = document.createElement("button");
            cell.type = "button";
            cell.className = "bingo-cell";
            cell.dataset.index = String(index);
            cell.dataset.number = String(number);

            if (number === 0) {
                cell.classList.add("is-free");
                cell.textContent = "FREE";
                cell.disabled = true;
                cell.setAttribute("aria-label", "Free space, marked");
                cell.setAttribute("aria-pressed", "true");
            } else {
                cell.textContent = String(number);
                cell.setAttribute(
                    "aria-label",
                    `${formatBall(number)}, ${cardMarked(card, marks, index) ? "marked" : "not marked"}`,
                );
                cell.setAttribute("aria-pressed", "false");
            }

            dom.bingoCard.append(cell);
        });
    }

    const cells = dom.bingoCard.querySelectorAll(".bingo-cell");
    cells.forEach((cell, index) => {
        const number = Number(cell.dataset.number);
        const marked = cardMarked(card, marks, index);
        cell.classList.toggle("is-marked", marked);
        cell.setAttribute("aria-pressed", String(marked));
        if (number !== 0) {
            cell.setAttribute(
                "aria-label",
                `${formatBall(number)}, ${marked ? "marked" : "not marked"}`,
            );
        }
    });
}

function renderDrawHeader(room) {
    const drawn = Array.isArray(room.drawn) ? room.drawn : [];
    const current = room.current;
    const hasBall = Boolean(current && Number.isInteger(current.number));
    const letter = hasBall
        ? current.letter || numberToLetter(current.number)
        : "";

    dom.drawCurrentBall.classList.toggle("is-empty", !hasBall);
    dom.drawCurrentBall.removeAttribute("data-letter");
    dom.drawCurrentLetter.textContent = hasBall ? letter : "–";
    dom.drawCurrentNumber.textContent = hasBall ? String(current.number) : "--";
    if (hasBall) dom.drawCurrentBall.dataset.letter = letter;

    const previous =
        drawn.length > 0 ? drawn.slice(0, -1).slice(-5).reverse() : [];
    const historyKey = previous.join(",");
    if (historyKey !== state.drawHistoryKey) {
        state.drawHistoryKey = historyKey;
        dom.drawHistory.replaceChildren();
        previous.forEach((number) => {
            const ball = document.createElement("span");
            ball.className = "draw-history-ball";
            ball.dataset.letter = numberToLetter(number);
            ball.setAttribute("aria-label", formatBall(number));
            const small = document.createElement("small");
            small.textContent = numberToLetter(number);
            ball.append(small, document.createTextNode(String(number)));
            dom.drawHistory.append(ball);
        });
    }

    const win = room?.claimWindow;
    const windowOpen = Boolean(win && win.status !== "closed");
    const windowActive =
        windowOpen && Number(win.round) === Number(room.round);

    // Draw countdown / claim-window timer.
    const autoRunning = room.drawMode === "auto" && room.autoRunning === true;
    const draws = room.timer?.nextDrawAt
        ? Number(room.timer.nextDrawAt)
        : null;

    if (windowActive) {
        dom.drawCountdown.hidden = false;
        const closesAt = Number(win.closesAt);
        const seconds = Number.isFinite(closesAt)
            ? Math.max(0, Math.ceil((closesAt - serverNow()) / 1000))
            : 0;
        dom.drawCountdown.textContent = seconds > 0 ? `${seconds}s` : "Now";
        dom.drawCountdown.classList.remove("is-expired");
        if (seconds <= 0) dom.drawCountdown.classList.add("is-expired");
    } else if (
        autoRunning &&
        Number.isFinite(draws) &&
        draws > 0 &&
        room.status === "playing"
    ) {
        dom.drawCountdown.hidden = false;
        const seconds = Math.max(0, Math.ceil((draws - serverNow()) / 1000));
        dom.drawCountdown.textContent =
            seconds > 0 ? `${seconds}s` : "Now";
        dom.drawCountdown.classList.remove("is-expired");
        if (seconds <= 0) dom.drawCountdown.classList.add("is-expired");
    } else {
        dom.drawCountdown.hidden = true;
    }

    const waiting = !hasBall;
    dom.drawWaiting.hidden = !waiting;
    if (waiting) {
        dom.drawWaiting.textContent =
            room.status === "lobby"
                ? "Waiting for the host to start…"
                : "Waiting for the first draw";
    }

    dom.playerDrawHeader.classList.toggle(
        "is-behind",
        room.status === "finished",
    );
    dom.playerDrawHeader.classList.toggle("is-claim", windowActive);
}

function renderRoundLabel(room) {
    const mode = normalizeMode(room.mode);
    const meta = getModeMeta(room.mode);
    dom.roundLabel.textContent = room.status === "lobby" ? "Lobby" : meta.name;
    dom.roundLabel.dataset.state = room.status;

    const showPattern = mode === "pattern" && room.status !== "lobby";
    dom.playerPatternPreview.hidden = !showPattern;
    if (showPattern) renderMiniPattern(dom.playerPatternGrid, room.pattern);
}
function updateRerollButton(room) {
    if (!dom.rerollCardBtn) return;
    const canReroll = state.joined && room?.status === "lobby";
    dom.rerollCardBtn.hidden = !state.joined;
    dom.rerollCardBtn.disabled = !canReroll;
    dom.rerollCardBtn.title = canReroll
        ? ""
        : "Cards can only be randomized in the lobby";
    if (!dom.rerollCardBtn.disabled)
        dom.rerollCardBtn.textContent = "Randomize";
}

function updateBingoButton(room, me) {
    const playing = room.status === "playing";
    const validation =
        playing && me
            ? validateClaim({
                  card: me.card,
                  marks: me.marks,
                  drawn: room.drawn,
                  round: room.round,
                  mode: room.mode,
                  pattern: room.pattern,
              })
            : { valid: false };

    const win = room?.claimWindow;
    const windowOpen = Boolean(win && win.status !== "closed");
    const windowActive =
        windowOpen && Number(win.round) === Number(room.round);
    const closesAt = Number(win?.closesAt);
    const secondsLeft = Number.isFinite(closesAt)
        ? Math.max(0, Math.ceil((closesAt - serverNow()) / 1000))
        : null;

    const alreadyWon = Boolean(
        me &&
        room.roundWinners?.[room.round] &&
        room.roundWinners[room.round][me.playerId],
    );
    const claimedThisRound = Boolean(
        state.bingoClaimedKey &&
        state.bingoClaimedKey === `${room?.gameNumber ?? 1}:${room?.round ?? 0}`,
    );
    const bingoCalled = alreadyWon || claimedThisRound;

    const canClaimDuringWindow = Boolean(windowActive && playing && !bingoCalled && validation.valid && !state.claiming);
    const enabled = Boolean(
        playing &&
        me &&
        validation.valid &&
        !state.claiming &&
        !bingoCalled &&
        (!state.freezeMode || canClaimDuringWindow)
    );
    dom.bingoBtn.disabled = !enabled;
    dom.bingoBtn.classList.toggle("is-claimed", bingoCalled);
    // Keep the original two-line button markup intact so the hint stays visible.
    if (dom.bingoBtnLabel) dom.bingoBtnLabel.textContent = "BINGO";
    dom.bingoDock.hidden = !state.joined || room.status === "finished";

    const mode = normalizeMode(room.mode);
    const meta = getRoundMeta(room.round);
    if (room.status === "paused") {
        dom.bingoHint.textContent = "Game paused";
    } else if (room.status === "roundOver") {
        dom.bingoHint.textContent = "Round complete";
    } else if (room.status === "finished") {
        dom.bingoHint.textContent = "Game over";
    } else if (bingoCalled) {
        dom.bingoHint.textContent = "You've already called BINGO";
    } else if (windowActive && enabled) {
        dom.bingoHint.textContent = secondsLeft !== null
            ? `BINGO window open — ${secondsLeft}s left to call it!`
            : "BINGO window open — call it now!";
    } else if (windowActive && !validation.valid) {
        dom.bingoHint.textContent = secondsLeft !== null
            ? `Another player called BINGO. ${secondsLeft}s left — complete your card to claim.`
            : "Another player called BINGO. Complete your card to claim.";
    } else if (state.claiming) {
        dom.bingoHint.textContent = "Sending your BINGO...";
    } else if (enabled) {
        dom.bingoHint.textContent = "You've got it — call it!";
    } else if (mode === "pattern") {
        dom.bingoHint.textContent = "Complete the pattern to unlock";
    } else if (mode === "blackout") {
        dom.bingoHint.textContent = "Blackout the whole card";
    } else if (meta.round === 1) {
        dom.bingoHint.textContent = "Complete a line to unlock";
    } else if (meta.round === 2) {
        dom.bingoHint.textContent = "Complete two lines to unlock";
    } else {
        dom.bingoHint.textContent = "Blackout the whole card";
    }
}

function speechSupported() {
    try {
        return Boolean(
            window.speechSynthesis &&
            typeof window.SpeechSynthesisUtterance === "function",
        );
    } catch {
        return false;
    }
}

function getVoicesSafe() {
    try {
        return window.speechSynthesis?.getVoices?.() ?? [];
    } catch {
        return [];
    }
}

function pickVoice(config) {
    const voices = getVoicesSafe();
    if (!voices.length) return null;
    const uri = config?.voiceURI || "";
    const name = config?.voiceName || "";
    const lang = (config?.lang || "").toLowerCase();
    return (
        (uri && voices.find((v) => v.voiceURI === uri)) ||
        (name && voices.find((v) => v.name === name)) ||
        (lang &&
            voices.find((v) => String(v.lang || "").toLowerCase() === lang)) ||
        (lang &&
            voices.find((v) =>
                String(v.lang || "")
                    .toLowerCase()
                    .startsWith(lang.split("-")[0]),
            )) ||
        voices.find((v) =>
            String(v.lang || "")
                .toLowerCase()
                .startsWith("en"),
        ) ||
        voices[0] ||
        null
    );
}

function showSoundHint() {
    if (state.soundHintDismissed || !dom.soundHint) return;
    if (state.audio?.isSoundsMuted?.()) return;
    dom.soundHint.hidden = false;
}
function hideSoundHint() {
    if (dom.soundHint) dom.soundHint.hidden = true;
}

function unlockSpeech({ fromGesture = false } = {}) {
    if (!speechSupported()) return;
    if (state.speechUnlocked) {
        if (fromGesture) hideSoundHint();
        return;
    }
    try {
        const synth = window.speechSynthesis;
        const Ctor = window.SpeechSynthesisUtterance;
        const utter = new Ctor(""); // silent/empty unlock utterance
        utter.volume = 0;
        let started = false;
        utter.onstart = () => {
            started = true;
            state.speechUnlocked = true;
            hideSoundHint();
        };
        utter.onend = () => {
            if (started) {
                state.speechUnlocked = true;
                hideSoundHint();
            }
        };
        utter.onerror = () => {
            if (fromGesture) showSoundHint();
        };
        synth.speak(utter);
        // If browser accepted call during a gesture, treat as unlocked; onstart may be async.
        if (fromGesture) {
            state.speechUnlocked = true;
            window.setTimeout(() => {
                // if it never started and we're muted off/not speaking, show hint on next attempt; don't nag now
            }, 0);
        }
    } catch {
        if (fromGesture) showSoundHint();
    }
}

function cancelSpeech() {
    try {
        window.speechSynthesis?.cancel?.();
    } catch {}
}

function speakText(text, { kind = "ball", priority = 1, meta = {} } = {}) {
    if (state.audio?.isSoundsMuted?.()) {
        logAnnouncerDecision("skipped", { kind, reason: "muted", ...meta });
        return false;
    }
    if (!speechSupported()) {
        logAnnouncerDecision("skipped", {
            kind,
            reason: "unsupported",
            ...meta,
        });
        return false;
    }
    if (!state.speechUnlocked) {
        showSoundHint();
        logAnnouncerDecision("skipped", {
            kind,
            reason: "not-unlocked",
            ...meta,
        });
        return false;
    }
    try {
        const synth = window.speechSynthesis;
        const Ctor = window.SpeechSynthesisUtterance;
        // Win has priority: cancel in-flight ball. A ball must never cut off a win.
        if (state.speechActivePriority > priority && state.speechActive) {
            logAnnouncerDecision("skipped", {
                kind,
                reason: "lower-priority-than-active",
                activePriority: state.speechActivePriority,
                ...meta,
            });
            return false;
        }
        try {
            synth.cancel();
        } catch {}
        const utter = new Ctor(text);
        const config = state.announcerRoomConfig || {};
        const voice = pickVoice(config);
        if (voice) {
            utter.voice = voice;
            utter.lang = voice.lang || config.lang || "en-US";
        } else {
            utter.lang = config.lang || "en-US";
        }
        utter.rate = Math.min(1.4, Math.max(0.6, Number(config.rate) || 0.9));
        state.speechActive = true;
        state.speechActivePriority = priority;
        let started = false;
        const clearActive = () => {
            state.speechActive = false;
            state.speechActivePriority = 0;
        };
        utter.onstart = () => {
            started = true;
            hideSoundHint();
            logAnnouncerDecision("spoken", { kind, priority, text, ...meta });
        };
        utter.onend = clearActive;
        utter.onerror = (e) => {
            clearActive();
            logAnnouncerDecision("skipped", {
                kind,
                reason: e?.error || "error",
                ...meta,
            });
            if (!started) showSoundHint();
        };
        try {
            synth.speak(utter);
        } catch (err) {
            clearActive();
            logAnnouncerDecision("skipped", {
                kind,
                reason: "speak-threw",
                ...meta,
            });
            return false;
        }
        return true;
    } catch {
        state.speechActive = false;
        state.speechActivePriority = 0;
        logAnnouncerDecision("skipped", { kind, reason: "exception", ...meta });
        return false;
    }
}

function announceBallFromRoom(room) {
    const current = room?.current;
    if (!current) return;
    const gameNumber = Number(room?.gameNumber ?? 1);
    const drawnLen = Array.isArray(room?.drawn) ? room.drawn.length : 0;
    const key = `${gameNumber}:${drawnLen}:${current.letter ?? ""}-${current.number ?? ""}`;
    if (!state.drawAnnouncePrimed) {
        // Prime from current snapshot; never speak historical ball.
        state.lastSpokenDrawKey = key;
        state.drawAnnouncePrimed = true;
        return;
    }
    if (!key || key === state.lastSpokenDrawKey) return;
    state.lastSpokenDrawKey = key;
    const letter = current.letter || numberToLetter(current.number);
    speakText(announcementText(letter, current.number), {
        kind: "ball",
        priority: 1,
        meta: {
            gameNumber,
            round: room?.round,
            number: current.number,
            letter,
        },
    });
}

function announceWinsFromRoom(room) {
    const decisions = collectNewWinAnnouncements(room, state.winSpeechTracker);
    for (const d of decisions) {
        if (!d.announce) continue;
        speakText(winAnnouncementText(d.name), {
            kind: "win",
            priority: 2,
            meta: {
                gameNumber: d.gameNumber,
                round: d.round,
                name: sanitizeSpeechName(d.name),
            },
        });
    }
}

function showTopNotice(message, { tone = "warning", key = "" } = {}) {
    if (!dom.playerTopNotice || !dom.playerTopNoticeText) return;
    dom.playerTopNotice.hidden = false;
    dom.playerTopNotice.classList.toggle("is-success", tone === "success");
    dom.playerTopNoticeText.textContent = message;
    state.topNoticeKey = key;
}

function hideTopNotice(key = "") {
    if (!dom.playerTopNotice) return;
    if (key && state.topNoticeKey && state.topNoticeKey !== key) return;
    dom.playerTopNotice.hidden = true;
    dom.playerTopNotice.classList.remove("is-success");
    state.topNoticeKey = "";
}

function renderPausedIndicator(room) {
    const paused = room?.status === "paused";
    const key = paused ? `paused:${room?.pausedAt ?? "1"}` : "";
    if (paused) {
        window.clearTimeout(state.newCardNoticeTimer);
        showTopNotice("Game paused by host", {
            tone: "warning",
            key: "paused",
        });
        if (state.pauseToastKey !== key) {
            state.pauseToastKey = key;
            showToast(
                "Game paused by host. You can still see your card.",
                "info",
                2400,
            );
        }
        return;
    }
    state.pauseToastKey = "";
    if (state.topNoticeKey === "paused") hideTopNotice("paused");
}

function updatePlayerElapsed() {
    if (!dom.playerElapsed) return;
    const room = state.room;
    const text = room?.startedAt
        ? formatElapsed(getElapsedMs(room, serverNow()))
        : "0:00";
    if (text === state.elapsedText) return;
    state.elapsedText = text;
    dom.playerElapsed.textContent = text;
}

function refreshClaimWindowUi() {
    const room = state.room;
    if (!room || !state.joined) return;
    const me = room.players?.[state.playerId];
    const active = Boolean(activeClaimWindow(room) && normalizeMode(room.mode) !== "classic");
    if (active || state.claimWindowToastKey) {
        renderClaimWindowNotice(room);
        if (me) updateBingoButton(room, me);
        renderDrawHeader(room);
    }
}

function renderGame(room, me) {
    renderDrawHeader(room);
    renderRoundLabel(room);
    renderCard(me.card, me.marks);
    renderFreeze(room);
    if (room.status !== "roundOver") state.lastAnnouncedBingoKey = "";
    renderClaimWindowNotice(room);
    renderPausedIndicator(room);
    updateBingoButton(room, me);
    updateRerollButton(room);
    updatePlayerElapsed();
    if (state.boardSheetOpen) renderBoardSheet(room);
}

function makeSummaryRows(roundWinners) {
    return getWinnersByRound(roundWinners).map(({ roundName, winners }) => {
        const row = document.createElement("div");
        row.className = "summary-row";
        const names = winnerNames(winners);
        if (names.length === 0) row.classList.add("is-empty");

        const label = document.createElement("span");
        label.className = "summary-round";
        label.textContent = roundName;

        const name = document.createElement("span");
        name.className = "summary-name";
        name.textContent = names.join(", ") || "—";

        row.append(label, name);
        return row;
    });
}

function makeWinnerNameRows(names) {
    return names.map((name) => {
        const row = document.createElement("div");
        row.className = "summary-row is-winner";
        const label = document.createElement("span");
        label.className = "summary-name";
        label.textContent = name;
        row.append(label);
        return row;
    });
}

function showFreeze({
    mode,
    eyebrow,
    icon,
    title,
    message,
    summary = null,
    winnerNamesOnly = null,
    pattern = null,
    waiting = false,
}) {
    state.freezeMode = mode;
    dom.freezeOverlay.hidden = false;
    dom.freezeOverlay.dataset.mode = mode;
    dom.freezeEyebrow.textContent = eyebrow;
    dom.freezeIcon.textContent = icon;
    dom.freezeTitle.textContent = title;
    dom.freezeMessage.textContent = message;

    if (winnerNamesOnly) {
        dom.playerSummary.replaceChildren(...makeWinnerNameRows(winnerNamesOnly));
        dom.playerSummary.classList.add("is-winners-only");
        dom.playerSummary.hidden = false;
    } else if (summary) {
        dom.playerSummary.replaceChildren(...makeSummaryRows(summary));
        dom.playerSummary.classList.remove("is-winners-only");
        dom.playerSummary.hidden = false;
    } else {
        dom.playerSummary.replaceChildren();
        dom.playerSummary.classList.remove("is-winners-only");
        dom.playerSummary.hidden = true;
    }

    if (pattern) {
        renderMiniPattern(dom.playerFinishPatternGrid, pattern);
        dom.playerFinishPattern.hidden = false;
    } else {
        dom.playerFinishPatternGrid.replaceChildren();
        dom.playerFinishPattern.hidden = true;
    }

    dom.playerWaitingNote.hidden = !waiting;

    dom.bingoBtn.disabled = true;
    dom.playerLive.textContent = title;
    updateLeaveButton();
}

function claimWindowNote(room) {
    const win = room?.claimWindow;
    if (!win || win.status === "closed") return null;
    const closesAt = Number(win.closesAt);
    const seconds = Number.isFinite(closesAt)
        ? Math.max(0, Math.ceil((closesAt - serverNow()) / 1000))
        : 0;
    const me = room.players?.[state.playerId];
    const alreadyWon = Boolean(
        me && room.roundWinners?.[win.round]?.[me.playerId],
    );
    return {
        seconds,
        alreadyWon,
        accepted: getRoundWinners(room.roundWinners, Number(win.round)).length,
    };
}

function renderClaimWindow(room, note) {
    const mode = normalizeMode(room.mode);
    const modeMeta = getModeMeta(mode);
    const meta = getRoundMeta(room.round);
    const roundName = getRoundName(mode, room.round);
    const alreadyWon = Boolean(
        room.roundWinners?.[room.round]?.[state.playerId],
    );

    const winners = getRoundWinners(room.roundWinners, room.round);
    const names = winnerNames(winners);

    showFreeze({
        mode: "claimWindow",
        eyebrow: `${meta.name} claim window`,
        icon: "🪟",
        title: `${names.length} BINGO${names.length === 1 ? "" : "s"} accepted`,
        message:
            "Drawing is paused while players finish calling their winning cards.",
        summary: room.roundWinners,
        waiting: !alreadyWon,
    });

    dom.playerWaitingNote.hidden = false;
    dom.playerWaitingNote.textContent = alreadyWon
        ? `Your BINGO is on the board — the window closes in ${note.seconds}s.`
        : `Your card is a winner — call BINGO before the ${note.seconds}s window closes.`;
    state.playerLastClaimNote = note;
}

function activeClaimWindow(room) {
    const win = room?.claimWindow;
    if (!win || typeof win !== "object" || win.status === "closed") return null;
    const closesAt = Number(win.closesAt);
    if (!Number.isFinite(closesAt) || closesAt <= serverNow()) return null;
    if (Number(win.round) !== Number(room?.round)) return null;
    return win;
}

function renderClaimWindowNotice(room) {
    const win = activeClaimWindow(room);
    const mode = normalizeMode(room?.mode);
    const multiWinnerMode = mode !== "classic";

    if (!win || !multiWinnerMode) {
        if (state.claimWindowToastKey) {
            hideTopNotice("claim-window");
            state.claimWindowToastKey = "";
            hideToast();
            flushQueuedToast();
        }
        return;
    }

    const seconds = Math.max(0, Math.ceil((Number(win.closesAt) - serverNow()) / 1000));
    const key = `${room?.gameNumber ?? 1}:${win.round}:${win.openedAt ?? ""}:${win.closesAt ?? ""}`;
    const alreadyWon = Boolean(room?.roundWinners?.[win.round]?.[state.playerId]);
    const noticeText = alreadyWon
        ? `BINGO accepted! Waiting ${seconds}s for other players...`
        : `A player called BINGO! ${seconds}s left to call yours.`;
    const toastText = alreadyWon
        ? `Your BINGO was accepted! ${seconds}s left for others.`
        : `A player called BINGO! ${seconds}s left to call yours.`;

    showTopNotice(noticeText, { tone: "warning", key: "claim-window" });

    // Keep one sticky toast for the whole window; update its countdown in place
    // and let the CSS fade it out when the window closes.
    if (state.claimWindowToastKey !== key) {
        state.claimWindowToastKey = key;
        showToast(toastText, "info", 0, { sticky: true, claimToast: true });
    } else {
        dom.playerToast.textContent = toastText;
        dom.playerToast.dataset.tone = "info";
        dom.playerToast.classList.add("is-visible");
    }
}

function renderFreeze(room) {
    const mode = normalizeMode(room.mode);
    const singleRound = isSingleRoundMode(mode);
    const modeMeta = getModeMeta(mode);
    const meta = getRoundMeta(room.round);
    const roundName = getRoundName(mode, room.round);

    // Non-classic modes: claim window is non-blocking so other eligible players
    // can still mark/call BINGO while drawing is paused.
    if (activeClaimWindow(room) && mode !== "classic") {
        hideFreeze();
        renderClaimWindowNotice(room);
        return;
    }

    renderClaimWindowNotice(room);

    if (room.status === "finished") {
        if (mode === "classic") {
            showFreeze({
                mode: "finished",
                eyebrow: "Final scores",
                icon: "🏁",
                title: "That's a wrap!",
                message:
                    "Three rounds, one unforgettable night. Here's who took each crown.",
                summary: room.roundWinners,
                waiting: true,
            });
            return;
        }

        const winners = getRoundWinners(room.roundWinners, room.round);
        const names = winnerNames(winners);
        showFreeze({
            mode: "finished",
            eyebrow: `${modeMeta.name} game`,
            icon: "🏁",
            title: "That's a wrap!",
            message: `Here are the players who won ${modeMeta.name}.`,
            winnerNamesOnly: names,
            pattern: mode === "pattern" ? room.pattern : null,
            waiting: true,
        });
        return;
    }

    if (room.status === "roundOver") {
        const winners = getRoundWinners(room.roundWinners, room.round);
        const names = winnerNames(winners);
        const title = names.length > 0 ? `${names.join(", ")} got ${roundName}!` : "BINGO!";
        showFreeze({
            mode: "roundOver",
            eyebrow: `${roundName} winners`,
            icon: "🏆",
            title,
            message:
                names.length > 0 && !singleRound
                    ? meta.round === 1
                        ? "One line down. The host will start DOUBLE when the room is ready."
                        : "Two lines, multiple winners. BLACKOUT is next."
                    : names.length > 0
                      ? `${modeMeta.name} is complete. Waiting for the host...`
                      : "The host is checking the winning cards.",
            summary: room.roundWinners,
            waiting: names.length > 0,
        });
        return;
    }

    // Paused or active gameplay: keep the card visible.
    hideFreeze();
}

function shakeCell(cell) {
    cell.classList.remove("is-shaking");
    void cell.offsetWidth;
    cell.classList.add("is-shaking");
    window.setTimeout(() => cell.classList.remove("is-shaking"), 320);
}

async function handleCardTap(event) {
    const cell = event.target.closest(".bingo-cell");
    if (!cell || cell.disabled || cell.classList.contains("is-free")) return;

    const room = state.room;
    const me = room?.players?.[state.playerId];
    if (!room || !me || room.status !== "playing" || state.freezeMode) return;

    const roundKey = `${room.gameNumber ?? 1}:${room.round}`;
    const alreadyWon = Boolean(room.roundWinners?.[room.round]?.[state.playerId]);
    const bingoCalled = alreadyWon || state.bingoClaimedKey === roundKey;
    if (bingoCalled) {
        // Once a player has called BINGO for this round, their card stays visible
        // but no further marking is allowed.
        return;
    }

    const index = Number(cell.dataset.index);
    const number = Number(cell.dataset.number);
    if (!Number.isInteger(number) || number === 0) return;
    if (cardMarked(me.card, me.marks, index)) return;

    const drawn = new Set(Array.isArray(room.drawn) ? room.drawn : []);
    if (!drawn.has(number)) {
        shakeCell(cell);
        return;
    }

    try {
        await backend.set(
            `rooms/${state.roomCode}/players/${state.playerId}/marks/${number}`,
            true,
        );
    } catch {
        showToast("That mark didn’t save. Tap it again.", "error");
    }
}

async function callBingo() {
    if (state.claiming) return;

    const room = state.room;
    const me = room?.players?.[state.playerId];
    const activeWindow = activeClaimWindow(room);
    if (!room || !me || room.status !== "playing") return;
    if (state.freezeMode && !(activeWindow && normalizeMode(room.mode) !== "classic")) return;

    const validation = validateClaim({
        card: me.card,
        marks: me.marks,
        drawn: room.drawn,
        round: room.round,
        mode: room.mode,
        pattern: room.pattern,
    });

    if (!validation.valid) {
        showToast(
            validation.reason || "That card is not ready to call BINGO.",
            "error",
        );
        return;
    }

    state.claiming = true;
    state.bingoClaimedKey = `${room.gameNumber ?? 1}:${room.round}`;
    updateBingoButton(room, me);
    dom.playerLive.textContent = "Sending your BINGO…";

    try {
        const claimResult = await backend.claimRound(
            state.roomCode,
            state.playerId,
            Number(room.round),
        );

        if (!claimResult.ok) {
            state.bingoClaimedKey = "";
            if (
                claimResult.error === "taken" ||
                claimResult.error === "not-playing"
            ) {
                showToast(
                    "Another player called BINGO first. Hold tight for the next round.",
                    "info",
                );
            } else if (claimResult.error === "missing") {
                showToast(
                    "This room closed before your BINGO could be checked.",
                    "error",
                );
            } else if (claimResult.error === "already-won") {
                showToast(
                    "You already called a valid BINGO for this round.",
                    "info",
                );
            } else if (claimResult.error === "late") {
                showToast(
                    "The claim window already closed. The round continues.",
                    "error",
                );
            } else if (claimResult.error === "window-round") {
                showToast(
                    "That claim was for a different round.",
                    "error",
                );
            } else if (claimResult.error === "paused") {
                showToast(
                    "BINGO claims are closed while the game is paused.",
                    "error",
                );
            } else {
                showToast(
                    claimResult.error || "That BINGO was not valid.",
                    "error",
                );
            }
            return;
        }

        const acceptedNow = Boolean(claimResult.claimWindow || claimResult.winner?.playerId === state.playerId);
        dom.playerLive.textContent = acceptedNow
            ? "BINGO accepted! Waiting for the claim window to close."
            : "BINGO sent! Waiting for the host to verify...";
        // The sticky claim-window toast already shows acceptance + countdown,
        // so don't replace it with a short-lived success toast here.
        if (!acceptedNow) {
            showToast("BINGO sent. Waiting for host verification.", "info", 2200);
        }
    } catch {
        state.bingoClaimedKey = "";
        showToast(
            "Your BINGO didn’t send. Check the connection and try again.",
            "error",
        );
    } finally {
        state.claiming = false;
        if (state.room) {
            const latestMe = state.room.players?.[state.playerId];
            if (latestMe) updateBingoButton(state.room, latestMe);
        }
    }
}

function sanitizeCodeInput() {
    const normalized = normalizeRoomCode(dom.joinCodeInput.value);
    if (dom.joinCodeInput.value !== normalized) {
        dom.joinCodeInput.value = normalized;
    }
    setInlineError(dom.codeError, "");
}

function handleNameInput() {
    const value = dom.playerNameInput.value;
    if (value.length > 12) {
        dom.playerNameInput.value = value.slice(0, 12);
    }
    dom.nameCounter.textContent = String(dom.playerNameInput.value.length);
    setInlineError(dom.nameError, "");
}

function handleCodeSubmit(event) {
    event.preventDefault();
    void requestFullscreenSafe();
    void resolveRoom(dom.joinCodeInput.value);
}

function handleChangeRoom() {
    detachRoomListeners();
    state.room = null;
    state.lastRoom = null;
    state.joined = false;
    state.waitlisted = false;
    state.waitlistPosition = 0;
    state.roomCode = null;
    state.cleanupReason = null;
    closeBoardSheet({ restoreFocus: false });

    const url = new URL(window.location.href);
    url.searchParams.delete("room");
    history.replaceState({}, "", url);

    dom.joinCodeInput.value = "";
    showCodeScreen();
    window.setTimeout(
        () => dom.joinCodeInput.focus({ preventScroll: true }),
        80,
    );
}

function isClaimHolder(room = state.room) {
    const win = room?.claimWindow;
    if (!win || win.status === "closed") return false;
    return Boolean(
        room?.roundWinners?.[win.round]?.[state.playerId] &&
        room.roundWinners[win.round][state.playerId].playerId === state.playerId,
    );
}

function openSettingsSheet() {
    if (!dom.playerSettingsSheet) return;
    if (dom.playerSettingsSheet.hidden === false) return;
    state.settingsPreviousFocus =
        document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
    dom.playerSettingsSheet.hidden = false;
    dom.playerSettingsBtn?.setAttribute("aria-expanded", "true");
    if (dom.muteSoundsToggle)
        dom.muteSoundsToggle.checked = Boolean(state.audio?.isSoundsMuted?.());
    if (dom.muteMusicToggle)
        dom.muteMusicToggle.checked = Boolean(state.audio?.isMusicMuted?.());
    window.setTimeout(
        () => dom.playerSettingsCloseBtn?.focus?.({ preventScroll: true }),
        30,
    );
}
function closeSettingsSheet({ restoreFocus = true } = {}) {
    if (!dom.playerSettingsSheet || dom.playerSettingsSheet.hidden) return;
    dom.playerSettingsSheet.hidden = true;
    dom.playerSettingsBtn?.setAttribute("aria-expanded", "false");
    if (restoreFocus && state.settingsPreviousFocus?.isConnected) {
        state.settingsPreviousFocus.focus({ preventScroll: true });
    }
    state.settingsPreviousFocus = null;
}
function setupSettingsSheet() {
    dom.playerSettingsBtn?.addEventListener("click", () => {
        recordInteraction("settings-open");
        openSettingsSheet();
    });
    dom.playerSettingsCloseBtn?.addEventListener("click", () => {
        recordInteraction("settings-close");
        closeSettingsSheet();
    });
    dom.playerSettingsSheet?.addEventListener("click", (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (target.closest("[data-settings-dismiss]")) {
            recordInteraction("settings-backdrop");
            closeSettingsSheet();
        }
    });
    dom.playerSettingsPanel?.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
            event.preventDefault();
            closeSettingsSheet();
            return;
        }
        if (event.key !== "Tab") return;
        const items = [
            ...dom.playerSettingsPanel.querySelectorAll(
                'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
            ),
        ].filter((el) => !el.disabled && el.offsetParent !== null);
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    });
    dom.muteSoundsToggle?.addEventListener("change", () => {
        recordInteraction("mute-sounds");
        const muted = Boolean(dom.muteSoundsToggle.checked);
        state.audio?.setSoundsMuted?.(muted);
        if (muted) {
            try {
                window.speechSynthesis?.cancel?.();
            } catch {}
            hideSoundHint();
        }
    });
    dom.muteMusicToggle?.addEventListener("change", () => {
        recordInteraction("mute-music");
        state.audio?.setMusicMuted?.(Boolean(dom.muteMusicToggle.checked));
    });
    dom.settingsLeaveBtn?.addEventListener("click", () => {
        recordInteraction("leave-click");
        void leaveRoom();
    });
    dom.soundHintBtn?.addEventListener("click", () => {
        recordInteraction("sound-hint");
        unlockSpeech({ fromGesture: true });
    });
    dom.soundHintDismissBtn?.addEventListener("click", () => {
        state.soundHintDismissed = true;
        hideSoundHint();
    });
}

function showRemovedScreen(reason = "left", opts = {}) {
    const titleText = opts.title || (reason === "left" ? "You left the room" : "Removed from room");
    const message = opts.message || removalMessage(reason);
    stopInactivityWatch();
    closeSettingsSheet({ restoreFocus: false });
    hideInactivityPrompt(true);
    try {
        window.speechSynthesis?.cancel?.();
    } catch {}
    detachRoomListeners();
    clearLocalRoomState(state.roomCode);
    state.joined = false;
    state.waitlisted = false;
    state.roomCode = null;
    showCodeScreen({ message: "" });
    // Repurpose the code screen as a clear "left/removed" confirmation.
    const card = dom.codeScreen?.querySelector(".screen-card");
    const title = card?.querySelector("h1");
    const subtitle = card?.querySelector(".screen-subtitle");
    const eyebrow = card?.querySelector(".screen-eyebrow");
    if (eyebrow) eyebrow.textContent = reason === "left" ? "Room exit" : "Room update";
    if (title) title.textContent = titleText;
    if (subtitle) subtitle.textContent = message;
    if (dom.codeForm) dom.codeForm.hidden = true;
    if (dom.codeError) { dom.codeError.textContent = ""; dom.codeError.hidden = true; }
    const footnote = dom.codeScreen?.querySelector(".screen-footnote");
    if (footnote) footnote.hidden = true;
    const backLink = dom.codeScreen?.querySelector(".player-back-link");
    if (backLink) {
        backLink.textContent = opts.buttonLabel || "Back to home";
        backLink.setAttribute("href", "./");
    }
}

function canRunInactivity(room = state.room) {
    if (!room) return false;
    // Inactivity only applies once the game has actually started; the lobby
    // (and game-over/closed rooms) never time players out.
    if (room.status === "lobby") return false;
    if (room.status === "finished") return false;
    if (room.status === "closed") return false;
    if (isClaimHolder(room)) return false;
    if (state.freezeMode === "finished" || state.freezeMode === "roundOver")
        return false;
    if (state.screen === "code") return false;
    if (state.removedHandled) return false;
    if (state.claiming) return false;

    // Players who have already called/accepted BINGO for the current round
    // should not be timed out while waiting for the claim window/results.
    const roundKey = `${room.gameNumber ?? 1}:${room.round ?? 0}`;
    const me = room.players?.[state.playerId];
    const alreadyWon = Boolean(me && room.roundWinners?.[room.round]?.[state.playerId]);
    const calledBingo = alreadyWon || state.bingoClaimedKey === roundKey;
    if (calledBingo) return false;

    if (
        dom.freezeOverlay &&
        dom.freezeOverlay.hidden === false &&
        room.status === "finished"
    )
        return false;
    if (dom.inactivityOverlay && dom.inactivityOverlay.hidden === false)
        return true; // already showing
    return Boolean(
        state.roomCode &&
        state.playerId &&
        (state.joined ||
            state.waitlisted ||
            state.screen === "name" ||
            state.screen === "waitlist" ||
            state.screen === "game"),
    );
}

function recordInteraction() {
    state.inactivityLastActiveAt = Date.now();
}

function hideInactivityPrompt(reset = false) {
    if (dom.inactivityOverlay) dom.inactivityOverlay.hidden = true;
    state.inactivityModalOpen = false;
    if (state.inactivityRemoveTimer) {
        clearTimeout(state.inactivityRemoveTimer);
        state.inactivityRemoveTimer = null;
    }
    if (state.inactivityCountdownTimer) {
        clearInterval(state.inactivityCountdownTimer);
        state.inactivityCountdownTimer = null;
    }
    if (reset) state.inactivityPromptShownAt = 0;
    if (reset) state.inactivityLastActiveAt = Date.now();
}

function showInactivityPrompt() {
    if (state.inactivityModalOpen || !canRunInactivity()) return;
    // Never prompt while claim is pending for this player or winner/closed overlay showing.
    if (isClaimHolder(state.room)) return;
    if (state.room?.status === "finished") return;
    // Close any open sheets.
    closeBoardSheet({ restoreFocus: false });
    closeSettingsSheet({ restoreFocus: false });
    state.inactivityPromptShownAt = Date.now();
    state.inactivityModalOpen = true;
    if (dom.inactivityOverlay) dom.inactivityOverlay.hidden = false;
    const updateCountdown = () => {
        const remaining = Math.max(
            0,
            INACTIVITY_REMOVE_MS - (Date.now() - state.inactivityPromptShownAt),
        );
        if (dom.inactivityCountdown)
            dom.inactivityCountdown.textContent =
                String(Math.ceil(remaining / 1000)) + "s";
    };
    updateCountdown();
    state.inactivityCountdownTimer = setInterval(updateCountdown, 250);
    state.inactivityRemoveTimer = setTimeout(() => {
        void handleInactivityTimeout();
    }, INACTIVITY_REMOVE_MS);
    window.setTimeout(
        () => dom.inactivityStayBtn?.focus?.({ preventScroll: true }),
        30,
    );
}

async function handleInactivityTimeout() {
    if (!state.inactivityModalOpen) return;
    if (!canRunInactivity()) {
        hideInactivityPrompt(true);
        return;
    }
    state.inactivityRemoving = true;
    hideInactivityPrompt(true);
    try {
        if (backend && state.roomCode && state.playerId) {
            await backend.removePlayer(
                state.roomCode,
                state.playerId,
                "inactive",
            );
        }
    } catch {}
    state.removedHandled = true;
    showRemovedScreen("inactive");
    state.inactivityRemoving = false;
}

function evaluateInactivity() {
    if (state.room?.status === "lobby") {
        // Lobby time is not inactivity: keep the clock fresh and make sure no
        // prompt is left over from a previous round.
        state.inactivityLastActiveAt = Date.now();
        if (state.inactivityModalOpen) hideInactivityPrompt(true);
        return;
    }
    if (!canRunInactivity()) {
        if (state.inactivityModalOpen) hideInactivityPrompt(true);
        return;
    }
    if (state.inactivityModalOpen) return;
    const idleMs = Date.now() - (state.inactivityLastActiveAt || Date.now());
    if (idleMs >= INACTIVITY_PROMPT_MS + INACTIVITY_REMOVE_MS) {
        // Woke up after long sleep/background: remove immediately.
        void handleInactivityTimeout();
        return;
    }
    if (idleMs >= INACTIVITY_PROMPT_MS) {
        showInactivityPrompt();
    }
}

function startInactivityWatch() {
    stopInactivityWatch();
    state.inactivityLastActiveAt = Date.now();
    const onActivity = (evt) => {
        if (state.inactivityModalOpen) return; // only the button resolves it
        recordInteraction(evt?.type || "activity");
    };
    state._inactivityActivityHandler = onActivity;
    ["pointerdown", "touchstart", "keydown", "click", "scroll"].forEach(
        (name) =>
            document.addEventListener(name, onActivity, {
                passive: true,
                capture: true,
            }),
    );
    state.inactivityTick = setInterval(evaluateInactivity, 1000);
    document.addEventListener(
        "visibilitychange",
        (state._visibilityHandler = () => evaluateInactivity()),
    );
    window.addEventListener(
        "focus",
        (state._focusHandler = () => evaluateInactivity()),
    );
}

function stopInactivityWatch() {
    if (state.inactivityTick) {
        clearInterval(state.inactivityTick);
        state.inactivityTick = null;
    }
    if (state._inactivityActivityHandler) {
        ["pointerdown", "touchstart", "keydown", "click", "scroll"].forEach(
            (name) =>
                document.removeEventListener(
                    name,
                    state._inactivityActivityHandler,
                    { capture: true },
                ),
        );
        state._inactivityActivityHandler = null;
    }
    if (state._visibilityHandler) {
        document.removeEventListener(
            "visibilitychange",
            state._visibilityHandler,
        );
        state._visibilityHandler = null;
    }
    if (state._focusHandler) {
        window.removeEventListener("focus", state._focusHandler);
        state._focusHandler = null;
    }
    hideInactivityPrompt(true);
}

function bindEvents() {
    document.addEventListener("pointerdown", unlockSpeech, { passive: true });
    document.addEventListener("keydown", unlockSpeech);

    dom.joinCodeInput.addEventListener("input", sanitizeCodeInput);
    dom.codeForm.addEventListener("submit", (event) => {
        unlockSpeech({ fromGesture: true });
        recordInteraction("code-submit");
        void handleCodeSubmit(event);
    });
    dom.playerNameInput.addEventListener("input", handleNameInput);
    dom.nameForm.addEventListener("submit", (event) => {
        unlockSpeech({ fromGesture: true });
        recordInteraction("name-submit");
        void requestFullscreenSafe();
        void joinRoom(event);
    });
    dom.changeRoomBtn.addEventListener("click", (event) => {
        recordInteraction("change-room");
        handleChangeRoom(event);
    });
    dom.leaveWaitlistBtn.addEventListener("click", () => {
        recordInteraction("leave-waitlist");
        void leaveWaitlist();
    });
    dom.rerollCardBtn?.addEventListener("click", () => {
        recordInteraction("reroll");
        void rerollCard();
    });
    dom.bingoCard.addEventListener("click", (event) => {
        recordInteraction("card-tap");
        void handleCardTap(event);
    });
    dom.bingoBtn.addEventListener("click", () => {
        recordInteraction("bingo");
        void callBingo();
    });
}

function setupInactivityModal() {
    dom.inactivityStayBtn?.addEventListener("click", () => {
        recordInteraction("still-here");
        hideInactivityPrompt(true);
    });

    // Block Escape/backdrop dismissal; only the "still here" button should dismiss.
    dom.inactivityOverlay?.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
        }
        if (event.key === "Tab") {
            // Trap focus on the single action.
            event.preventDefault();
            dom.inactivityStayBtn?.focus?.({ preventScroll: true });
        }
    });
}

async function init() {
    state.playerId = getPlayerId();
    state.audio = createAudioManager();
    state.confirmModal = createConfirmModal({ id: "player-confirm" });
    bindEvents();
    setupBoardSheet();
    setupSettingsSheet();
    setupInactivityModal();
    state.fullscreenButton = setupFullscreenToggle();
    window.setInterval(() => {
        updatePlayerElapsed();
        refreshClaimWindowUi();
    }, 500);

    try {
        // Use the player-specific Firebase app so this tab gets its own
        // anonymous uid, independent of the host tab in the same browser.
        backend = await getBackend("player");
    } catch {
        showCodeScreen({
            message: "Could not start the game client. Reload the page.",
        });
        return;
    }

    // Re-read after auth so the Firebase anonymous uid becomes the player key.
    state.playerId = getPlayerId();
    void syncServerClock();

    const requestedCode = normalizeRoomCode(
        new URLSearchParams(window.location.search).get("room"),
    );
    if (requestedCode.length === 5) {
        dom.joinCodeInput.value = requestedCode;
        void resolveRoom(requestedCode);
    } else {
        showCodeScreen();
    }
}

window.addEventListener("beforeunload", () => {
    detachRoomListeners();
    clearTimeout(state.toastTimer);
});

void init();
