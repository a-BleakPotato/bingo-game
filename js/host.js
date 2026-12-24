import QRCode from "qrcode";
import {
    createAnnouncer,
    collectNewWinAnnouncements,
    logAnnouncerDecision,
} from "./announcer.js";
import { getBackend } from "./backend/index.js";
import { getElapsedMs, formatElapsed } from "./elapsed.js";
import { requestFullscreenSafe, setupFullscreenToggle } from "./fullscreen.js";
import { createConfirmModal } from "./modal.js";
import { isEditableTarget, shouldHandleShortcut } from "./shortcuts.js";
import { createBgmController } from "./audio.js";
import {
    DEFAULT_INTERVAL_SEC,
    HOST_GRACE_MS,
    MAX_PLAYERS,
    ROOMS_FULL_MESSAGE,
    clampIntervalSec,
} from "./limits.js";
import {
    COLUMNS,
    FREE_INDEX,
    PATTERN_PRESETS,
    ROUNDS,
    formatBall,
    generateCard,
    generateRoomCode,
    getModeMeta,
    getPlayerInitial,
    getRoundMeta,
    getRoundName,
    getRoundWinners,
    getWinnersByRound,
    isSingleRoundMode,
    isValidPattern,
    normalizeMode,
    normalizeName,
    normalizePattern,
    pickRandomPatternPreset,
    normalizeRoomCode,
    numberToLetter,
    shuffle,
    validateClaim,
} from "./game-logic.js";

const HOST_ID_KEY = "bingoNight.hostId";
const ALL_NUMBERS = Array.from({ length: 75 }, (_, index) => index + 1);
const AVATAR_COLORS = [
    "#ff4f86",
    "#f8c84a",
    "#5ce7d3",
    "#a69fff",
    "#ff9d61",
    "#71d6ff",
];
const DRAW_LOCK_MS = 500;

const $ = (id) => document.getElementById(id);

const dom = {
    lanWarning: $("lanWarning"),
    roomCodeDisplay: $("roomCodeDisplay"),
    joinCode: $("joinCode"),
    joinUrlDisplay: $("joinUrlDisplay"),
    roomQr: $("roomQr"),
    qrLoading: $("qrLoading"),
    copyJoinBtn: $("copyJoinBtn"),
    playerCountDisplay: $("playerCountDisplay"),
    playerChipLabel: $("playerChipLabel"),
    playerTotal: $("playerTotal"),
    playerList: $("playerList"),
    kickAllGameBtn: $("kickAllGameBtn"),
    roundKicker: $("roundKicker"),
    roundName: $("roundName"),
    roundDescription: $("roundDescription"),
    hostPatternPreviewWrap: $("hostPatternPreviewWrap"),
    hostPatternPreview: $("hostPatternPreview"),
    gameStatePill: $("gameStatePill"),
    countdownCard: $("countdownCard"),
    countdownCaption: $("countdownCaption"),
    countdownValue: $("countdownValue"),
    currentBall: $("currentBall"),
    currentLetter: $("currentLetter"),
    currentNumber: $("currentNumber"),
    currentBallNote: $("currentBallNote"),
    historyCount: $("historyCount"),
    historyList: $("historyList"),
    numberBoard: $("numberBoard"),
    startGameBtn: $("startGameBtn"),
    nextRoundBtn: $("nextRoundBtn"),
    drawBtn: $("drawBtn"),
    startAutoBtn: $("startAutoBtn"),
    pauseBtn: $("pauseBtn"),
    intervalControl: $("intervalControl"),
    intervalRange: $("intervalRange"),
    intervalValue: $("intervalValue"),
    intervalHint: $("intervalHint"),
    controlHint: $("controlHint"),
    elapsedValue: $("elapsedValue"),
    restartGameBtn: $("restartGameBtn"),
    waitlistList: $("waitlistList"),
    waitlistCount: $("waitlistCount"),
    controlsCard: $("controlsCard"),
    joinCard: $("joinCard"),
    modeCard: $("modeCard"),
    modeLockNote: $("modeLockNote"),
    modePicker: $("modePicker"),
    patternEditor: $("patternEditor"),
    patternGrid: $("patternGrid"),
    patternPresets: $("patternPresets"),
    patternHint: $("patternHint"),
    randomPatternBtn: $("randomPatternBtn"),
    clearPatternBtn: $("clearPatternBtn"),
    multipleWinnersRow: $("multipleWinnersRow"),
    multipleWinnersToggle: $("multipleWinnersToggle"),
    multipleWinnersNote: $("multipleWinnersNote"),
    drawModeValue: $("drawModeValue"),
    drawModeToggle: $("drawModeToggle"),
    closeRoomBtn: $("closeRoomBtn"),
    winnerOverlay: $("winnerOverlay"),
    overlayEyebrow: $("overlayEyebrow"),
    overlayTitle: $("overlayTitle"),
    overlayMessage: $("overlayMessage"),
    summaryList: $("summaryList"),
    claimWinnerList: $("claimWinnerList"),
    overlayPatternPreview: $("overlayPatternPreview"),
    overlayPatternGrid: $("overlayPatternGrid"),
    overlayAgainBtn: $("overlayAgainBtn"),
    overlayNextBtn: $("overlayNextBtn"),
    overlayCloseBtn: $("overlayCloseBtn"),
    hostFatal: $("hostFatal"),
    hostToast: $("hostToast"),
    connectionPill: $("connectionPill"),
    startAutoLabel: $("startAutoLabel"),
    pauseBtnLabel: $("pauseBtnLabel"),
    announcerToggle: $("announcerToggle"),
    announcerIcon: $("announcerIcon"),
    announcerToggleLabel: $("announcerToggleLabel"),
    announcerControls: $("announcerControls"),
    announcerVoice: $("announcerVoice"),
    announcerRate: $("announcerRate"),
    announcerRateValue: $("announcerRateValue"),
    announcerTestBtn: $("announcerTestBtn"),
    announcerUnsupported: $("announcerUnsupported"),
    musicToggle: $("musicToggle"),
    musicIcon: $("musicIcon"),
    musicToggleLabel: $("musicToggleLabel"),
    musicControls: $("musicControls"),
    musicVolume: $("musicVolume"),
    musicVolumeValue: $("musicVolumeValue"),
    musicHint: $("musicHint"),
    settingsBtn: $("settingsBtn"),
    settingsDrawer: $("settingsDrawer"),
    settingsBackdrop: $("settingsBackdrop"),
    settingsPanel: $("settingsPanel"),
    settingsCloseBtn: $("settingsCloseBtn"),
    lobbyView: $("lobbyView"),
    gameView: $("gameView"),
    lobbyPlayerCount: $("lobbyPlayerCount"),
    lobbyPlayerMeta: $("lobbyPlayerMeta"),
    lobbyPlayerList: $("lobbyPlayerList"),
    lobbyWaitlistBlock: $("lobbyWaitlistBlock"),
    lobbyWaitlistCount: $("lobbyWaitlistCount"),
    lobbyWaitlistList: $("lobbyWaitlistList"),
    kickAllLobbyBtn: $("kickAllLobbyBtn"),
    lobbyStartHint: $("lobbyStartHint"),
    gameWaitlistBlock: $("gameWaitlistBlock"),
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
    heartbeatTimer: null,
    toastTimer: null,
    queuedToast: null,
    drawInFlight: false,
    processingClaimRequests: false,
    handledClaimRequestKeys: new Set(),
    claimWindowTimer: null,
    claimWindowToastKey: "",
    joinRenderedFor: null,
    qrToken: 0,
    closing: false,
    leaving: false,
    fatal: false,
    lastBallNumber: null,
    gameNumber: null,
    playerRenderKey: "",
    announcedWinKeys: new Set(),
    winAnnouncementPrimed: false,
    historyRenderKey: "",
    kickingPlayerId: null,
    kickingAllPlayers: false,
    boardCells: new Map(),
    patternButtons: [],
    modeDraft: null,
    patternDraft: [],
    multipleWinnersDraft: true,
    startingAnotherGame: false,
    announcer: null,
    bgm: null,
    drawLockUntil: 0,
    drawLockTimer: null,
    serverOffset: 0,
    clockSyncedAt: 0,
    settingsPreviousFocus: null,
    elapsedText: "",
    skipUnloadGuard: false,
    historyGuardActive: false,
    hostUrl: "",
    publicOrigin: window.location.origin,
    lanDetected: false,
    confirmModal: null,
    fullscreenButton: null,
    waitlistRenderKey: "",
};

function makeId() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return `host-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function getHostId() {
    // Firebase Auth owns the identity there, so the anonymous uid must be the
    // host id; RTDB rules only let that uid write the room. Local mode has no
    // auth and keeps the stable per-browser id.
    if (backend?.userId) return backend.userId;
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

function serverNow() {
    return Date.now() + state.serverOffset;
}

function claimWindowOpen(room) {
    const win = room?.claimWindow;
    if (!win || typeof win !== "object") return false;
    const closesAt = Number(win.closesAt);
    return (
        Number.isFinite(closesAt) &&
        closesAt > serverNow() &&
        win.status !== "closed"
    );
}

function claimWindowPending(room) {
    const win = room?.claimWindow;
    return Boolean(win && typeof win === "object" && win.status !== "closed");
}

function requiredWinnerCount(room) {
    const players = Object.values(room?.players ?? {}).filter(
        (player) => player && typeof player === "object",
    );
    const active = players.length || 1;
    if (normalizeMode(room?.mode) !== "classic" && room?.multipleWinners === false) {
        return 1;
    }
    return Math.max(1, Math.min(3, active));
}

function currentWinners(room, round = room?.round) {
    return getRoundWinners(room?.roundWinners, round);
}

function hasWinner(room, playerId, round = room?.round) {
    return currentWinners(room, round).some(
        (winner) => winner?.playerId === playerId,
    );
}

function winnerNames(winners) {
    return winners.map((winner) => winner?.name).filter(Boolean);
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
        // Keep the last offset; the backend still owns the real timestamps.
    }
}

function startClockSyncLoop() {
    if (state.clockSyncTimer) return;
    void syncServerClock();
    setTimeout(() => {
        void syncServerClock();
    }, 1500);
    state.clockSyncTimer = setInterval(() => {
        if (document.hidden) return;
        void syncServerClock();
    }, 15000);
}

function formatRate(value) {
    const rate = Number(value);
    if (!Number.isFinite(rate)) return "0.9×";
    return `${rate.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")}×`;
}

function buildJoinUrl(code) {
    const url = new URL(
        "/player.html",
        state.publicOrigin || window.location.origin,
    );
    url.searchParams.set("room", code);
    return url.toString();
}

function updateLanWarning() {
    const hostname = window.location.hostname.toLowerCase();
    const isLocal =
        hostname === "localhost" ||
        hostname === "127.0.0.1" ||
        hostname === "::1" ||
        hostname === "[::1]";
    // The local server supplies a phone-reachable address, so opening the host
    // page through localhost is fine as long as the QR uses that address.
    dom.lanWarning.hidden =
        !isLocal ||
        Boolean(
            state.publicOrigin && state.publicOrigin !== window.location.origin,
        );
}

async function detectPublicOrigin() {
    if (typeof backend?.getLanAddress !== "function") return;
    const info = await backend.getLanAddress();
    if (!info?.address) return;

    const port = window.location.port ? `:${window.location.port}` : "";
    state.publicOrigin = `${window.location.protocol}//${info.address}${port}`;
    state.lanDetected = true;
    state.joinRenderedFor = null;
    updateLanWarning();
    if (state.roomCode) updateJoinDetails();
}

function setupBoard() {
    COLUMNS.forEach((column, columnIndex) => {
        const container = dom.numberBoard.querySelector(
            `[data-column="${columnIndex}"]`,
        );
        if (!container) return;
        for (let number = column.min; number <= column.max; number += 1) {
            const cell = document.createElement("span");
            cell.className = "board-number";
            cell.dataset.number = String(number);
            cell.textContent = String(number);
            cell.setAttribute("aria-label", `${column.letter} ${number}`);
            container.append(cell);
            state.boardCells.set(number, cell);
        }
    });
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

function setupPatternEditor() {
    for (let index = 0; index < 25; index += 1) {
        const cell = document.createElement("button");
        cell.type = "button";
        cell.className = "pattern-cell";
        cell.dataset.index = String(index);
        cell.setAttribute("aria-pressed", "false");
        if (index === FREE_INDEX) cell.classList.add("is-free");
        cell.addEventListener("click", () => {
            const room = state.room;
            if (
                !room ||
                room.status !== "lobby" ||
                normalizeMode(state.modeDraft) !== "pattern"
            ) {
                return;
            }
            const next = new Set(state.patternDraft);
            if (next.has(index)) next.delete(index);
            else next.add(index);
            state.patternDraft = normalizePattern([...next]);
            void persistModeDraft();
            renderModePicker(room);
        });
        dom.patternGrid.append(cell);
        state.patternButtons.push(cell);
    }

    PATTERN_PRESETS.forEach((preset) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "pattern-preset";
        button.textContent = preset.name;
        button.addEventListener("click", () => {
            const room = state.room;
            if (
                !room ||
                room.status !== "lobby" ||
                normalizeMode(state.modeDraft) !== "pattern"
            ) {
                return;
            }
            state.patternDraft = normalizePattern(preset.cells);
            void persistModeDraft();
            renderModePicker(room);
        });
        dom.patternPresets.append(button);
    });

    dom.clearPatternBtn.addEventListener("click", () => {
        const room = state.room;
        if (
            !room ||
            room.status !== "lobby" ||
            normalizeMode(state.modeDraft) !== "pattern"
        ) {
            return;
        }
        state.patternDraft = [];
        void persistModeDraft();
        renderModePicker(room);
    });

    dom.randomPatternBtn?.addEventListener("click", () => {
        const room = state.room;
        if (
            !room ||
            room.status !== "lobby" ||
            normalizeMode(state.modeDraft) !== "pattern"
        )
            return;
        const pick = pickRandomPatternPreset();
        state.patternDraft = normalizePattern(pick?.cells ?? []);
        void persistModeDraft();
        renderModePicker(room);
    });

    dom.modePicker.querySelectorAll("[data-mode]").forEach((button) => {
        button.addEventListener("click", () => {
            const room = state.room;
            if (!room || room.status !== "lobby") return;
            state.modeDraft = normalizeMode(button.dataset.mode);
            if (state.modeDraft !== "pattern") state.patternDraft = [];
            void persistModeDraft();
            renderModePicker(state.room);
        });
    });

    dom.multipleWinnersToggle?.addEventListener("change", () => {
        if (!state.room || state.room.status !== "lobby") return;
        state.multipleWinnersDraft = dom.multipleWinnersToggle.checked;
        void persistModeDraft();
        renderModePicker(state.room);
    });
}

function openSettings() {
    if (!dom.settingsDrawer || !dom.settingsDrawer.hidden) return;
    state.settingsPreviousFocus = document.activeElement;
    dom.settingsDrawer.hidden = false;
    document.body.classList.add("has-modal");
    window.setTimeout(
        () => dom.settingsCloseBtn?.focus({ preventScroll: true }),
        30,
    );
}

function closeSettings({ restoreFocus = true } = {}) {
    if (!dom.settingsDrawer || dom.settingsDrawer.hidden) return;
    dom.settingsDrawer.hidden = true;
    document.body.classList.remove("has-modal");
    if (restoreFocus && state.settingsPreviousFocus?.isConnected) {
        state.settingsPreviousFocus.focus({ preventScroll: true });
    }
    state.settingsPreviousFocus = null;
}

function setupSettings() {
    dom.settingsBtn?.addEventListener("click", openSettings);
    dom.settingsCloseBtn?.addEventListener("click", () => closeSettings());
    dom.settingsBackdrop?.addEventListener("click", () => closeSettings());
    document.addEventListener("keydown", (event) => {
        if (!dom.settingsDrawer || dom.settingsDrawer.hidden) return;
        if (event.key === "Escape") {
            event.preventDefault();
            closeSettings();
            return;
        }
        if (event.key !== "Tab") return;
        const items = [
            ...dom.settingsPanel.querySelectorAll(
                'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
            ),
        ].filter(
            (el) => !el.disabled && !el.hidden && el.offsetParent !== null,
        );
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
}

function setupHostMusic() {
    const bgm = createBgmController({ role: "host" });
    state.bgm = bgm;

    const render = (snapshot) => {
        if (!dom.musicToggle) return;
        dom.musicToggle.classList.toggle("is-off", !snapshot.enabled);
        dom.musicToggle.setAttribute("aria-pressed", String(snapshot.enabled));
        dom.musicToggle.setAttribute(
            "aria-label",
            snapshot.enabled ? "Turn music off" : "Turn music on",
        );
        if (dom.musicIcon) dom.musicIcon.textContent = snapshot.enabled ? "?" : "?";
        if (dom.musicToggleLabel) dom.musicToggleLabel.textContent = snapshot.enabled ? "On" : "Off";
        if (dom.musicVolume) dom.musicVolume.value = String(Math.round(snapshot.volume * 100));
        if (dom.musicVolumeValue) dom.musicVolumeValue.textContent = `${Math.round(snapshot.volume * 100)}%`;
    };

    bgm.onChange(render);
    render(bgm.getState());

    const unlockMusic = () => {
        bgm.unlock();
        document.removeEventListener("pointerdown", unlockMusic);
        document.removeEventListener("keydown", unlockMusic);
    };
    document.addEventListener("pointerdown", unlockMusic, { passive: true, once: true });
    document.addEventListener("keydown", unlockMusic, { once: true });

    dom.musicToggle?.addEventListener("click", () => {
        bgm.unlock();
        const enabled = bgm.toggle();
        void syncRoomMusicState({ enabled, reanchor: true });
    });

    dom.musicVolume?.addEventListener("input", () => {
        bgm.setVolumePercent(dom.musicVolume.value);
    });
}

async function syncRoomMusicState({ enabled, reanchor = false } = {}) {
    if (!state.roomCode || state.closing || state.fatal || !state.bgm) return;
    const shouldEnable = typeof enabled === "boolean" ? enabled : state.bgm.isEnabled();
    // Host is the sync authority: publish current anchor (position + server time).
    const anchor = state.bgm.getAnchor(serverNow());
    const music = {
        enabled: shouldEnable,
        positionSec: anchor.positionSec,
        updatedAt: anchor.updatedAt,
        track: "/audio/bgm/elevator-music.mp3",
    };
    // Re-anchor on explicit toggles/start; harmless otherwise.
    if (!reanchor && state.room?.music && typeof state.room.music === "object") {
        // still write the latest anchor to keep position reasonably fresh when called intentionally
    }
    try {
        await backend.update(`rooms/${state.roomCode}`, { music });
    } catch {
        // Non-fatal: local playback still works; players may resync on next update.
    }
}

function setupAnnouncer() {
    const announcer = createAnnouncer();
    state.announcer = announcer;

    if (!announcer.supported) {
        dom.announcerToggle.hidden = true;
        dom.announcerControls.hidden = true;
        dom.announcerUnsupported.hidden = false;
        return;
    }

    dom.announcerUnsupported.hidden = true;
    let voiceSignature = "";

    const render = (snapshot) => {
        dom.announcerToggle.hidden = false;
        dom.announcerControls.hidden = false;
        dom.announcerToggle.classList.toggle("is-off", !snapshot.enabled);
        dom.announcerToggle.classList.toggle("is-speaking", snapshot.speaking);
        dom.announcerToggle.setAttribute(
            "aria-pressed",
            String(snapshot.enabled),
        );
        dom.announcerToggle.setAttribute(
            "aria-label",
            snapshot.enabled ? "Turn announcer off" : "Turn announcer on",
        );
        dom.announcerIcon.textContent = snapshot.enabled ? "🔊" : "🔇";
        dom.announcerToggleLabel.textContent = snapshot.enabled ? "On" : "Off";

        const signature = snapshot.voices
            .map((voice) => voice.voiceURI)
            .join("|");
        if (signature !== voiceSignature) {
            voiceSignature = signature;
            dom.announcerVoice.replaceChildren();
            if (snapshot.voices.length === 0) {
                dom.announcerVoice.append(new Option("System default", ""));
            } else {
                snapshot.voices.forEach((voice) => {
                    const label = voice.lang
                        ? `${voice.name} (${voice.lang})`
                        : voice.name;
                    dom.announcerVoice.append(
                        new Option(label, voice.voiceURI),
                    );
                });
            }
        }

        const hasSelectedVoice = [...dom.announcerVoice.options].some(
            (option) => option.value === snapshot.voiceURI,
        );
        if (hasSelectedVoice) dom.announcerVoice.value = snapshot.voiceURI;
        else if (!snapshot.voiceURI) dom.announcerVoice.value = "";
        dom.announcerVoice.disabled = snapshot.voices.length === 0;

        dom.announcerRate.value = String(snapshot.rate);
        dom.announcerRateValue.textContent = formatRate(snapshot.rate);
    };

    announcer.onChange(render);

    // Browsers may block speech until a user gesture; unlock on the first
    // explicit interaction only (not every pointerdown/keydown globally).
    const unlockAnnouncer = () => {
        announcer.unlock();
        document.removeEventListener("pointerdown", unlockAnnouncer);
        document.removeEventListener("keydown", unlockAnnouncer);
    };
    document.addEventListener("pointerdown", unlockAnnouncer, {
        passive: true,
        once: true,
    });
    document.addEventListener("keydown", unlockAnnouncer, { once: true });

    render(announcer.getState());
    // Push current host announcer config to room so players can match voice/rate.
    void syncRoomAnnouncerSettings();

    dom.announcerToggle.addEventListener("click", () => {
        announcer.unlock();
        announcer.setEnabled(!announcer.getSettings().enabled);
    });

    dom.announcerTestBtn.addEventListener("click", () => {
        announcer.unlock();
        announcer.testVoice();
    });

    dom.announcerVoice.addEventListener("change", () => {
        announcer.setVoiceURI(dom.announcerVoice.value);
        void syncRoomAnnouncerSettings();
    });

    dom.announcerRate.addEventListener("input", () => {
        const rate = announcer.setRate(dom.announcerRate.value);
        dom.announcerRateValue.textContent = formatRate(rate);
    });

    dom.announcerRate.addEventListener("change", () => {
        void syncRoomAnnouncerSettings();
    });
}

async function persistModeDraft() {
    if (!state.roomCode || state.closing || state.fatal) return;
    const mode = normalizeMode(state.modeDraft);
    const pattern =
        mode === "pattern" ? normalizePattern(state.patternDraft) : [];
    const multipleWinners = state.multipleWinnersDraft !== false;
    try {
        await backend.update(`rooms/${state.roomCode}`, { mode, pattern, multipleWinners });
    } catch {
        showToast("Could not save the game mode. Try again.", "error");
    }
}

function showToast(message, tone = "info", opts = {}) {
    const sticky = Boolean(opts.sticky);
    const durationMs = Number(opts.durationMs ?? 3600);
    // While a BINGO claim window is open, keep its countdown toast on screen;
    // other toasts wait until the window closes.
    if (state.claimWindowToastKey && !opts.claimToast) {
        state.queuedToast = { message, tone, opts };
        return;
    }
    clearTimeout(state.toastTimer);
    dom.hostToast.textContent = message;
    dom.hostToast.dataset.tone = tone;
    dom.hostToast.classList.add("is-visible");
    if (!sticky) {
        state.toastTimer = setTimeout(
            () => {
                dom.hostToast.classList.remove("is-visible");
            },
            Math.max(0, durationMs),
        );
    } else {
        state.toastTimer = null;
    }
}

function flushQueuedToast() {
    const queued = state.queuedToast;
    state.queuedToast = null;
    if (!queued) return;
    window.setTimeout(() => {
        showToast(queued.message, queued.tone, queued.opts);
    }, 220);
}

function hideToast() {
    clearTimeout(state.toastTimer);
    state.toastTimer = null;
    dom.hostToast?.classList.remove("is-visible");
}

function stopTimers() {
    clearTimeout(state.autoTimer);
    state.autoTimer = null;
    clearInterval(state.countdownTimer);
    state.countdownTimer = null;
    clearTimeout(state.toastTimer);
    state.toastTimer = null;
    clearTimeout(state.claimWindowTimer);
    state.claimWindowTimer = null;
    clearTimeout(state.drawLockTimer);
    state.drawLockTimer = null;
    state.drawLockUntil = 0;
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
    clearInterval(state.heartbeatTimer);
    state.heartbeatTimer = null;
}

function startHostHeartbeat() {
    clearInterval(state.heartbeatTimer);
    state.heartbeatTimer = null;
    if (!state.roomCode || HOST_GRACE_MS <= 0) return;

    const interval = Math.max(1000, Math.floor(HOST_GRACE_MS / 3));
    state.heartbeatTimer = setInterval(() => {
        if (
            !state.roomCode ||
            state.closing ||
            state.fatal ||
            state.skipUnloadGuard
        )
            return;
        void Promise.resolve(
            backend.heartbeatHost?.(state.roomCode, state.hostId),
        ).catch(() => {});
    }, interval);
}

function updateConnectionPill(connected) {
    if (connected) state.everConnected = true;
    // The first HTTP probe can run before the local server finishes booting.
    // Retry once the WebSocket is up so the QR/link still switches to the LAN IP.
    if (connected && !state.lanDetected) void detectPublicOrigin();
    if (!dom.connectionPill) return;
    dom.connectionPill.hidden = connected || !state.everConnected;
}

function showFatal(message, title = "This room isn’t here anymore.") {
    if (state.closing) return;
    state.fatal = true;
    stopTimers();
    detachRoomListeners();
    dom.winnerOverlay.hidden = true;
    const titleNode = dom.hostFatal.querySelector("h1");
    const copy = dom.hostFatal.querySelector("p");
    if (titleNode) titleNode.textContent = title;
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
            status: "lobby",
            mode: "classic",
            pattern: [],
            multipleWinners: true,
            gameNumber: 1,
            round: 1,
            playerCount: 0,
            drawn: [],
            current: null,
            drawMode: "auto",
            autoRunning: false,
            timer: {
                intervalSec: DEFAULT_INTERVAL_SEC,
                lastDrawAt: null,
                nextDrawAt: null,
                pausedRemainingMs: 0,
            },
            claim: null,
            claimWindow: null,
            claimRequests: {},
            roundWinners: {},
            waitlist: {},
            music: {
                enabled: true,
                positionSec: 0,
                updatedAt: createdAt,
                track: "/audio/bgm/elevator-music.mp3",
            },
            startedAt: null,
            pausedAt: null,
            pausedTotalMs: 0,
            finishedAt: null,
            hostDisconnectedAt: null,
        };

        const result = await backend.createRoom(
            code,
            state.hostId,
            initialRoom,
        );
        if (result.ok) return code;

        if (result.error === "rooms_full") {
            throw new Error(ROOMS_FULL_MESSAGE);
        }
        if (result.error === "auth") {
            throw new Error(
                "Firebase sign-in is unavailable. In Firebase Console → Authentication → Sign-in method, enable Anonymous, then reload.",
            );
        }
        if (result.error !== "code_taken") {
            throw new Error(
                backend?.name === "firebase"
                    ? `Firebase rejected the room write (${result.error ?? "unknown error"}). Check the published RTDB rules and Anonymous Auth, then reload.`
                    : "The room could not be created. Check that `npm run dev` is running and reload.",
            );
        }
        // Only a taken code is worth regenerating; anything else is a real failure.
    }

    throw new Error(
        "Could not find an available room code. Please reload and try again.",
    );
}

function ownsRoom(room) {
    if (!room) return false;
    const ids = [room.hostAuthUid, room.hostId].filter(Boolean);
    if (ids.length === 0) return false;
    return ids.includes(state.hostId);
}

async function openExistingRoom(code) {
    state.hostId = getHostId();
    const room = await backend.get(`rooms/${code}`);

    // A reload keeps the room alive for HOST_GRACE_MS. If the room survived,
    // the same host id reclaims it; a missing room means the grace period ran
    // out, and init() opens a fresh room instead of stranding the host.
    if (!room) return "missing";
    if (!ownsRoom(room)) return "forbidden";
    return "ok";
}

function subscribeToConnection() {
    if (state.connectionUnsub) state.connectionUnsub();

    state.connectionUnsub = backend.onStatus((connected) => {
        updateConnectionPill(connected);
        if (!connected || state.closing || state.fatal || !state.roomCode)
            return;

        void (async () => {
            try {
                const room = await backend.get(`rooms/${state.roomCode}`);
                if (!room) {
                    showFatal(
                        "This room was cleaned up while you were away. Start a new one from the lobby.",
                    );
                    return;
                }
                if (!ownsRoom(room)) {
                    showFatal(
                        "This browser is not the host for that room anymore.",
                    );
                    return;
                }
                startHostHeartbeat();
            } catch {
                // The status listener will fire again after a reconnect.
            }
        })();
    });

    backend.registerHostPresence(state.roomCode);
    startHostHeartbeat();
}

function attachRoom(code) {
    state.roomCode = code;
    state.poolReady = false;
    state.pool = [];
    state.playerRenderKey = "";
    state.historyRenderKey = "";
    state.lastBallNumber = null;
    state.gameNumber = null;
    state.modeDraft = null;
    state.patternDraft = [];
    state.multipleWinnersDraft = true;

    const url = new URL(window.location.href);
    if (url.searchParams.get("room") !== code) {
        url.searchParams.set("room", code);
        history.replaceState({}, "", url);
    }

    if (state.roomUnsub) state.roomUnsub();
    state.roomUnsub = backend.subscribe(`rooms/${code}`, (room) => {
        if (state.closing) return;
        if (!room) {
            showFatal(
                "The room was closed. Head back to the lobby to start another game.",
            );
            return;
        }
        if (!ownsRoom(room)) {
            showFatal("This browser is not the host for that room anymore.");
            return;
        }
        handleRoomSnapshot(room);
    });

    subscribeToConnection();
    updateJoinDetails();
    // Push the host's saved announcer settings to the new/reclaimed room so
    // players can match the voice even if the host never touches the picker.
    void syncRoomAnnouncerSettings();
    // Publish a fresh music anchor so joining players can sync to host timestamp.
    void syncRoomMusicState({ enabled: state.bgm?.isEnabled?.() ?? true, reanchor: true });
}

function handleRoomSnapshot(room) {
    state.room = room;
    state.lastRoom = room;

    const drawn = new Set(Array.isArray(room.drawn) ? room.drawn : []);
    const roomGameNumber = Number(room.gameNumber ?? 1);
    if (!state.poolReady || state.gameNumber !== roomGameNumber) {
        state.pool = shuffle(
            ALL_NUMBERS.filter((number) => !drawn.has(number)),
        );
        state.poolReady = true;
        state.gameNumber = roomGameNumber;
    } else {
        state.pool = state.pool.filter((number) => !drawn.has(number));
    }

    if (state.modeDraft === null) {
        state.modeDraft = normalizeMode(room.mode);
        state.patternDraft = normalizePattern(room.pattern);
        state.multipleWinnersDraft = room.multipleWinners !== false;
    }
    // Keep draft in sync with room outside lobby so the locked card reflects reality.
    if (room.status !== "lobby") {
        state.modeDraft = normalizeMode(room.mode);
        state.patternDraft = normalizePattern(room.pattern);
        state.multipleWinnersDraft = room.multipleWinners !== false;
    }

    const gameNumber = Number(room?.gameNumber ?? 1);
    if (state.gameNumberAnnounced !== gameNumber) {
        // New game: reset win tracker so winners for this game can be announced once.
        state.winTracker = { primed: false, seen: new Set() };
        state.gameNumberAnnounced = gameNumber;
    }
    if (!state.winTracker.primed) {
        maybeAnnounceWin(room, { prime: true });
    } else {
        maybeAnnounceWin(room);
    }
    render();
    renderClaimWindowToast(room);
    scheduleAutoDraw();
    scheduleHostClaimClose(room);
    void maybeHandleClaimRequests(room);

    if (Date.now() - state.clockSyncedAt > 15_000) {
        void syncServerClock().then(updateElapsed);
    }
}

function updateJoinDetails() {
    if (!state.roomCode) return;
    dom.roomCodeDisplay.textContent = state.roomCode;
    dom.joinCode.textContent = state.roomCode;
    dom.joinCode.setAttribute("aria-label", `Room code ${state.roomCode}`);

    if (state.joinRenderedFor === state.roomCode) return;
    state.joinRenderedFor = state.roomCode;
    const joinUrl = buildJoinUrl(state.roomCode);
    dom.joinUrlDisplay.textContent = joinUrl;
    dom.copyJoinBtn.dataset.url = joinUrl;
    renderQr(joinUrl);
}

async function renderQr(joinUrl) {
    const token = ++state.qrToken;
    if (!dom.roomQr || !dom.qrLoading) return;
    dom.roomQr.classList.remove("is-ready");
    dom.qrLoading.hidden = false;
    dom.qrLoading.textContent = "Making the magic square?";

    try {
        const dataUrl = await QRCode.toDataURL(joinUrl, {
            width: 480,
            margin: 2,
            errorCorrectionLevel: "M",
            color: { dark: "#171a3a", light: "#fffdf8" },
        });
        if (token !== state.qrToken) return;
        dom.roomQr.onload = () => {
            if (token !== state.qrToken) return;
            dom.roomQr.classList.add("is-ready");
            dom.qrLoading.hidden = true;
        };
        dom.roomQr.src = dataUrl;
    } catch {
        if (token !== state.qrToken) return;
        dom.qrLoading.textContent = "QR unavailable — share the link below.";
    }
}

function render() {
    const room = state.room;
    if (!room) return;
    const inLobby = room.status === "lobby";
    if (dom.lobbyView) dom.lobbyView.hidden = !inLobby;
    if (dom.gameView) dom.gameView.hidden = inLobby;
    updateJoinDetails();
    renderRound(room);
    renderPlayers(room);
    renderBoard(room);
    renderCurrentBall(room);
    renderHistory(room);
    renderModePicker(room);
    renderControls(room);
    renderOverlay(room);
    updateCountdown();
    updateElapsed();
}

function renderModePicker(room) {
    const inLobby = room.status === "lobby";
    dom.modeCard.hidden = false;
    dom.modeCard.classList.toggle("is-locked", !inLobby);
    if (dom.modeLockNote)
        dom.modeLockNote.textContent = inLobby
            ? "Choose before start"
            : "Locked";
    const mode = normalizeMode(state.modeDraft);
    const pattern = normalizePattern(state.patternDraft);

    dom.modePicker.querySelectorAll("[data-mode]").forEach((button) => {
        const active = button.dataset.mode === mode;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
        button.disabled = !inLobby;
    });

    dom.patternEditor.hidden = mode !== "pattern";
    state.patternButtons.forEach((button) => {
        const index = Number(button.dataset.index);
        const selected = pattern.includes(index);
        button.classList.toggle("is-on", selected);
        button.setAttribute("aria-pressed", String(selected));
        button.disabled = !inLobby;
    });

    const valid = isValidPattern(pattern);
    dom.clearPatternBtn.disabled = !inLobby || pattern.length === 0;
    if (dom.randomPatternBtn)
        dom.randomPatternBtn.disabled = !inLobby || mode !== "pattern";
    dom.patternHint.classList.toggle("is-error", mode === "pattern" && !valid);
    dom.patternHint.textContent =
        mode === "pattern" && !valid
            ? "Pick at least one cell besides the free center so the game can’t be won instantly."
            : "Tap cells to build a pattern. The free center counts if selected.";

    const showMultiWinnerRule = mode !== "classic";
    if (dom.multipleWinnersRow) {
        dom.multipleWinnersRow.hidden = !showMultiWinnerRule;
        dom.multipleWinnersRow.classList.toggle("is-disabled", !inLobby);
    }
    if (dom.multipleWinnersToggle) {
        dom.multipleWinnersToggle.checked = state.multipleWinnersDraft !== false;
        dom.multipleWinnersToggle.disabled = !inLobby || !showMultiWinnerRule;
    }
    if (dom.multipleWinnersNote) {
        dom.multipleWinnersNote.textContent =
            state.multipleWinnersDraft !== false
                ? "Line/Blackout/Pattern: first BINGO opens a 10s window. Round ends when 3 winners claim (or everyone has). If fewer than 3, play resumes."
                : "Line/Blackout/Pattern: first BINGO opens a 10s window. When it closes, the round ends with whoever called BINGO (even 1).";
    }

    const playerCount = Number(
        room.playerCount ?? Object.keys(room.players ?? {}).length,
    );
    const canStartLobby =
        inLobby &&
        playerCount > 0 &&
        (mode !== "pattern" || valid) &&
        !state.fatal &&
        !state.closing;
    dom.startGameBtn.disabled = !canStartLobby;
    dom.startGameBtn.title = !inLobby
        ? ""
        : playerCount === 0
          ? "Wait for at least one player to join."
          : mode === "pattern" && !valid
            ? "Choose at least one cell besides the free center."
            : "";
}

function renderRound(room) {
    const mode = normalizeMode(room.mode);
    const singleRound = isSingleRoundMode(mode);
    const meta = getRoundMeta(room.round);
    const modeMeta = getModeMeta(mode);
    const roundName = getRoundName(mode, room.round);
    const status = room.status;
    const stateLabels = {
        lobby: "Lobby",
        playing: "Playing",
        paused: "Paused",
        roundOver: "Round over",
        finished: "Finished",
    };

    dom.gameStatePill.textContent = stateLabels[status] ?? "Lobby";
    dom.gameStatePill.dataset.state = status;

    const pattern = normalizePattern(room.pattern);
    const showPattern = mode === "pattern" && status !== "lobby";
    dom.hostPatternPreviewWrap.hidden = !showPattern;
    if (showPattern) renderMiniPattern(dom.hostPatternPreview, pattern);

    if (status === "lobby") {
        dom.roundKicker.textContent = "Waiting room";
        dom.roundName.textContent = "Set the scene";
        dom.roundDescription.textContent =
            room.playerCount > 0
                ? `${modeMeta.name} · ${room.playerCount} ${
                      room.playerCount === 1 ? "player is" : "players are"
                  } in. Start when everyone has a card.`
                : `${modeMeta.name} · Share the room code and start when your players are ready.`;
        return;
    }

    if (status === "paused") {
        dom.roundKicker.textContent = `${singleRound ? modeMeta.shortName : meta.kicker} · Paused`;
        dom.roundName.textContent = roundName;
        dom.roundDescription.textContent = `Game paused. ${
            singleRound ? modeMeta.description : meta.description
        }`;
        return;
    }

    if (status === "roundOver") {
        const names = winnerNames(currentWinners(room));
        dom.roundKicker.textContent = "Round complete";
        dom.roundName.textContent = roundName;
        if (names.length > 0) {
            dom.roundDescription.textContent = singleRound
                ? `${names.join(", ")} won ${modeMeta.name}.`
                : `${names.join(", ")} called BINGO! Start the next round when you're ready.`;
        } else {
            dom.roundDescription.textContent =
                "Checking the winning cards against the called numbers...";
        }
        return;
    }

    if (status === "finished") {
        const names = winnerNames(currentWinners(room));
        dom.roundKicker.textContent = "Final scores";
        dom.roundName.textContent = "That's a wrap";
        dom.roundDescription.textContent = singleRound
            ? `${names.join(", ") || "A player"} won ${modeMeta.name}. Start another game when you're ready.`
            : "All three rounds are in the books. What a night.";
        return;
    }

    dom.roundKicker.textContent = singleRound
        ? "Single-round game"
        : meta.kicker;
    dom.roundName.textContent = roundName;
    dom.roundDescription.textContent = singleRound
        ? modeMeta.description
        : meta.description;
}

function renderPlayers(room) {
    const players = Object.entries(room.players ?? {}).sort(
        ([, a], [, b]) => Number(a.joinedAt ?? 0) - Number(b.joinedAt ?? 0),
    );
    const waitlist = Object.entries(room.waitlist ?? {})
        .filter(([, entry]) => entry && typeof entry === "object")
        .sort(
            ([aId, a], [bId, b]) =>
                Number(a.joinedAt ?? 0) - Number(b.joinedAt ?? 0) ||
                String(aId).localeCompare(String(bId)),
        );
    const count = Number(room.playerCount ?? players.length ?? 0);
    const seatsOpen = Math.max(0, MAX_PLAYERS - count);

    dom.playerCountDisplay.textContent = String(count);
    if (dom.playerChipLabel) {
        dom.playerChipLabel.textContent = `/ ${MAX_PLAYERS} players${waitlist.length ? ` · ${waitlist.length} waiting` : ""}`;
    }
    const summaryText = `Players ${count}/${MAX_PLAYERS}${waitlist.length ? ` · Waitlist ${waitlist.length}` : ""}`;
    dom.playerTotal.textContent = summaryText;
    if (dom.waitlistCount)
        dom.waitlistCount.textContent = String(waitlist.length);
    if (dom.lobbyPlayerCount)
        dom.lobbyPlayerCount.textContent = `${count}/${MAX_PLAYERS}`;
    if (dom.lobbyPlayerMeta)
        dom.lobbyPlayerMeta.textContent = `Waitlist ${waitlist.length} | ${seatsOpen} seats open`;

    const status = room.status;
    const canKickAll =
        (status === "paused" || status === "lobby") &&
        !state.kickingAllPlayers &&
        !state.kickingPlayerId &&
        (players.length > 0 || waitlist.length > 0);
    const kickAllLabel = state.kickingAllPlayers
        ? "Kicking everyone..."
        : "Kick All";
    const kickAllTitle = state.kickingAllPlayers
        ? "Removing all players"
        : status === "paused" || status === "lobby"
          ? ""
          : "Pause the game to kick all players";
    for (const btn of [dom.kickAllLobbyBtn, dom.kickAllGameBtn]) {
        if (!btn) continue;
        btn.disabled = !canKickAll;
        btn.textContent = kickAllLabel;
        btn.title = kickAllTitle;
    }

    const renderKey = `${status}|${state.kickingPlayerId ?? ""}|${state.kickingAllPlayers ? "1" : "0"}|${count}|${players.map(([id, player]) => `${id}:${player.name}`).join("|")}|${waitlist
        .map(([id, entry]) => `${id}:${entry.name}`)
        .join("|")}`;
    if (renderKey === state.playerRenderKey) return;
    state.playerRenderKey = renderKey;

    function buildPlayerRows(target, emptyText) {
        target.replaceChildren();
        if (players.length === 0) {
            const empty = document.createElement("p");
            empty.className = "empty-note";
            empty.textContent = emptyText;
            target.append(empty);
            return;
        }
        players.forEach(([id, player], index) => {
            const row = document.createElement("div");
            row.className = "player-row";
            const avatar = document.createElement("span");
            avatar.className = "player-avatar";
            avatar.style.setProperty(
                "--avatar-color",
                AVATAR_COLORS[index % AVATAR_COLORS.length],
            );
            avatar.textContent = getPlayerInitial(player.name);
            const name = document.createElement("span");
            name.className = "player-name";
            name.textContent = player.name ?? "Player";
            const kick = document.createElement("button");
            kick.type = "button";
            kick.className = "player-kick";
            kick.dataset.kickPlayer = id;
            kick.dataset.kickName = normalizeName(player.name) || "Player";
            const canKick = status === "paused" || status === "lobby";
            kick.textContent =
                state.kickingPlayerId === id ? "Kicking..." : "Kick";
            kick.disabled = state.kickingPlayerId === id || !canKick;
            kick.title = canKick ? "" : "Pause the game to kick players";
            kick.setAttribute(
                "aria-label",
                `Kick ${normalizeName(player.name) || "player"}`,
            );
            row.append(avatar, name, kick);
            target.append(row);
        });
    }

    buildPlayerRows(
        dom.playerList,
        "No players yet. The room is ready when they are.",
    );
    if (dom.lobbyPlayerList)
        buildPlayerRows(
            dom.lobbyPlayerList,
            "No players yet. Share the code to start filling the room.",
        );

    function renderWaitlist(target, block) {
        if (!target) return;
        target.replaceChildren();
        if (block) block.hidden = waitlist.length === 0;
        waitlist.forEach(([id, entry]) => {
            const row = document.createElement("div");
            row.className = "waitlist-row";
            const avatar = document.createElement("span");
            avatar.className = "player-avatar";
            avatar.textContent = getPlayerInitial(entry.name);
            const name = document.createElement("span");
            name.className = "player-name";
            name.textContent = entry.name ?? "Player";
            const badge = document.createElement("span");
            badge.className = "waitlist-badge";
            badge.textContent = "Waiting";
            const kick = document.createElement("button");
            kick.type = "button";
            kick.className = "player-kick";
            kick.dataset.kickPlayer = id;
            kick.dataset.kickName = normalizeName(entry.name) || "Player";
            const canKick =
                (status === "paused" || status === "lobby") &&
                !state.kickingAllPlayers;
            kick.textContent =
                state.kickingPlayerId === id || state.kickingAllPlayers
                    ? "Kicking..."
                    : "Kick";
            kick.disabled =
                state.kickingAllPlayers ||
                state.kickingPlayerId === id ||
                !canKick;
            kick.title = canKick ? "" : "Pause the game to kick players";
            row.setAttribute(
                "aria-label",
                `${normalizeName(entry.name) || "Player"}, waiting`,
            );
            row.append(avatar, name, badge, kick);
            target.append(row);
        });
    }
    renderWaitlist(dom.lobbyWaitlistList, dom.lobbyWaitlistBlock);
    renderWaitlist(dom.waitlistList, dom.gameWaitlistBlock);
}

function renderBoard(room) {
    const drawn = new Set(Array.isArray(room.drawn) ? room.drawn : []);
    state.boardCells.forEach((cell, number) => {
        const called = drawn.has(number);
        cell.classList.toggle("is-called", called);
        cell.setAttribute(
            "aria-label",
            `${numberToLetter(number)} ${number}${called ? ", called" : ""}`,
        );
    });
}

function renderCurrentBall(room) {
    const current = room.current;
    const hasBall = Boolean(
        current &&
        Number.isInteger(current.number) &&
        Number.isInteger(room.drawn?.length),
    );

    if (!hasBall) {
        dom.currentBall.classList.add("is-empty");
        dom.currentBall.classList.remove("is-popping");
        dom.currentBall.removeAttribute("data-letter");
        dom.currentLetter.textContent = "?";
        dom.currentNumber.textContent = "--";
        dom.currentBallNote.textContent =
            room.status === "lobby"
                ? "The first ball is waiting for its cue."
                : "No ball has been called yet.";
        state.lastBallNumber = null;
        return;
    }

    const letter = current.letter || numberToLetter(current.number);
    dom.currentBall.classList.remove("is-empty");
    dom.currentBall.dataset.letter = letter;
    dom.currentLetter.textContent = letter;
    dom.currentNumber.textContent = String(current.number);

    if (state.lastBallNumber !== current.number) {
        state.lastBallNumber = current.number;
        dom.currentBall.classList.remove("is-popping");
        void dom.currentBall.offsetWidth;
        dom.currentBall.classList.add("is-popping");
    }

    const ballNumber = Array.isArray(room.drawn) ? room.drawn.length : 0;
    const suffix =
        room.status === "finished"
            ? "Final call."
            : room.status === "roundOver"
              ? "The round is in the books."
              : `${ballNumber} of 75 called.`;
    dom.currentBallNote.textContent = `${suffix}`;
}

function renderHistory(room) {
    const drawn = Array.isArray(room.drawn) ? room.drawn : [];
    const renderKey = drawn.join(",");
    if (renderKey === state.historyRenderKey) {
        dom.historyCount.textContent = `${drawn.length} called`;
        return;
    }
    state.historyRenderKey = renderKey;
    dom.historyCount.textContent = `${drawn.length} called`;
    dom.historyList.replaceChildren();

    if (drawn.length === 0) {
        const empty = document.createElement("p");
        empty.className = "empty-note";
        empty.textContent = "No numbers called yet.";
        dom.historyList.append(empty);
        return;
    }

    drawn
        .slice(-10)
        .reverse()
        .forEach((number) => {
            const ball = document.createElement("span");
            ball.className = "history-ball";
            ball.dataset.letter = numberToLetter(number);
            ball.setAttribute("aria-label", formatBall(number));

            const letter = document.createElement("small");
            letter.textContent = numberToLetter(number);
            ball.append(letter, document.createTextNode(String(number)));
            dom.historyList.append(ball);
        });
}

function getControlAvailability(room = state.room) {
    const status = room?.status ?? "lobby";
    const drawMode = room?.drawMode === "manual" ? "manual" : "auto";
    const autoRunning = drawMode === "auto" && room?.autoRunning === true;
    const noBalls = state.pool.length === 0;
    const drawLocked = Date.now() < state.drawLockUntil;
    const claimHold = claimWindowPending(room);
    const busy =
        state.drawInFlight ||
        drawLocked ||
        state.fatal ||
        claimHold ||
        Boolean(room?.claim);

    return {
        status,
        drawMode,
        autoRunning,
        manualDrawEnabled:
            status === "playing" && !noBalls && !busy && drawMode === "manual",
        autoStartEnabled:
            status === "playing" &&
            !noBalls &&
            !busy &&
            drawMode === "auto" &&
            !autoRunning,
        pauseEnabled:
            (status === "playing" || status === "paused") &&
            !state.fatal &&
            !claimHold,
        overlayOpen: !dom.winnerOverlay.hidden,
    };
}

function renderControls(room) {
    const controls = getControlAvailability(room);
    const { status, drawMode, autoRunning } = controls;
    const mode = normalizeMode(room.mode);
    const canStartNext =
        status === "roundOver" &&
        mode === "classic" &&
        Number(room.round) < 3 &&
        currentWinners(room).length >= requiredWinnerCount(room);

    dom.startGameBtn.hidden = status !== "lobby";
    dom.nextRoundBtn.hidden = !canStartNext;
    if (canStartNext) {
        dom.nextRoundBtn.textContent = `Start ${getRoundMeta(Number(room.round) + 1).name}`;
    }

    const noBalls = state.pool.length === 0;
    const playerCount = Number(
        room.playerCount ?? Object.keys(room.players ?? {}).length,
    );
    const pattern = normalizePattern(room.pattern);
    const canStartLobby =
        status === "lobby" &&
        playerCount > 0 &&
        (mode !== "pattern" || pattern.length > 0) &&
        !state.fatal &&
        !state.closing;
    dom.startGameBtn.disabled = !canStartLobby;
    dom.startGameBtn.title =
        status !== "lobby"
            ? ""
            : playerCount === 0
              ? "Wait for at least one player to join."
              : mode === "pattern" && pattern.length === 0
                ? "Choose a pattern first."
                : "";

    dom.drawBtn.disabled = !controls.manualDrawEnabled;
    dom.drawBtn.title =
        drawMode === "auto"
            ? "Switch to Manual to draw one ball at a time."
            : "";

    dom.startAutoBtn.hidden = drawMode !== "auto";
    dom.startAutoBtn.disabled = !controls.autoStartEnabled;
    dom.startAutoLabel.textContent = autoRunning
        ? "Auto drawing"
        : "Start Auto Draw";
    dom.startAutoBtn.title = autoRunning
        ? "Auto-draw is already running."
        : "Call the first ball and start the countdown.";
    if (autoRunning) {
        dom.startAutoBtn.classList.add("is-running");
    } else {
        dom.startAutoBtn.classList.remove("is-running");
    }

    dom.controlsCard?.classList.remove("is-sticky");
    if (dom.restartGameBtn) {
        dom.restartGameBtn.hidden = status === "lobby";
        dom.restartGameBtn.disabled = status === "lobby" || state.fatal;
    }

    dom.pauseBtn.disabled = !controls.pauseEnabled;
    dom.pauseBtnLabel.textContent = status === "paused" ? "Resume" : "Pause";

    dom.drawModeValue.textContent = drawMode === "manual" ? "Manual" : "Auto";
    dom.drawModeToggle
        .querySelectorAll("[data-draw-mode]")
        .forEach((button) => {
            const active = button.dataset.drawMode === drawMode;
            button.classList.toggle("is-active", active);
            button.setAttribute("aria-pressed", String(active));
            button.disabled = status === "finished" || state.fatal;
        });
    if (dom.intervalControl) {
        dom.intervalControl.hidden = drawMode === "manual";
    }

    const serverInterval = clampIntervalSec(
        room.timer?.intervalSec ?? DEFAULT_INTERVAL_SEC,
    );
    if (document.activeElement !== dom.intervalRange) {
        dom.intervalRange.value = String(serverInterval);
    }
    dom.intervalValue.textContent = `${clampIntervalSec(dom.intervalRange.value)}s`;
    dom.intervalRange.disabled = status === "finished" || state.fatal;
    dom.intervalHint.textContent = "The next ball drops when the timer ends.";

    if (claimWindowOpen(room)) {
        const count = currentWinners(room).length;
        const mode = normalizeMode(room.mode);
        const multi = mode !== "classic" && room.multipleWinners !== false;
        dom.controlHint.textContent = multi
            ? `Claim window open — ${count}/${requiredWinnerCount(room)} winners accepted. Drawing is paused until it closes.`
            : `Claim window open — ${count} winner${count === 1 ? "" : "s"} accepted. The round ends when the window closes.`;
    } else if (claimWindowPending(room)) {
        dom.controlHint.textContent = "Closing the claim window…";
    } else if (status === "lobby") {
        dom.controlHint.textContent =
            "Players can join while the room is in the lobby. Pick a mode, then start the game.";
    } else if (status === "paused") {
        dom.controlHint.textContent =
            drawMode === "auto"
                ? "Everything is frozen. Resume to continue the auto-draw countdown."
                : "Everything is frozen. Resume when the room is ready to draw again.";
    } else if (status === "roundOver") {
        dom.controlHint.textContent = canStartNext
            ? "The winners are locked in. Start the next round when the room is ready."
            : "Closing the claim window…";
    } else if (status === "finished") {
        dom.controlHint.textContent =
            "Final scores are in. Start another game or close the room.";
    } else if (noBalls) {
        dom.controlHint.textContent = "All 75 balls have been called.";
    } else if (drawMode === "manual") {
        dom.controlHint.textContent =
            "Manual draw: press Draw to call exactly one ball. No timer is running.";
    } else if (autoRunning && typeof room.timer?.nextDrawAt === "number") {
        dom.controlHint.textContent =
            "Auto-draw is live. Pause freezes the countdown.";
    } else {
        dom.controlHint.textContent =
            "Press Start Auto Draw to call the first ball and begin the countdown.";
    }
}

function makeSummaryRows(roundWinners) {
    const rows = getWinnersByRound(roundWinners);
    return rows.map(({ roundName, winners }) => {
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

function renderWinnerNames(names) {
    const visibleNames = names.length > 0 ? names : ["—"];
    dom.summaryList.replaceChildren(...makeWinnerNameRows(visibleNames));
    dom.summaryList.classList.add("is-winners-only");
    dom.summaryList.hidden = false;
}

function renderRoundSummary(roundWinners) {
    dom.summaryList.classList.remove("is-winners-only");
    dom.summaryList.replaceChildren(...makeSummaryRows(roundWinners));
    dom.summaryList.hidden = false;
}

function hideOverlayExtras() {
    dom.summaryList.replaceChildren();
    dom.summaryList.classList.remove("is-winners-only");
    dom.summaryList.hidden = true;
    if (dom.claimWinnerList) {
        dom.claimWinnerList.hidden = true;
        dom.claimWinnerList.replaceChildren();
    }
    dom.overlayPatternPreview.hidden = true;
    dom.overlayPatternGrid.replaceChildren();
    dom.overlayAgainBtn.hidden = true;
    dom.overlayNextBtn.hidden = true;
    dom.overlayCloseBtn.hidden = true;
}

function renderOverlay(room) {
    const status = room.status;
    const mode = normalizeMode(room.mode);
    const singleRound = isSingleRoundMode(mode);
    const meta = getRoundMeta(room.round);
    const modeMeta = getModeMeta(mode);
    const winners = currentWinners(room);
    const names = winnerNames(winners);
    const nextMeta =
        !singleRound && Number(room.round) < 3
            ? getRoundMeta(Number(room.round) + 1)
            : null;

    if (claimWindowOpen(room)) {
        const closesAt = Number(room.claimWindow?.closesAt);
        const seconds = Math.max(0, Math.ceil((closesAt - serverNow()) / 1000));
        dom.winnerOverlay.hidden = false;
        hideOverlayExtras();
        dom.overlayEyebrow.textContent = `${meta.name} claim window`;
        dom.overlayTitle.textContent =
            names.length > 0
                ? `BINGO called! ${seconds}s to claim`
                : "BINGO claim window";
        dom.overlayMessage.textContent =
            "Drawing is paused. Other eligible players can still call BINGO.";
        // The centered title is the only timer on this overlay.
        return;
    }

    if (claimWindowPending(room)) {
        dom.winnerOverlay.hidden = false;
        hideOverlayExtras();
        dom.overlayEyebrow.textContent = "Closing claim window";
        dom.overlayTitle.textContent = "Wrapping up the winners…";
        dom.overlayMessage.textContent =
            "The last accepted BINGOs are being locked into the scoreboard.";
        return;
    }

    if (status === "finished") {
        dom.winnerOverlay.hidden = false;
        hideOverlayExtras();
        dom.overlayAgainBtn.hidden = false;
        dom.overlayCloseBtn.hidden = false;

        if (mode === "classic") {
            dom.overlayEyebrow.textContent = "Final scores";
            dom.overlayTitle.textContent = "That's a wrap!";
            dom.overlayMessage.textContent =
                "Three rounds, one unforgettable night. Here's who took each crown.";
            renderRoundSummary(room.roundWinners);
        } else {
            const finalNames = winnerNames(
                getRoundWinners(room.roundWinners, room.round),
            );
            dom.overlayEyebrow.textContent = `${modeMeta.name} game`;
            dom.overlayTitle.textContent = "That's a wrap!";
            dom.overlayMessage.textContent = `Here are the players who won ${modeMeta.name}.`;
            renderWinnerNames(finalNames);
            if (mode === "pattern") {
                renderMiniPattern(dom.overlayPatternGrid, room.pattern);
                dom.overlayPatternPreview.hidden = false;
            }
        }
        return;
    }

    if (status === "roundOver") {
        if (names.length > 0 && !singleRound) {
            dom.winnerOverlay.hidden = false;
            hideOverlayExtras();
            dom.overlayEyebrow.textContent = `${meta.name} winners`;
            dom.overlayTitle.textContent = `${names.join(", ")} got ${meta.name}!`;
            dom.overlayMessage.textContent =
                meta.round === 1
                    ? "One line down, one round in the books. Cards and calls carry into DOUBLE."
                    : "Two lines, several winners. BLACKOUT is next — every space on the card.";
            dom.overlayNextBtn.hidden = !nextMeta;
            if (nextMeta)
                dom.overlayNextBtn.textContent = `Start ${nextMeta.name}`;
            dom.summaryList.replaceChildren(
                ...makeSummaryRows(room.roundWinners),
            );
            dom.summaryList.hidden = false;
            return;
        }

        if (singleRound && names.length > 0) {
            dom.winnerOverlay.hidden = false;
            hideOverlayExtras();
            dom.overlayEyebrow.textContent = `${modeMeta.name} game`;
            dom.overlayTitle.textContent = "That's a wrap!";
            dom.overlayMessage.textContent = `Here are the players who won ${modeMeta.name}.`;
            dom.overlayCloseBtn.hidden = false;
            renderWinnerNames(names);
            if (mode === "pattern") {
                renderMiniPattern(dom.overlayPatternGrid, room.pattern);
                dom.overlayPatternPreview.hidden = false;
            }
            return;
        }
    }

    dom.winnerOverlay.hidden = true;
    hideOverlayExtras();
}

function updateElapsed() {
    if (!dom.elapsedValue) return;
    const room = state.room;
    const text = room?.startedAt
        ? formatElapsed(getElapsedMs(room, serverNow()))
        : "0:00";
    if (text === state.elapsedText) return;
    state.elapsedText = text;
    dom.elapsedValue.textContent = text;
}

function updateCountdown() {
    const room = state.room;
    if (!room) return;

    const drawMode = room.drawMode === "manual" ? "manual" : "auto";
    const autoRunning = drawMode === "auto" && room.autoRunning === true;

    dom.countdownCard.classList.remove("is-live", "is-paused", "is-claim");
    if (claimWindowOpen(room)) {
        const closesAt = Number(room.claimWindow?.closesAt);
        const seconds = Math.max(0, Math.ceil((closesAt - serverNow()) / 1000));
        dom.countdownCard.hidden = false;
        dom.countdownCaption.textContent = "Claim window";
        dom.countdownValue.textContent = `${seconds}s`;
        dom.countdownCard.classList.add("is-claim");
        return;
    }

    dom.countdownCard.hidden = drawMode === "manual";
    if (drawMode === "manual") return;

    const status = room.status;

    if (status === "playing") {
        const nextDrawAt = Number(room.timer?.nextDrawAt);
        if (autoRunning && Number.isFinite(nextDrawAt) && nextDrawAt > 0) {
            const seconds = Math.max(
                0,
                Math.ceil((nextDrawAt - serverNow()) / 1000),
            );
            dom.countdownCaption.textContent = "Next draw";
            dom.countdownValue.textContent =
                seconds > 0 ? `${seconds}s` : "Now";
            dom.countdownCard.classList.add("is-live");
        } else {
            dom.countdownCaption.textContent = "Auto draw";
            dom.countdownValue.textContent = "Ready";
        }
        return;
    }

    if (status === "paused") {
        const remaining = Number(room.timer?.pausedRemainingMs);
        dom.countdownCaption.textContent = "Paused";
        dom.countdownValue.textContent =
            autoRunning && Number.isFinite(remaining) && remaining > 0
                ? `${Math.max(1, Math.ceil(remaining / 1000))}s`
                : "Frozen";
        dom.countdownCard.classList.add("is-paused");
        return;
    }

    if (status === "roundOver") {
        dom.countdownCaption.textContent = "Round over";
        dom.countdownValue.textContent = "★";
        return;
    }

    if (status === "finished") {
        dom.countdownCaption.textContent = "Game over";
        dom.countdownValue.textContent = "—";
        return;
    }

    dom.countdownCaption.textContent = "Next draw";
    dom.countdownValue.textContent = "—";
}

function scheduleAutoDraw() {
    clearTimeout(state.autoTimer);
    state.autoTimer = null;

    const room = state.room;
    if (!room || room.status !== "playing" || state.closing || state.fatal)
        return;
    if (room.drawMode !== "auto" || room.autoRunning !== true) return;
    if (claimWindowPending(room) || room.claim) return;
    if (state.pool.length === 0) return;

    const nextDrawAt = Number(room.timer?.nextDrawAt);
    if (!Number.isFinite(nextDrawAt) || nextDrawAt <= 0) return;

    const delay = Math.max(0, nextDrawAt - serverNow());
    state.autoTimer = setTimeout(() => {
        state.autoTimer = null;
        void drawBall("auto");
    }, delay);
}

function holdDrawLock() {
    state.drawLockUntil = Date.now() + DRAW_LOCK_MS;
    clearTimeout(state.drawLockTimer);
    state.drawLockTimer = setTimeout(() => {
        state.drawLockTimer = null;
        state.drawLockUntil = 0;
        if (state.room) renderControls(state.room);
    }, DRAW_LOCK_MS);
}

function ensureWinTracker() {
    if (!state.winTracker || typeof state.winTracker !== "object") {
        state.winTracker = { primed: false, seen: new Set() };
    }
    return state.winTracker;
}

function maybeAnnounceWin(room, { prime = false } = {}) {
    const announcer = state.announcer;
    if (!room) return;
    const tracker = ensureWinTracker();
    if (prime) {
        // Prime from the current snapshot without speaking (no replay on reload/reconnect/first subscribe).
        tracker.primed = false;
        tracker.seen = new Set();
        const decisions = collectNewWinAnnouncements(room, tracker);
        for (const d of decisions) {
            logAnnouncerDecision("skipped", {
                kind: "win",
                reason: "initial-snapshot",
                gameNumber: d.gameNumber,
                round: d.round,
                name: d.name || "",
            });
        }
        return;
    }
    if (!tracker.primed) {
        // Safety: never speak before we have primed from a snapshot.
        maybeAnnounceWin(room, { prime: true });
        return;
    }
    const decisions = collectNewWinAnnouncements(room, tracker);
    for (const d of decisions) {
        if (!d.announce) {
            logAnnouncerDecision("skipped", {
                kind: "win",
                reason: d.reason || "missing-name",
                gameNumber: d.gameNumber,
                round: d.round,
                name: d.name || "",
            });
            continue;
        }
        if (!announcer?.supported) {
            logAnnouncerDecision("skipped", {
                kind: "win",
                reason: "unsupported",
                gameNumber: d.gameNumber,
                round: d.round,
                name: d.name,
            });
            continue;
        }
        if (!announcer.getSettings().enabled) {
            logAnnouncerDecision("skipped", {
                kind: "win",
                reason: "disabled",
                gameNumber: d.gameNumber,
                round: d.round,
                name: d.name,
            });
            continue;
        }
        // Win phrase has priority over any in-flight ball call (announcer handles cancel/priority).
        announcer.announceWin(d.name, {
            gameNumber: d.gameNumber,
            round: d.round,
        });
    }
}

async function syncRoomAnnouncerSettings() {
    if (!state.roomCode || !backend?.setRoomAnnouncer || !state.announcer)
        return;
    try {
        const settings = state.announcer.getSettings();
        const stateNow = state.announcer.getState();
        const selected = (stateNow.voices || []).find(
            (v) => v.voiceURI === settings.voiceURI,
        );
        await backend.setRoomAnnouncer(state.roomCode, {
            voiceURI: settings.voiceURI || "",
            voiceName: selected?.name || "",
            lang: selected?.lang || "",
            rate: settings.rate,
        });
    } catch {
        // Announcer sync is best-effort.
    }
}
function announceDrawnBall(number) {
    const announcer = state.announcer;
    if (!announcer?.supported) return;
    if (state.room?.status === "paused") return;

    const value = Number(number);
    if (!Number.isInteger(value) || value < 1 || value > 75) return;
    announcer.announceBall(numberToLetter(value), value);
}

async function drawBall(source = "manual") {
    if (state.drawInFlight || state.closing || state.fatal) return;

    const room = state.room;
    if (!room || room.status !== "playing") return;
    if (claimWindowPending(room)) return;

    if (source !== "auto" && Date.now() < state.drawLockUntil) return;

    if (state.pool.length === 0) {
        if (source === "manual")
            showToast("Every ball has already been called.", "info");
        clearTimeout(state.autoTimer);
        state.autoTimer = null;
        return;
    }

    state.drawInFlight = true;
    const startedAutoThisAction = source === "auto-start";
    if (source !== "auto") holdDrawLock();
    clearTimeout(state.autoTimer);
    state.autoTimer = null;
    renderControls(room);

    try {
        const chosen = state.pool[0] ?? null;
        if (!chosen) return;

        const intervalSec = clampIntervalSec(
            state.room?.timer?.intervalSec ??
                room.timer?.intervalSec ??
                DEFAULT_INTERVAL_SEC,
        );
        const result = startedAutoThisAction
            ? await backend.startAutoDraw(state.roomCode, chosen, intervalSec)
            : await backend.drawBall(state.roomCode, chosen, intervalSec);

        if (result.ok) {
            state.pool = state.pool.filter((number) => number !== chosen);
            announceDrawnBall(chosen);
            if (startedAutoThisAction) {
                showToast(
                    "Auto-draw started. Pause whenever you need a breather.",
                    "success",
                );
            }
        } else {
            // If we optimistically started auto-running before the server
            // confirmed the first draw, roll that back so the UI doesn't get stuck.
            if (
                startedAutoThisAction &&
                state.room?.autoRunning &&
                !state.room?.current
            ) {
                state.room = {
                    ...state.room,
                    autoRunning: false,
                    timer: { ...(state.room.timer ?? {}), nextDrawAt: null },
                };
            }
            if (result.error === "drawn") {
                state.pool = state.pool.filter((number) => number !== chosen);
            }
            if (source === "manual" || source === "auto-start") {
                const latest = state.room;
                if (
                    latest?.status === "playing" &&
                    !claimWindowPending(latest) &&
                    !latest.claim
                ) {
                    showToast(
                        "The ball couldn’t be drawn. Try again.",
                        "error",
                    );
                }
            }
        }
    } catch (error) {
        console.error("[host] drawBall failed", error);
        if (
            startedAutoThisAction &&
            state.room?.autoRunning &&
            !state.room?.current
        ) {
            state.room = {
                ...state.room,
                autoRunning: false,
                timer: { ...(state.room.timer ?? {}), nextDrawAt: null },
            };
        }
        showToast(
            "Could not draw a ball. Check the connection and try again.",
            "error",
        );
    } finally {
        state.drawInFlight = false;
        renderControls(state.room ?? room);
        scheduleAutoDraw();
    }
}

async function startGame() {
    const room = state.room;
    if (!room || room.status !== "lobby" || state.closing) return;

    const playerCount = Number(
        room.playerCount ?? Object.keys(room.players ?? {}).length,
    );
    if (playerCount <= 0) {
        showToast(
            "Wait for at least one player to join before starting.",
            "error",
        );
        renderControls(room);
        return;
    }

    const mode = normalizeMode(state.modeDraft);
    const pattern = normalizePattern(state.patternDraft);
    if (mode === "pattern" && !isValidPattern(pattern)) {
        showToast(
            "Pick at least one pattern cell besides the free center first.",
            "error",
        );
        return;
    }

    void requestFullscreenSafe();

    try {
        const result = await backend.startGame(
            state.roomCode,
            mode,
            pattern,
            state.multipleWinnersDraft !== false,
        );

        if (result.ok) {
            state.handledClaimRequestKeys.clear();
            state.bgm?.unlock();
            // (Re)anchor music at game start so players can sync to the host's position.
            void syncRoomMusicState({ enabled: state.bgm?.isEnabled?.() ?? true, reanchor: true });
            showToast(
                room.drawMode === "manual"
                    ? "The room is live. Press Draw when you're ready for the first ball."
                    : "The room is live. Press Start Auto Draw when you're ready for the first ball.",
                "success",
            );
        } else if (result.error === "pattern") {
            showToast(
                "Pick at least one pattern cell besides the free center first.",
                "error",
            );
        }
    } catch {
        showToast(
            "Could not start the game. Check the connection and try again.",
            "error",
        );
    }
}

async function startNextRound() {
    const room = state.room;
    if (
        !room ||
        room.status !== "roundOver" ||
        Number(room.round) >= ROUNDS.length
    )
        return;
    if (currentWinners(room).length < requiredWinnerCount(room)) {
        showToast("The winning cards are still being checked.", "info");
        return;
    }

    const intervalSec = clampIntervalSec(
        room.timer?.intervalSec ?? DEFAULT_INTERVAL_SEC,
    );
    const nextNumber =
        room.drawMode === "auto" ? (state.pool[0] ?? null) : null;

    try {
        const result = await backend.startNextRound(
            state.roomCode,
            nextNumber,
            intervalSec,
        );

        if (result.ok) {
            state.handledClaimRequestKeys.clear();
            if (nextNumber) {
                state.pool = state.pool.filter(
                    (number) => number !== nextNumber,
                );
                announceDrawnBall(nextNumber);
            }
            const nextMeta = getRoundMeta(
                Number(result.round ?? room.round + 1),
            );
            showToast(
                `Round ${nextMeta.round} — ${nextMeta.name} is live.`,
                "success",
            );
        }
    } catch {
        showToast(
            "Could not start the next round. Check the connection and try again.",
            "error",
        );
    }
}

async function startAnotherGame() {
    const room = state.room;
    if (
        !room ||
        room.status !== "finished" ||
        state.closing ||
        state.fatal ||
        state.startingAnotherGame
    ) {
        return;
    }

    state.startingAnotherGame = true;
    dom.overlayAgainBtn.disabled = true;

    try {
        const result = await backend.restartGame(state.roomCode);
        if (!result.ok) {
            showToast("Could not start another game. Try again.", "error");
            return;
        }
        state.handledClaimRequestKeys.clear();
        showToast(
            `Game ${result.gameNumber ?? Number(room.gameNumber ?? 1) + 1} is ready. Players keep their seats — start when everyone is set.`,
            "success",
        );
    } catch {
        showToast(
            "Could not start another game. Check the connection and try again.",
            "error",
        );
    } finally {
        state.startingAnotherGame = false;
        dom.overlayAgainBtn.disabled = false;
    }
}

async function restartGame() {
    const room = state.room;
    if (!room || state.closing || state.fatal || state.startingAnotherGame)
        return;

    state.confirmModal?.open({
        eyebrow: "Restart game",
        title: "Start this room over?",
        message:
            "Everyone in the room gets a fresh card and the game returns to the lobby. The room code and game mode stay the same.",
        confirmLabel: "Restart game",
        cancelLabel: "Keep playing",
        tone: "danger",
        onConfirm: async () => {
            state.confirmModal?.close({ restored: false });
            state.startingAnotherGame = true;
            try {
                const result = await backend.restartGame(state.roomCode);
                if (!result.ok) {
                    showToast(
                        "Could not restart the game. Try again.",
                        "error",
                    );
                    return;
                }
                state.handledClaimRequestKeys.clear();
                showToast(
                    `Game ${result.gameNumber ?? 1} is ready. Cards were refreshed.`,
                    "success",
                );
            } catch {
                showToast(
                    "Could not restart the game. Check the connection and try again.",
                    "error",
                );
            } finally {
                state.startingAnotherGame = false;
            }
        },
    });
}

async function setDrawMode(drawMode) {
    const room = state.room;
    if (!room || state.closing || state.fatal) return;

    const mode = drawMode === "manual" ? "manual" : "auto";
    if ((room.drawMode === "manual" ? "manual" : "auto") === mode) return;

    try {
        const result = await backend.setDrawMode(state.roomCode, mode);
        if (!result.ok) {
            showToast("Could not change the draw mode. Try again.", "info");
            return;
        }
        showToast(
            mode === "manual"
                ? "Manual draw on. Press Draw for one ball at a time."
                : "Auto draw selected. Press Start Auto Draw when you’re ready.",
            "success",
        );
    } catch {
        showToast(
            "Could not change the draw mode. Check the connection.",
            "error",
        );
    }
}

async function togglePause() {
    const room = state.room;
    if (
        !room ||
        (room.status !== "playing" && room.status !== "paused") ||
        state.closing
    )
        return;

    const wasPlaying = room.status === "playing";
    if (wasPlaying) {
        clearTimeout(state.autoTimer);
        state.autoTimer = null;
    }

    try {
        const result = await backend.setPaused(state.roomCode, wasPlaying);

        if (!result.ok) {
            showToast(
                "The game changed before that could happen. Try again.",
                "info",
            );
        }
    } catch {
        showToast(
            "Could not update the pause state. Check the connection.",
            "error",
        );
    } finally {
        scheduleAutoDraw();
    }
}

async function updateIntervalSetting(value) {
    const intervalSec = clampIntervalSec(value);
    dom.intervalValue.textContent = `${intervalSec}s`;
    dom.intervalRange.value = String(intervalSec);

    const room = state.room;
    if (!room || !state.roomCode || state.fatal) return;
    if (
        clampIntervalSec(room.timer?.intervalSec ?? DEFAULT_INTERVAL_SEC) ===
        intervalSec
    )
        return;

    try {
        await backend.setInterval(state.roomCode, intervalSec);
    } catch {
        showToast("Could not update the auto-draw interval.", "error");
    }
}

async function copyJoinLink(btn) {
    const joinUrl =
        btn?.dataset?.url ||
        dom.copyJoinBtn.dataset.url ||
        (state.roomCode ? buildJoinUrl(state.roomCode) : "");
    if (!joinUrl) return;

    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(joinUrl);
        } else {
            const helper = document.createElement("textarea");
            helper.value = joinUrl;
            helper.setAttribute("readonly", "");
            helper.style.position = "fixed";
            helper.style.opacity = "0";
            document.body.append(helper);
            helper.select();
            document.execCommand("copy");
            helper.remove();
        }
        if (btn) {
            const original = btn.textContent;
            btn.textContent = "Copied!";
            setTimeout(() => {
                btn.textContent = original || "Copy";
            }, 1400);
        }
        showToast("Join link copied.", "success");
    } catch {
        showToast(
            "Could not copy automatically. Select the link above instead.",
            "error",
        );
    }
}

function renderClaimWindowToast(room) {
    const win = room?.claimWindow;
    const active =
        claimWindowOpen(room) && normalizeMode(room?.mode) !== "classic";
    if (!active) {
        if (state.claimWindowToastKey) {
            state.claimWindowToastKey = "";
            hideToast();
            flushQueuedToast();
        }
        return;
    }
    const closesAt = Number(win.closesAt);
    const seconds = Math.max(0, Math.ceil((closesAt - serverNow()) / 1000));
    const key = `${room?.gameNumber ?? 1}:${room?.round ?? 0}:${win.openedAt ?? ""}:${win.closesAt ?? ""}`;
    const message = `BINGO called! ${seconds}s claim window open.`;
    if (state.claimWindowToastKey !== key) {
        state.claimWindowToastKey = key;
        showToast(message, "info", { sticky: true, claimToast: true });
    } else {
        // Keep countdown fresh without restarting the toast timer.
        dom.hostToast.textContent = message;
        dom.hostToast.dataset.tone = "info";
        dom.hostToast.classList.add("is-visible");
    }
}

function scheduleHostClaimClose(room) {
    clearTimeout(state.claimWindowTimer);
    state.claimWindowTimer = null;
    const win = room?.claimWindow;
    if (!win || typeof win !== "object" || win.status === "closed") return;
    const closesAt = Number(win.closesAt);
    if (!Number.isFinite(closesAt)) return;

    const delay = Math.max(0, closesAt - serverNow());
    state.claimWindowTimer = setTimeout(() => {
        state.claimWindowTimer = null;
        void closeHostClaimWindow();
    }, delay + 50);
}

async function closeHostClaimWindow() {
    if (!state.roomCode || state.closing || state.fatal) return;
    try {
        const result = await backend.closeClaimWindow(state.roomCode);
        if (!result?.ok && result?.error !== "no-window") {
            const win = state.room?.claimWindow;
            if (win && typeof win === "object" && win.status !== "closed") {
                clearTimeout(state.claimWindowTimer);
                state.claimWindowTimer = setTimeout(() => {
                    state.claimWindowTimer = null;
                    void closeHostClaimWindow();
                }, 1500);
            }
            return;
        }
        if (!result?.ok || result.error === "no-window") return;
        const names = (result.winners ?? [])
            .map((winner) => winner?.name)
            .filter(Boolean);
        if (names.length > 0 && result.finalized) {
            showToast(`Winners locked in: ${names.join(", ")}.`, "success");
        }
    } catch {
        showToast(
            "Could not close the claim window. Trying again shortly.",
            "error",
        );
        const win = state.room?.claimWindow;
        if (win && typeof win === "object" && win.status !== "closed") {
            clearTimeout(state.claimWindowTimer);
            state.claimWindowTimer = setTimeout(() => {
                state.claimWindowTimer = null;
                void closeHostClaimWindow();
            }, 1500);
        }
    }
}

function requestKey(room, playerId) {
    const request = room?.claimRequests?.[playerId];
    return [
        Number(room?.gameNumber ?? 1),
        Number(room?.round ?? 0),
        playerId,
        Number(request?.requestedAt ?? 0),
    ].join(":");
}

async function rejectRequest(playerId, reason) {
    const key = requestKey(state.room, playerId);
    state.handledClaimRequestKeys.add(key);
    try {
        await backend.rejectClaimRequest(state.roomCode, playerId);
    } catch {
        // The next snapshot will retry if the request is still present.
        state.handledClaimRequestKeys.delete(key);
    }
    showToast(reason, "error");
}

async function maybeHandleClaimRequests(room) {
    if (backend?.name !== "firebase" || state.processingClaimRequests) return;
    const requests = room?.claimRequests;
    if (!requests || typeof requests !== "object" || state.closing) return;

    const pending = Object.keys(requests).filter((playerId) => {
        const request = requests[playerId];
        return (
            request &&
            typeof request === "object" &&
            !state.handledClaimRequestKeys.has(requestKey(room, playerId))
        );
    });
    if (pending.length === 0) return;

    state.processingClaimRequests = true;
    try {
        for (const playerId of pending) {
            const latest = await backend.get(`rooms/${state.roomCode}`);
            if (!latest || state.closing) return;
            const request = latest.claimRequests?.[playerId];
            if (!request) continue;
            const key = requestKey(latest, playerId);
            if (state.handledClaimRequestKeys.has(key)) continue;

            const round = Number(latest.round);
            if (Number(request.round) !== round) {
                await rejectRequest(
                    playerId,
                    "That BINGO was for a different round.",
                );
                continue;
            }
            if (hasWinner(latest, playerId, round)) {
                state.handledClaimRequestKeys.add(key);
                continue;
            }
            if (claimWindowExpired(latest)) {
                await rejectRequest(
                    playerId,
                    "That BINGO arrived after the claim window closed.",
                );
                continue;
            }
            if (latest.status !== "playing") {
                await rejectRequest(
                    playerId,
                    "BINGO claims are closed for this round.",
                );
                continue;
            }

            const player = latest.players?.[playerId];
            if (!player) {
                await rejectRequest(
                    playerId,
                    "That player is no longer in the room.",
                );
                continue;
            }

            const validation = validateClaim({
                card: player.card,
                marks: player.marks,
                drawn: latest.drawn,
                round,
                mode: latest.mode,
                pattern: latest.pattern,
            });
            if (!validation.valid) {
                await rejectRequest(
                    playerId,
                    validation.reason || "That BINGO was not valid.",
                );
                continue;
            }

            state.handledClaimRequestKeys.add(key);
            const result = await backend.acceptClaimRequest(
                state.roomCode,
                playerId,
            );
            if (result?.ok) {
                // The sticky claim-window toast already carries the countdown;
                // don't replace it with a short-lived success toast here.
            } else {
                state.handledClaimRequestKeys.delete(key);
                showToast(
                    "That BINGO changed before it could be accepted. Trying again.",
                    "info",
                );
            }
        }
    } finally {
        state.processingClaimRequests = false;
    }
}

function claimWindowExpired(room) {
    const win = room?.claimWindow;
    if (!win || typeof win !== "object" || win.status === "closed")
        return false;
    const closesAt = Number(win.closesAt);
    return Number.isFinite(closesAt) && closesAt <= serverNow();
}

async function handleKickPlayer(playerId, name) {
    if (
        !state.roomCode ||
        !playerId ||
        state.kickingPlayerId ||
        state.kickingAllPlayers
    )
        return;
    if (!["paused", "lobby"].includes(state.room?.status)) {
        showToast(
            "You can only kick players in the lobby or while paused.",
            "info",
        );
        return;
    }
    const label = normalizeName(name) || "this player";
    const confirmed = await askConfirm({
        title: "Kick this player?",
        message: `${label} will be removed from the room and their card will be cleared. They can rejoin only while the room is still open.`,
        confirmLabel: "Kick player",
        cancelLabel: "Keep player",
        tone: "danger",
    });
    if (!confirmed) return;

    state.kickingPlayerId = playerId;
    state.playerRenderKey = "";
    renderPlayers(state.room ?? {});

    try {
        const result = await backend.removePlayer(state.roomCode, playerId);
        if (result?.ok === false) {
            showToast("Could not kick that player. Try again.", "error");
            return;
        }
        showToast(`${label} was removed.`, "info");
    } catch (error) {
        console.error("[host] Could not kick player", error);
        showToast("Could not kick that player. Try again.", "error");
    } finally {
        state.kickingPlayerId = null;
        state.playerRenderKey = "";
        if (state.room) renderPlayers(state.room);
    }
}

async function handleKickAllPlayers() {
    if (!state.roomCode || state.kickingAllPlayers || state.kickingPlayerId)
        return;
    if (!["paused", "lobby"].includes(state.room?.status)) {
        showToast(
            "You can only kick players in the lobby or while paused.",
            "info",
        );
        return;
    }

    const players = Object.keys(state.room?.players ?? {});
    const waitlist = Object.keys(state.room?.waitlist ?? {});
    const ids = [...new Set([...players, ...waitlist])];
    if (ids.length === 0) {
        showToast("There are no players to kick.", "info");
        return;
    }

    const total = ids.length;
    const confirmed = await askConfirm({
        title: "Kick All?",
        message: `This will remove ${total} ${total === 1 ? "person" : "people"} (players and waitlist) from the room and clear their cards. They can rejoin only while the room is still open.`,
        confirmLabel: "Kick everyone",
        cancelLabel: "Keep players",
        tone: "danger",
    });
    if (!confirmed) return;
    if (!["paused", "lobby"].includes(state.room?.status)) {
        showToast(
            "You can only kick players in the lobby or while paused.",
            "info",
        );
        return;
    }

    state.kickingAllPlayers = true;
    state.playerRenderKey = "";
    renderPlayers(state.room ?? {});

    let failed = 0;
    let removedIds = new Set();
    try {
        const results = await Promise.allSettled(
            ids.map((playerId) =>
                backend.removePlayer(state.roomCode, playerId, "host"),
            ),
        );
        results.forEach((result, index) => {
            const playerId = ids[index];
            const ok =
                result.status === "fulfilled" && result.value?.ok !== false;
            if (ok) removedIds.add(playerId);
            else failed += 1;
        });
    } catch (error) {
        console.error("[host] Could not kick all players", error);
        failed = total;
    } finally {
        state.kickingAllPlayers = false;
        state.playerRenderKey = "";

        // Prefer authoritative latest room state, but don't keep a stale pre-kick
        // snapshot if the refresh fails (that makes the UI look stuck).
        let latest = null;
        try {
            latest = await backend.get(`rooms/${state.roomCode}`);
        } catch (error) {
            console.warn("[host] Could not refresh room after kick-all", error);
        }

        if (latest && typeof latest === "object") {
            state.room = latest;
            renderPlayers(latest);
        } else if (state.room && typeof state.room === "object") {
            const fallback = { ...state.room };
            if (fallback.players && typeof fallback.players === "object") {
                const nextPlayers = { ...fallback.players };
                for (const id of removedIds) delete nextPlayers[id];
                fallback.players = nextPlayers;
                fallback.playerCount = Object.keys(nextPlayers).length;
            }
            if (fallback.waitlist && typeof fallback.waitlist === "object") {
                const nextWaitlist = { ...fallback.waitlist };
                for (const id of removedIds) delete nextWaitlist[id];
                fallback.waitlist = nextWaitlist;
            }
            state.room = fallback;
            renderPlayers(fallback);
        }
    }

    if (failed === 0) {
        showToast(
            `${total} ${total === 1 ? "person was" : "people were"} removed.`,
            "info",
        );
    } else if (failed < total) {
        showToast(
            `Removed ${total - failed} of ${total} people. Some could not be removed.`,
            "error",
        );
    } else {
        showToast("Could not kick players. Try again.", "error");
    }
}

async function closeRoom() {
    if (state.closing) return;
    state.closing = true;
    state.skipUnloadGuard = true;
    stopTimers();
    dom.winnerOverlay.hidden = true;

    detachRoomListeners();

    const roomCode = state.roomCode;
    try {
        const result = await backend.closeRoom(roomCode, state.hostId);
        if (result && result.ok === false) {
            const err = new Error(result.error || "close-failed");
            err.code = result.error || "close-failed";
            throw err;
        }
    } catch (error) {
        console.error("[host] closeRoom failed", error);
        const code = String(error?.code || error?.message || "").toLowerCase();
        if (code.includes("permission")) {
            showToast(
                "This room can't be closed by this host session (Firebase permission denied). If it's a legacy/stale room, wait for auto-cleanup or remove it once in Firebase Console. Also make sure the latest database.rules.json is published.",
                "error",
            );
        } else {
            showToast(
                "Could not fully close the room in the database. Try again.",
                "error",
            );
        }
        state.closing = false;
        state.skipUnloadGuard = false;
        return;
    }

    // Best-effort: remove the anonymous Firebase Auth user too (no-op on local).
    try {
        await backend?.deleteSelfUser?.();
    } catch {}

    window.location.replace("/");
}

function askConfirm(options) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            resolve(value);
        };
        state.confirmModal?.open({
            ...options,
            onConfirm: () => {
                state.confirmModal?.close({ restored: false });
                finish(true);
            },
            onCancel: () => finish(false),
        });
    });
}

function requestCloseRoom() {
    if (state.closing || !state.roomCode) return;
    state.confirmModal?.open({
        eyebrow: "Close room",
        title: "Close this room for everyone?",
        message:
            "Players will be disconnected and the room code stops working immediately. This cannot be undone.",
        confirmLabel: "Close room",
        cancelLabel: "Keep playing",
        tone: "danger",
        onConfirm: () => {
            state.confirmModal?.close({ restored: false });
            void closeRoom();
        },
    });
}

function leaveHostPage() {
    state.skipUnloadGuard = true;
    stopTimers();
    detachRoomListeners();
    state.announcer?.destroy();
}

function confirmLeaveHost({ title, message, confirmLabel, onLeave, onCancel }) {
    if (state.skipUnloadGuard || state.closing) return;
    if (state.confirmModal?.isOpen()) return;

    state.confirmModal?.open({
        eyebrow: "Leave host screen",
        title,
        message,
        confirmLabel,
        cancelLabel: "Stay here",
        tone: "danger",
        onConfirm: () => {
            state.confirmModal?.close({ restored: false });
            leaveHostPage();
            onLeave();
        },
        onCancel,
    });
}

function setupUnloadGuard() {
    if (state.historyGuardActive) return;
    state.historyGuardActive = true;
    state.hostUrl = window.location.href;

    // The room survives a reload in the lobby or mid-game. Reloading only drops
    // this host tab, and the backend keeps the room for HOST_GRACE_MS so a quick
    // return can reclaim it.
    window.addEventListener("beforeunload", (event) => {
        if (state.skipUnloadGuard || state.closing || !state.roomCode) return;
        event.preventDefault();
        event.returnValue = "";
    });

    document.addEventListener(
        "keydown",
        (event) => {
            if (state.skipUnloadGuard || state.closing) return;
            const key = event.key.toLowerCase();
            const reload =
                event.key === "F5" ||
                ((event.ctrlKey || event.metaKey) && key === "r") ||
                ((event.ctrlKey || event.metaKey) &&
                    event.shiftKey &&
                    key === "r");
            if (!reload) return;

            event.preventDefault();
            event.stopPropagation();
            confirmLeaveHost({
                title: "Reload the host screen?",
                message:
                    "The room stays open for 45 seconds while you reload. If you do not come back, players will be disconnected.",
                confirmLabel: "Reload page",
                onLeave: () => window.location.reload(),
            });
        },
        true,
    );

    window.addEventListener("popstate", () => {
        if (state.skipUnloadGuard || state.closing || !state.roomCode) return;

        const hostUrl = state.hostUrl || window.location.href;

        // A second Back while the dialog is already open would otherwise strand
        // the page on the previous history entry. Re-arm the sentinel.
        if (state.confirmModal?.isOpen()) {
            history.pushState({ hostGuard: true }, "", hostUrl);
            return;
        }

        // The Back press already moved history off the sentinel. Stay on that
        // entry while the host decides; cancelling pushes the sentinel back.
        const target = window.location.href;
        confirmLeaveHost({
            title: "Leave the host screen?",
            message:
                "The room stays open for 45 seconds after you leave. If you do not return, players will be disconnected.",
            confirmLabel: "Leave page",
            onLeave: () => {
                if (target !== hostUrl) window.location.assign(target);
                else history.back();
            },
            onCancel: () => history.pushState({ hostGuard: true }, "", hostUrl),
        });
    });

    document.addEventListener("click", (event) => {
        if (state.skipUnloadGuard || state.closing || !state.roomCode) return;
        const link = event.target.closest("a[href]");
        if (!link) return;
        if (link.hasAttribute("download") || link.target === "_blank") return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
            return;

        const target = new URL(link.href, window.location.href);
        if (target.origin !== window.location.origin) return;
        if (
            target.pathname === window.location.pathname &&
            target.search === window.location.search
        ) {
            return;
        }

        event.preventDefault();
        confirmLeaveHost({
            title: "Leave the host screen?",
            message:
                "The room stays open for 45 seconds after you leave. If you do not return, players will be disconnected.",
            confirmLabel: "Leave page",
            onLeave: () => {
                window.location.href = target.href;
            },
        });
    });

    history.pushState({ hostGuard: true }, "", window.location.href);
}

function handleShortcutKeydown(event) {
    const room = state.room;
    if (!room || state.confirmModal?.isOpen()) return;

    const isSpace =
        event.code === "Space" || event.key === " " || event.key === "Spacebar";
    const action = shouldHandleShortcut(event, getControlAvailability(room));
    if (!action) return;

    if (isSpace) {
        // Stop the page from scrolling and stop a focused button from also firing
        // its native Space activation on top of the shortcut. Only do this when
        // the shortcut actually applies, so overlay buttons still work normally.
        event.preventDefault();
    }

    state.announcer?.unlock();
    if (action === "draw") void drawBall("manual");
    else if (action === "auto-start") void drawBall("auto-start");
    else if (action === "pause") void togglePause();
}

function bindEvents() {
    dom.startGameBtn.addEventListener("click", () => {
        state.announcer?.unlock();
        void startGame();
    });
    dom.nextRoundBtn.addEventListener("click", () => {
        state.announcer?.unlock();
        void startNextRound();
    });
    dom.overlayNextBtn.addEventListener("click", () => {
        state.announcer?.unlock();
        void startNextRound();
    });
    dom.overlayAgainBtn.addEventListener("click", () => {
        void startAnotherGame();
    });
    dom.drawBtn.addEventListener("click", () => {
        state.announcer?.unlock();
        void drawBall("manual");
    });
    dom.startAutoBtn.addEventListener("click", () => {
        state.announcer?.unlock();
        void drawBall("auto-start");
    });
    dom.drawModeToggle
        .querySelectorAll("[data-draw-mode]")
        .forEach((button) => {
            button.addEventListener("click", () => {
                void setDrawMode(button.dataset.drawMode);
            });
        });
    dom.pauseBtn.addEventListener("click", () => {
        void togglePause();
    });
    dom.intervalRange.addEventListener("input", () => {
        dom.intervalValue.textContent = `${clampIntervalSec(dom.intervalRange.value)}s`;
    });
    dom.intervalRange.addEventListener("change", () => {
        void updateIntervalSetting(dom.intervalRange.value);
    });
    dom.copyJoinBtn.addEventListener("click", () =>
        copyJoinLink(dom.copyJoinBtn),
    );
    dom.restartGameBtn?.addEventListener("click", () => {
        void restartGame();
    });
    dom.closeRoomBtn.addEventListener("click", requestCloseRoom);
    dom.overlayCloseBtn.addEventListener("click", requestCloseRoom);

    const handlePlayerListClick = (event) => {
        const button = event.target.closest("[data-kick-player]");
        if (!button) return;
        void handleKickPlayer(
            button.dataset.kickPlayer,
            button.dataset.kickName,
        );
    };
    dom.playerList.addEventListener("click", handlePlayerListClick);
    dom.lobbyPlayerList?.addEventListener("click", handlePlayerListClick);
    dom.kickAllLobbyBtn?.addEventListener("click", () => {
        void handleKickAllPlayers();
    });
    dom.kickAllGameBtn?.addEventListener("click", () => {
        void handleKickAllPlayers();
    });
    document.addEventListener("keydown", handleShortcutKeydown);
}

async function init() {
    state.countdownTimer = setInterval(() => {
        updateCountdown();
        updateElapsed();
        if (claimWindowOpen(state.room)) {
            renderOverlay(state.room);
            renderClaimWindowToast(state.room);
        }
    }, 250);
    setupBoard();
    setupPatternEditor();
    setupSettings();
    setupAnnouncer();
    setupHostMusic();
    updateLanWarning();
    state.confirmModal = createConfirmModal({ id: "host-confirm" });
    state.fullscreenButton = setupFullscreenToggle();
    setupUnloadGuard();
    bindEvents();

    try {
        backend = await getBackend();
        // Firebase identities come from auth, so resolve the host id only after
        // the backend (and its anonymous sign-in) is ready.
        state.hostId = getHostId();
        startClockSyncLoop();
        if (backend?.name === "firebase") {
            void backend.sweepStaleRooms?.().catch(() => {});
        }
        await detectPublicOrigin();
        const requestedCode = normalizeRoomCode(
            new URLSearchParams(window.location.search).get("room"),
        );
        if (requestedCode.length === 5) {
            const status = await openExistingRoom(requestedCode);
            if (status === "forbidden") {
                showFatal(
                    "This browser is not the host for that room. Create a fresh room from the lobby.",
                );
                return;
            }
            if (status === "ok") {
                attachRoom(requestedCode);
                return;
            }
            // The room expired or was closed while this tab was away; fall through
            // to a fresh room instead of showing a dead-room error.
        }

        const code = await createRoom();
        attachRoom(code);
    } catch (error) {
        console.error("Host init failed:", error);
        if (error?.message === ROOMS_FULL_MESSAGE) {
            showFatal(ROOMS_FULL_MESSAGE, "All room slots are full");
            return;
        }
        if (backend?.name === "firebase") {
            showFatal(
                error?.message ||
                    "Firebase could not open a room. Enable Anonymous Auth, check the published rules, and reload.",
                "Firebase setup needs attention",
            );
            return;
        }
        showFatal(
            "The room could not be opened. Check that `npm run dev` is running and reload.",
        );
    }
}

void init();
