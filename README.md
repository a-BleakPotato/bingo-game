# Bingo Night

A local-first, realtime multiplayer bingo game for one host screen and up to **50 players**. Players use their phones, the host uses a laptop/TV screen, and every card, mark, call, and claim syncs through the app backend (local WebSocket server or Firebase).

The server allows at most **5 active rooms** at a time. A sixth room is rejected with **“All 5 rooms are in use. Try again when a host closes their room.”** Closing a room frees its slot immediately. See [Room lifecycle](#room-lifecycle).

The default flow needs **only Node.js** — no Firebase account, emulator, Java install, login, or internet connection. Firebase is still supported as an optional second backend for later.

---

## What you need

- **Node.js 18 or newer** (Node 20/22 LTS recommended)
- npm 9+
- A modern browser on the host machine and on each player's phone
- Players can open the join link/code shared by the host

No Java, Firebase CLI, or cloud project is required for `npm run dev`.

---

## Install

```bash
npm install
```

## Run

```bash
npm run dev
```

This starts two long-running processes with `concurrently`, plus a LAN URL printer:

| Process | What it does |
| --- | --- |
| `server` | Local WebSocket game server on **port 3001**, bound to `0.0.0.0` |
| `web` | Vite dev server on **port 5173** (`strictPort`), bound to all interfaces |
| `lan` | Prints the host's LAN URL in the terminal a moment after startup |

You will see a block like:

```text
┌──────────────────────────────────────────────────────────┐
│  BINGO NIGHT — open the host screen on this LAN address  │
├──────────────────────────────────────────────────────────┤
│  HOST URL  http://192.168.1.42:5173                      │
└──────────────────────────────────────────────────────────┘
```

Open the **LAN URL** on the host machine. The host page asks the local server for a phone-reachable address (`GET /lan-address`) and builds the QR code and join link from it, so those stay correct even if you open the host page through `localhost`. Virtual adapters (Radmin VPN, Tailscale, etc.) are skipped automatically.

Phones load the page from the host's LAN address and connect back to that same hostname on port **3001**, so both ports must be reachable on your local network.

### Playing without internet

The local backend never needs internet. Once `npm install` has run, `npm run dev` works with no connection. Keep the laptop and phones on the same **local** network and remove only the internet uplink (router WAN cable, or mobile data). A phone hotspot works too: local traffic stays on the hotspot and uses **no mobile data**.

- Do not turn off Wi-Fi to go offline; that removes the local address and leaves only `localhost` and any VPN adapter.
- If the terminal only prints a VPN address, the Wi-Fi adapter has no IPv4 right now. Reconnect the hotspot/router and restart `npm run dev`.
- Android hotspots can usually run with mobile data off; if yours turns off, keep mobile data enabled or use a router with no internet cable.

### Other scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Local WebSocket server + Vite + LAN URL printer |
| `npm run server` | Local WebSocket server only |
| `npm run web` | Vite only |
| `npm run dev:firebase` | Firebase emulator mode (see below) |
| `npm run emulator` | Firebase Database emulator only |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Preview the production build |
| `npm test` | Game-logic, announcer, shortcut, timer, waitlist, elapsed, and local-server tests |

---

## How to play

1. On the host machine, open `http://<LAN-IP>:5173` and choose **Create a room**.
2. The host screen shows a **5-character room code**, a QR code, and a join link.
3. Players scan the QR code (or open the join link) on their phones.
4. A player enters the room code if it was not pre-filled, then chooses a display name between 1 and 12 characters.
5. The player gets a unique 5×5 card. The center is a free space.
6. While everyone joins, the host picks a **Game mode** (Classic, Normal, Blackout, or Pattern) and, for Pattern, builds the winning pattern on the 5×5 editor.
7. When everyone is in, the host presses **Start game**. The mode and rule settings lock as soon as the game starts.
8. The host picks **Manual** or **Auto** draw in the Controls card. Manual draws exactly one ball per **Draw ball** press; Auto shows **Start Auto Draw**, which calls the first ball and then repeats every **5–10 seconds** with a live countdown on the host screen. Players do not see a draw countdown. The host can change the interval, switch modes, pause, and resume at any time.
9. Players tap called numbers on their cards. Tapping a number that has not been called shakes the cell and does nothing.
10. When a player completes the winning pattern, their **BINGO** button unlocks. The first valid claim opens a **10-second claim window**; auto-draw stops and drawing pauses. Other players with valid winning cards can also call BINGO during the window and are accepted as additional winners. If someone misses that window but their card is still a valid winner when play resumes, they can still call BINGO and a new 10-second window opens. Duplicate claims by the same player are rejected.
11. The local server validates every claim against the authoritative called-number list and the player's saved card/marks before accepting it into the claim window. Firebase mode runs the equivalent check inside its transactions.
12. When the claim window closes: if at least 3 winners (or all eligible players, whichever is fewer) have accepted, the round finalizes and shows all winners leaderboard-style; otherwise play resumes and accepted winners are kept. If Auto draw was running before the claim, the next ball is drawn immediately when the window closes — the 10-second window was the wait — and the normal interval resumes from that draw. In Manual mode play resumes without an automatic draw. The host can also close the window early from the host overlay.
12. In Classic, the host starts the next round from the winner overlay. After the final round (or the single round in Normal/Blackout/Pattern), the host can **Start Another Game**, **Restart game**, or **Close Room**.

### Game modes

| Mode | Length | Win condition |
| --- | --- | --- |
| **Classic** | 3 rounds | LINE, then DOUBLE, then BLACKOUT |
| **Normal** | 1 round | Any one of the 12 lines — row, column, or diagonal |
| **Blackout** | 1 round | Every space on the card; the center is already free |
| **Pattern** | 1 round | Every cell the host selected; the free center counts if it is part of the pattern |

The mode picker stays visible on the host screen but is locked once the game starts. Line, Blackout, and Pattern use the same shared `checkWin` rules and open a 10-second claim window after the first valid claim. The **Multiple winners** toggle (lobby only, default ON) controls whether those modes require 3 winners (or all eligible players) or end the round when the claim window closes ("last call"). Classic keeps its own single-winner round flow.

#### Classic rounds

| Round | Name | Pattern |
| --- | --- | --- |
| 1 | **LINE** | Any 1 of the 12 possible lines — row, column, or diagonal |
| 2 | **DOUBLE** | Any 2 distinct lines; crossing lines (an X) count |
| 3 | **BLACKOUT** | Every space on the card; the center is already free |

Cards and marks persist across all three rounds, and called balls stay called. The 12 winning lines are all 5 rows, all 5 columns, and both diagonals.

#### Pattern mode

The host taps cells in the lobby editor to choose any set of cells, or starts from a preset:

| Preset | Cells |
| --- | --- |
| **Four Corners** | `[0, 4, 20, 24]` |
| **X** | `[0, 4, 6, 8, 12, 16, 18, 20, 24]` |
| **Plus** | `[2, 7, 10, 11, 12, 13, 14, 17, 22]` |
| **Frame** | `[0, 1, 2, 3, 4, 5, 9, 10, 14, 15, 19, 20, 21, 22, 23, 24]` |
| **Letter T** | `[0, 1, 2, 3, 4, 7, 12, 17, 22]` |
| **Letter L** | `[0, 5, 10, 15, 20, 21, 22, 23, 24]` |

**Clear** empties the editor. A pattern must include at least one cell besides the free center before **Start game** is enabled, so the game cannot be won before the first ball. Extra marks outside the pattern are allowed; only the selected cells must be marked. The host and every player see a compact preview of the active pattern.

### Manual vs Auto draw

The host chooses the draw style in the **Controls** card:

- **Manual** — no timer runs. Each press of **Draw ball** calls exactly one ball.
- **Auto** — press **Start Auto Draw** to call the first ball immediately and start the countdown. The next ball arrives every **5–10 seconds**; the host can change the interval live in one-second steps. Only the host shows this draw countdown.

Both backends clamp every interval write to `MIN_INTERVAL_SEC = 5`–`MAX_INTERVAL_SEC = 10`, with `DEFAULT_INTERVAL_SEC = 8`. The room's `timer.intervalSec` is authoritative: the next draw is anchored to `lastDrawAt + intervalSec`, so the host countdown and the actual draw agree. If that time is already past, the next draw happens within one second. Changing the interval while paused applies the new countdown when the host resumes.

Switching **Auto → Manual** stops the timer. Switching **Manual → Auto** waits for the host to press **Start Auto Draw** again rather than resuming on its own. **Pause** and **Resume** work in both modes. Auto-draw keeps running between Classic rounds and stops when a valid claim wins the round.

### Host room controls

- The host can remove a joined player or waitlisted entry from the room. Kick is available in the lobby and while the game is paused.
- In **Pattern** mode, the host can use **Randomize pattern** to pick a random preset before starting.

## Host shortcuts (hidden)

The host screen listens for two keys while a game is running, but the UI no longer shows shortcut hints, badges, or helper text:

| Key | Manual mode | Auto mode |
| --- | --- | --- |
| **Space** | Draw one ball | Start auto-draw (ignored once it is running) |
| **P** | Pause / resume | Pause / resume |

Shortcuts use the same code path as the on-screen buttons, so they only fire when that button would be enabled. They are ignored in the lobby, between rounds, after the game ends, while the winner overlay or a confirmation dialog is open, while typing in a form field, and when a modifier key is held. Holding a key down does not repeat the action.

### Announcer

The **Announcer** card on the host screen speaks each called ball out loud, for example **“B, 8”**, using the browser's built-in speech synthesis. When a winning card is accepted it says only **“BINGO!”** — never a player name, since a round can have multiple winners. Players can opt in from **Settings** to hear the same calls on their own phone; player sounds start muted because players usually sit near the host. The host's voice and speed are synced to the room so players use the same voice when their device has it (otherwise the closest local English voice). Nothing is replayed on reload. The host can turn it on or off, choose an installed browser voice (English voices are preferred), adjust the speed, and press **Test voice**. Settings are remembered in `localStorage`. If the browser has no speech synthesis, the controls are replaced by a short “not supported” note and the game runs normally.

### Start Another Game and Restart game

After the final round, the host overlay shows **Start Another Game** and **Close Room** (players see the same result with a **Waiting for the host…** note and no buttons). The Controls card also exposes **Restart game** at any point after the lobby, with a confirmation dialog. Both actions reset the room in one atomic update:

- The game number increments, the room returns to the **lobby**, and the round resets to 1.
- Called balls, the current ball, any pending claim, round winners, and the auto-draw timer are cleared.
- Every existing player keeps their seat and gets a freshly generated card, and all marks are cleared.
- The room code, players, mode, and pattern are kept, so the group can play the same style again.
- Waiting players are promoted into any open seats in `joinedAt` order.
- New players may join again while the room is back in the lobby, up to 50 players with unique names.

### Host layout

The host screen uses split, no-scroll-first layouts on laptop/TV widths (below ~900px it stacks).

- **Lobby (before start):** left side shows **Players N/50** and the joined players in join order (with a "Waitlist 👎" section below when present). Right side shows a large scan-friendly QR (white background, quiet zone, high-contrast), the 5-character room code, the copyable join link, the **Game mode** card (Classic / Line / Blackout / Pattern + pattern editor + Multiple winners toggle), and a large full-width **Start game** button. The Start button is disabled until at least one player has joined and (for Pattern mode) a pattern with at least one non-free-center cell is selected.
- **Game (after start):** left side is the game focus — round/mode heading, elapsed timer, active pattern preview when relevant, the big current ball, recent calls, and the full 75-number B/I/N/G/O board. Right side is the host rail: **Controls** (sticky at top: Draw ball / Start Auto Draw, Manual/Auto, interval, Pause/Resume, Restart game, Close room), round/claim status, the player lineup + waitlist, and a compact join card at the bottom (QR, room code, join link) for latecomers who need to wait for the next game.
- The header shows the title, room code, player count, elapsed timer, fullscreen toggle, and a **Settings** button. A localhost warning still appears when the host is opened through `localhost` or `127.0.0.1`.

### Waitlist

A room holds at most 50 people total. The waitlist is not a separate fixed-size queue: it can only contain the **remaining empty seats** (`waitlistCount <= MAX_PLAYERS - playerCount`, so `playerCount + waitlistCount <= 50`).

- **Lobby join:** if there is room (`playerCount + waitlistCount < 50`), the player joins directly. If the room is at total capacity, the player sees **“This room is full.”** and no waitlist entry is created.
- **Mid-game join:** if there is remaining capacity, the player is added to the waitlist and sees the game-in-progress message plus their live position (`#1`, `#2`, …). If not, they see **“This room is full.”**
- Waitlist entries live at `waitlist/{PLAYER_ID}` with `{ name, joinedAt }`. Names must be unique across both seated players and the waitlist.
- The player can leave the waitlist at any time, which frees that seat for someone else.
- When the room returns to the lobby (**Restart game** / **Start Another Game**), every waitlisted player is promoted in `joinedAt` order into seats and receives a fresh card automatically (no leftovers, because total capacity was never exceeded). The promotion happens in the same atomic reset as the player re-cards.
- The host player list shows a live summary like **Players 20/50 - Waitlist 5 - 25 seats open**. Each joined player has a host-only **Kick** control (removing them frees a seat and clears any active claim they made).
- The player identity persists in `localStorage` (`bingoNight.playerId` or the Firebase anonymous uid), so refreshing keeps the same place in line.
- Waitlisted players never keep an abandoned room alive; only the host's presence does.
- Both backends enforce the rule atomically (local store and Firebase transaction/rules) so two simultaneous joins cannot push the room past 50.

### Elapsed timer

The host header and the player screen show how long the current game has been running. Rooms store `startedAt`, `pausedAt`, `pausedTotalMs`, and `finishedAt`; every client derives the clock from the backend's `serverTime()`:

```text
elapsed = (now | pausedAt | finishedAt) - startedAt - pausedTotalMs
```

The timer starts with the first round, freezes while paused, continues across Classic rounds, stops when the game finishes, and resets on **Restart game** / **Start Another Game**. It survives host and player reloads because it is derived from room state rather than a local stopwatch.

### Player controls

- **Leave room** is inside the player **Settings** sheet (gear). Leaving asks for confirmation, removes the player/waitlist entry via `removePlayer(..., "left")`, clears local room data, and returns to the landing page. A player removed by the host, removed for inactivity, or leaving voluntarily goes straight to the landing page with a short status message; there is no separate “removed” page.
- **Randomize** appears below the card (right-aligned) during the lobby. It generates a fresh card (and resets marks) and is disabled once the game starts. A top-of-screen popup confirms the new card.
- When the host pauses the game, players see a small paused indicator below their card but can still view their card.

## Player full-board sheet

A large **+** button next to the player's recent-calls strip opens a full 75-ball B/I/N/G/O sheet. The button is sized for touch (>=48px target, clear border/contrast/pressed/focus states) and sits beside the horizontally scrollable recent-calls strip without squeezing it. Called numbers are highlighted, the latest call is emphasized, and uncalled numbers are dimmed. The sheet updates live while it is open, and it can be dismissed with the backdrop, the swipe-down handle, the close button, or **Esc**. It traps focus and uses `aria-modal`, safe-area padding, and the same styling on both backends. It never marks a card, blocks draws, or interferes with BINGO claims and game overlays.

### Fullscreen

Create and Join request fullscreen directly inside the click/submit gesture (with a `webkit` fallback). A page loaded without a gesture — a direct URL or reload — shows a one-time **“Tap to go full screen”** prompt, and a small toggle is always available. Browsers that do not support the Fullscreen API simply keep their normal chrome. The optional `public/manifest.webmanifest` declares `"display": "fullscreen"` for installed/standalone launches; installability and the exact prompt behavior vary by browser and platform.

### Room lifecycle

- Players can join only while the room is in the **lobby**.
- At most **5 rooms** may exist at once. The shared limits live in `js/limits.js` (`MAX_ROOMS = 5`, `MAX_PLAYERS = 50`, `HOST_GRACE_MS = 45_000`). Waitlist capacity is derived from remaining seats (`MAX_PLAYERS - playerCount`), not a separate fixed cap.
- Rooms live in the local server's memory at `rooms/{CODE}` with an `activeRooms/{CODE}` index entry. Both are written together.
- **Close Room** deletes `rooms/{CODE}` and `activeRooms/{CODE}` immediately, in any game status. The slot is free as soon as the delete lands, and players see **“Room closed.”**
- Only an explicit, confirmed **Close Room** deletes the room immediately. `pagehide` and `beforeunload` never delete rooms, so reloading, closing the tab, a crash, or a dropped connection all use the same grace period instead of destroying the game.
- If the host connection drops unexpectedly, the server records `hostDisconnectedAt` and gives the host **45 seconds** (`HOST_GRACE_MS`) to reconnect.
- Reconnecting inside that window clears the marker and keeps the room and its slot. The host page also guards reload (F5 / Ctrl+R / Cmd+R), browser Back, and outbound in-page links with a reusable confirmation dialog; confirming sets an internal skip flag and then navigates or reloads.
- If the host does not return, the room and its index entry are deleted and every player sees **“Host left, room closed.”** Firebase mode mirrors the same behavior with `onDisconnect()`.
- Before every room creation the server also sweeps stale rooms: `hostDisconnectedAt` older than `HOST_GRACE_MS`, or no `hostLastSeenAt` heartbeat for `2 × HOST_GRACE_MS`. Players and waitlisted players never keep an abandoned room alive.
- Reloading the host page reclaims the same room code if it happens inside the grace window; otherwise the host lands on a fresh room. Reloading a player page while the room is still open restores the same player, card, marks, and game screen from `localStorage`; if the host closed, the player is returned to the landing page.
- Browsers decide whether and how to show the native `beforeunload` prompt; the custom confirmation dialog covers reload shortcuts, Back, and in-page links, while the native prompt remains the fallback for tab close or browser UI navigation.
- When a room is deleted, players clear stored room data, remove `?room=` from the URL, and return to the landing page with **“Host left, room closed.”** or **“Room closed.”** shown there.
- If the WebSocket drops, clients show a small **“Reconnecting…”** indicator, retry every 1–2 seconds, and re-subscribe to every active path automatically.

---

## Project layout

```text
.
├── index.html                 Landing page + join-by-code form
├── host.html                  Host / big-screen interface
├── player.html                Player phone interface
├── css/
│   ├── base.css               Shared tokens, buttons, forms, toast, connection pill
│   ├── landing.css            Landing page styles
│   ├── host.css               Host layout and animations
│   └── player.css             Player card and overlay styles
├── js/
│   ├── backend/
│   │   ├── index.js           Backend selector (local by default, Firebase optional)
│   │   ├── local.js           WebSocket client with reconnect + resubscribe
│   │   ├── firebase.js        Firebase RTDB implementation
│   │   ├── firebase-config.js Firebase config + USE_EMULATOR (loaded only in Firebase mode)
│   │   └── claim-key.js       Stable key for a single claim
│   ├── limits.js              Shared room/player/waitlist caps, interval bounds, stale check
│   ├── game-logic.js          Pure rules, modes (Classic/Line/Blackout/Pattern), checkWin
│   ├── elapsed.js             Pure elapsed-time derivation and m:ss formatting
│   ├── modal.js               Reusable accessible confirmation dialog
│   ├── fullscreen.js          Gesture-safe fullscreen request, prompt, and toggle
│   ├── announcer.js           Host speech-synthesis wrapper and saved voice settings
│   ├── shortcuts.js           Pure host keyboard-shortcut decision helper
│   ├── host.js                Host layout, controls, waitlist, elapsed, restart, unload guard
│   └── player.js              Join/waitlist flow, card, board sheet, elapsed, BINGO
├── server/
│   ├── index.js               WebSocket router + /lan-address + heartbeat endpoints
│   ├── lan-address.js         Picks a phone-reachable LAN IPv4 (skips VPN adapters)
│   └── store.js               In-memory JSON tree + atomic create/join/claim/draw/waitlist
├── scripts/
│   └── print-lan-url.js       Prints LAN host URL at startup
├── tests/
│   ├── game-logic.test.js     Pure rules, modes, presets, checkWin tests
│   ├── announcer.test.js      Speech text, settings, voice selection, controller tests
│   ├── shortcuts.test.js      Host shortcut guards and key mapping tests
│   ├── elapsed.test.js        Elapsed clock, pause/finish behavior, formatting
│   ├── timers-waitlist.test.js Interval clamp/pause/resume, restart, waitlist, close/grace
│   ├── local-server.test.js   Join cap, claims, draw modes, restart, host cleanup
│   └── lan-address.test.js    LAN address filtering + /lan-address endpoint
├── public/
│   └── manifest.webmanifest   Optional fullscreen web-app manifest
├── database.rules.json        Authenticated, host-owned Firebase rules (Firebase mode only)
├── firebase.json              Firebase emulator host/port + rules reference
├── .firebaserc                demo-bingo project alias
└── vite.config.js             MPA inputs + dev server settings
```

### Backend interface

All game code talks to one interface from `js/backend/index.js`. `js/host.js` and `js/player.js` never import Firebase or WebSocket APIs directly.

```text
get(path)
set(path, value)
update(path, partial)          // atomic multi-path update on both backends
remove(path)
subscribe(path, callback) -> unsubscribe
serverTime()
registerHostPresence(roomCode)
heartbeatHost(roomCode, hostId)     // keepalive host heartbeat; never deletes
getLanAddress() -> { address, addresses } | null
                                     // local backend: phone-reachable IPv4
sweepStaleRooms()                   // Firebase backend
createRoom(roomCode, hostId, initialState)
  -> { ok } | { error: "rooms_full" | "code_taken" }
joinRoom(roomCode, playerId, name, card) -> { ok } | { error }
joinWaitlist(roomCode, playerId, name) -> { ok, position } | { error }
leaveWaitlist(roomCode, playerId) -> { ok } | { error }
claimRound(roomCode, playerId, round) -> { ok, winner?, claimWindow? } | { error }
  // Accepts a valid BINGO into the 10s claim window. First valid claim opens
  // the window; later unique claims are added. Duplicate/late/invalid claims
  // are rejected with errors like 'already-won', 'late', 'invalid'.
acceptClaimRequest(roomCode, playerId) -> { ok } | { error }  // Firebase only
rejectClaimRequest(roomCode, playerId) -> { ok } | { error }  // Firebase only
closeClaimWindow(roomCode) -> { ok, finalized?, winners?, required?, status? } | { error }
  // Closes the open claim window, locks in accepted winners, and finalizes the
  // round if enough winners accepted; otherwise play resumes.
startAutoDraw(roomCode, number, intervalSec) -> { ok } | { error }
setDrawMode(roomCode, drawMode) -> { ok } | { error }
startGame(roomCode, mode, pattern) -> { ok } | { error }
startNextRound(roomCode, number, intervalSec) -> { ok } | { error }
restartGame(roomCode) -> { ok, gameNumber } | { error }
setPaused(roomCode, paused) -> { ok } | { error }
setInterval(roomCode, intervalSec) -> { ok, intervalSec } | { error }
finalizeClaim(roomCode) -> { ok, noop: true }  // legacy no-op
rejectClaim(roomCode) -> { ok, noop: true }    // legacy no-op
clearClaim(roomCode) -> { ok, noop: true }     // legacy no-op
closeRoom(roomCode, hostId?)        // local backend checks the host when supplied
cleanupAbandonedRoom(roomCode)
```

`subscribe()` fires immediately with the current value and again whenever anything at or below the path changes, matching Firebase's `onValue` behavior. `joinRoom`, `joinWaitlist`, `claimRound`, `startGame`, `startNextRound`, `restartGame`, `startAutoDraw`, `setDrawMode`, and claim-window operations are atomic on both backends: they run as one step, so simultaneous joins cannot exceed 50 players, simultaneous waitlist joins get stable positions, and simultaneous BINGO claims can each be accepted into the same 10s claim window. `restartGame` re-cards every player, clears timers and elapsed fields, and promotes the waitlist in the same transaction/merge.

`createRoom()` is the only way to create a room and is the single 5-room guard. On the local backend the stale sweep, code check, cap check, `activeRooms/{CODE}`, and `rooms/{CODE}` write all happen inside one WebSocket message handler, so nothing else can interleave. On Firebase it runs a transaction on `activeRooms` that aborts at 5 children, then writes `rooms/{CODE}`; if that second write fails, the reserved index entry is removed so no half-created room is left behind. `host.js` only regenerates a code for `code_taken`; `rooms_full` shows the shared message.

The concrete backend is selected by `VITE_BACKEND`:

- `local` (default) → `js/backend/local.js`
- `firebase` → `js/backend/firebase.js`

Only the selected module is loaded.

### Data model

Both backends use the same tree:

```text
activeRooms/
  {CODE}: true                  // room-count index; deleted with the room

rooms/
  {CODE}/
    createdAt: number
    hostId: string
    status: "lobby" | "playing" | "paused" | "roundOver" | "finished"
    mode: "classic" | "normal" | "blackout" | "pattern"
    pattern: number[] | null    // selected cell indexes; pattern mode only
    gameNumber: number          // starts at 1, increments on Restart / Another Game
    round: 1 | 2 | 3
    playerCount: number
    players/
      {PLAYER_ID}/
        name: string
        joinedAt: number
        card: number[25]        // 0 = free center
        marks/                  // keyed by called number
          {NUMBER}: true
    waitlist/
      {PLAYER_ID}:
        name: string
        joinedAt: number        // promotion order; ties break by player id
    drawn: number[]             // authoritative called-ball list
    current: { letter, number } | null
    drawMode: "auto" | "manual"
    autoRunning: boolean        // true only while the auto-draw loop is live
    timer:
      intervalSec: number       // clamped to 5–10 by both backends
      lastDrawAt: number | null // anchor for lastDrawAt + intervalSec
      nextDrawAt: number | null
      pausedRemainingMs: number
    claimWindow:
      { round, openedAt, closesAt, status, wasAutoRunning } | null   // open during the 10s claim window
    claimRequests/            // Firebase only; player-submitted claims awaiting host acceptance
      {PLAYER_ID}: { playerId, name, round, requestedAt, wasAutoRunning }
    roundWinners/
      {ROUND}/
        {PLAYER_ID}: { playerId, name, round, claimedAt }   // per-round accepted winners map
    startedAt: number | null    // first actual ball draw; null until then
    pausedAt: number | null     // current pause start, if paused
    pausedTotalMs: number       // completed pause time before the current pause
    finishedAt: number | null   // final winner time; freezes elapsed
    hostDisconnectedAt: number | null
    hostLastSeenAt: number        // host heartbeat; stale after 2 × HOST_GRACE_MS
```

`waitlist/{PLAYER_ID}` is capped at `MAX_WAITLIST = 50`. Names must be unique across seated players and the waitlist. `restartGame` (used by both **Restart game** and **Start Another Game**) increments `gameNumber`, resets `round`, `drawn`, `current`, `claim`, `claimWindow`, `claimRequests`, `roundWinners`, timers, and elapsed fields, re-cards every seated player, and promotes waitlisted players in `joinedAt` order — all in one atomic write.

The local server is the authority for joins and claims. It imports the same pure `js/game-logic.js` functions as the browser — including the single shared `checkWin({ mode, round, pattern, card, marks })` — and recomputes a claim from the saved card, marks, drawn list, mode, and pattern before accepting it. Firebase mode runs the equivalent check inside its transactions. The host browser still owns the draw pool and the auto-draw clock; the backend stores `drawMode`, `autoRunning`, and the next-draw timestamp so every client sees the same state.

---

## Firebase setup (production)

The Firebase backend uses the same interface as the local server. Nothing in `host.js`, `player.js`, or `game-logic.js` changes. Firebase mode is only loaded when `VITE_BACKEND=firebase`, so the default local game never downloads the SDK.

**Manual Firebase Console steps** (do these once per project):

1. **Create / open the project.** This repository targets the `bingo-night-52aaf` project.
2. **Enable Anonymous Auth.** Console → **Authentication** → **Sign-in method** → **Anonymous** → **Enable** → Save. The app calls `signInAnonymously()` before its first read or write; without this, every request fails with a permission error.
3. **Create the Realtime Database.** Console → **Realtime Database** → **Create Database**. The configured URL is `https://bingo-night-52aaf-default-rtdb.asia-southeast1.firebasedatabase.app`.
4. **Paste the web app config.** Console → **Project settings** (gear) → **Your apps** → Web app → **SDK setup and configuration** → Config. Put the real `apiKey`, `messagingSenderId`, and `appId` into **`js/backend/firebase-config.js`**, or set the matching `VITE_FIREBASE_*` environment variables for the build (the existing `.env` does this). `authDomain`, `databaseURL`, and `projectId` already default to this project. `firebase-config.js` is the only app file that defines Firebase configuration.
5. **Publish the rules.** Console → **Realtime Database** → **Rules**, paste the contents of **`database.rules.json`**, and click **Publish**. Alternatively run `firebase deploy --only database` after `firebase login` and selecting this project.
6. **Authorize your site.** Console → **Authentication** → **Settings** → **Authorized domains**, then add every domain that serves the app (for example `localhost`, `your-project.vercel.app`, and any custom domain).
7. Keep **`USE_EMULATOR = false`** in `js/backend/firebase-config.js` for the deployed app.

The rules require `auth != null`. Hosts may write and delete only their own room; players may write only their own `players/{uid}` entry once in the lobby and their own `marks`. Authenticated clients may rewrite the `waitlist` subtree so queue joins can run as one atomic transaction; entry validation still enforces names and `joinedAt`. Room-level fields such as `drawn`, `current`, `status`, `timer`, and `startedAt`/`pausedAt`/`pausedTotalMs`/`finishedAt` are host-owned, and there is no public `rooms` listing. The `activeRooms` transaction is the primary 5-room guard; rules enforce `playerCount <= 50`, waitlist names 1–12 characters, and waitlist `joinedAt` numbers. Full cheat-proofing (server-side draw selection and claim validation) still needs a **Cloud Function** — see [Production notes](#production-notes).

Analytics is optional. The Firebase backend tries to load it lazily only when the browser supports it, and silently ignores any failure. Gameplay never depends on Analytics.

### Local Firebase emulator

Firebase mode requires the Firebase CLI (installed as a dev dependency) and **Java 11 or newer** for the emulator.

1. Set `USE_EMULATOR = true` in `js/backend/firebase-config.js`.
2. Run:

   ```bash
   npm run dev:firebase
   ```

   This sets `VITE_BACKEND=firebase`, starts Vite, and starts the Realtime Database emulator on port **9000** with the `demo-bingo` project. The emulator runs in memory and resets when it stops.

### Deploying with Firebase + Vercel

Vercel builds the three static pages with Vite; Firebase supplies auth, the database, and the rules.

1. Push the repository to GitHub and import it in Vercel.
2. Use these project settings:
   - **Framework preset:** Vite
   - **Build command:** `npm run build`
   - **Output directory:** `dist`
   - **Environment variable:** `VITE_BACKEND=firebase` (Production, Preview, and Development as needed). You may also set the `VITE_FIREBASE_*` web-app values here instead of committing them.
3. Deploy. Vite bakes `VITE_BACKEND` into the bundle at build time, so changing the variable requires a new deployment.
4. Add the generated Vercel domains to **Authentication → Settings → Authorized domains** in Firebase Console.
5. Confirm the production rules are published and Anonymous Auth is enabled. Open the deployed host page and check that a room is created without a `PERMISSION_DENIED` error.
6. The Firebase web config is intentionally public (it identifies the project, not a secret). Protect data with the rules and, ideally, App Check and a Cloud Function for authoritative validation.

For a manual production build:

```bash
npx cross-env VITE_BACKEND=firebase npm run build
```

---

## Troubleshooting

### The host screen says players can't reach this address

You opened the host page through `localhost` or `127.0.0.1`. The local server normally detects the LAN address for the QR/join link, but if it could not (for example the local server is not running), use the LAN URL printed in the terminal, for example `http://192.168.1.42:5173`.

### Only `localhost` and a VPN address are printed

Vite lists adapters that currently have an IPv4. If the Wi-Fi adapter is down, only loopback and the always-on VPN adapter remain (Radmin uses `26.x`). Reconnect the phone hotspot/router, confirm `ipconfig` shows an IPv4 on Wi-Fi, then restart `npm run dev`. Turning off internet should not mean turning off Wi-Fi — keep the local link and remove only the WAN/mobile-data uplink.

### A phone cannot open the LAN URL or the game stays on “Reconnecting…”

- Confirm the phone and host can reach the same host URL. Some guest networks isolate clients from each other ("AP isolation" / "client isolation"); use a network that allows devices to reach the host.
- Check the host firewall. On Windows, allow **Node.js** on **Private networks** for ports **5173** and **3001**. If a Windows Firewall prompt appears when starting `npm run dev`, choose **Allow access**.
- Some VPNs and “public” Wi-Fi profiles block inbound connections. Disconnect the VPN or set the network profile to **Private**.
- Try the host's IP directly from the phone's browser: `http://<LAN-IP>:5173`.
- Make sure the terminal printed an address for the adapter you are actually using. Machines with VPNs, Docker, or multiple adapters can show several addresses; pick the one on the same subnet as the phone.

### “Room not found” / players cannot join

- The room code is five characters and is not case-sensitive.
- The local server must be running on port **3001** (`npm run dev` starts it).
- Local rooms are in memory, so restarting the server or closing the room invalidates old codes.
- Joining closes as soon as the host starts the game. Start a new room to add late players.

### “All 5 rooms are in use”

The server/database already has five active rooms. This is a global cap, not a per-browser limit.

- Ask a host to press **Close room**. The slot frees immediately.
- If a host tab crashed or lost its connection, wait up to **45 seconds** (`HOST_GRACE_MS`) for the room to be swept automatically, then try again.
- Reloading a host page on the same browser keeps its own room and does not free a slot.
- In Firebase mode, make sure stale rooms are not blocked by rules: the app sweeps them before every create, and the `activeRooms` transaction refuses to go above five.

### Firebase says `PERMISSION_DENIED`

- Enable **Anonymous** sign-in in Firebase Console → Authentication → Sign-in method.
- Publish the current **`database.rules.json`**.
- Add the deployed domain to Authentication → Settings → Authorized domains.
- Make sure `USE_EMULATOR` matches the environment: `false` for the real project, `true` only with the emulator.
- The rules require the anonymous uid to own the room and its player record. Clear old `localStorage` if a browser is still using a pre-auth host/player id.

### Port 3001 is already in use

Another copy of the game server (or another app) is using the port. Stop the other process and run `npm run dev` again. You can also start the server alone with a different port via the `PORT` environment variable, but the browser client expects **3001** unless you also change `js/backend/local.js`.

### QR code does not appear

The QR code is generated in the browser with the `qrcode` package. If it fails, the join link below the QR frame is still valid and copyable.

### Host reloaded and players saw “Host left”

The 45-second grace period expired while the host page was closed or offline. Close the old room and create a new one; rooms are not meant to survive a long host outage.

### The Firebase emulator will not start

Only relevant for `npm run dev:firebase`:

- Run `java -version`. You need **Java 11+**.
- Confirm port **9000** is free.
- If the emulator asks to download its database JAR, allow the download and run `npm run emulator` again.

---

## Assumptions

1. **Local, trusted play.** This version targets a trusted LAN. There is no authentication, moderation, or abuse protection.
2. **The local server is in memory.** Restarting `npm run dev` clears every room. There is no database file to back up.
3. **The host browser still runs the game loop.** It owns the draw pool, auto-draw clock, and pause state. The local server is authoritative for joins and BINGO claims, and Firebase mode mirrors that behavior with transactions.
4. **One host per room.** In local mode the host identity is a `localStorage` value (`bingoNight.hostId`); in Firebase mode it is the anonymous Auth uid so the rules can prove ownership.
5. **One player identity per browser.** In local mode players use `bingoNight.playerId` in `localStorage`; in Firebase mode they use their anonymous Auth uid. Clearing storage or using a private window creates a new identity and a new card.
6. **Up to 50 players.** Joins are atomic, so the 51st simultaneous join is rejected. The host can remove a player with the **Kick** button on their nameplate. Players can leave with the **Leave** button at the top of their screen; a tab closed without leaving may still remain until the host removes them.
7. **Five active rooms.** Room creation is atomic, so simultaneous creates can never exceed five. Closing a room or letting it go stale frees the slot.
8. **Cards and marks persist across Classic rounds.** Rounds 2 and 3 continue from the same card and the same called-ball list. Only the winning pattern changes.
9. **Line, Blackout, and Pattern modes are single-round games.** Their first valid claim opens the claim window. With **Multiple winners** ON (default) the round/game finalizes when 3 winners (or all eligible players) have claimed, or resumes if fewer than 3; with it OFF the round/game ends when the window closes. There is no second round.
10. **A pattern needs at least one selected cell besides the free center.** The center counts as marked when it is included. Extra marks outside the pattern are allowed.
11. **The game mode is chosen in the lobby and then locked.** Start Another Game keeps the same mode and pattern for the next game.
12. **A standard 75-ball card uses five numbers from each 15-number column.** Each column leaves ten numbers unused on that card.
13. **Room codes are five characters** from an unambiguous alphabet (no I, O, 0, or 1).
14. **The draw interval is 5–10 seconds, default 8.** Both backends clamp every write, the host changes it in one-second steps, and `timer.intervalSec` anchors the next draw at `lastDrawAt + intervalSec`. Manual mode has no timer.
15. **Host presence is enforced by both backends.** A dropped host, reload, tab close, or crash has 45 seconds to reconnect; only an explicit confirmed **Close Room** deletes immediately. Seated players also keep a fallback cleanup timer so an abandoned room is removed even if the server misses a notification; waitlisted players never keep a room alive.
16. **A BINGO claim opens the claim window.** Once validated, drawing pauses and the window stays open for 10 seconds. Other valid claimants can join as winners. When the window closes, if enough winners accepted, the round finalizes and all winners are shown; otherwise play resumes with accepted winners kept, and a pending Auto draw fires immediately rather than restarting a full interval. A player who misses the window can still claim later while the round is playing if their card is still a valid winner, which opens a new window.
17. **Restart game and Start Another Game reset cards.** Existing players keep their seats but receive new cards and clean marks in one atomic update, the game number increments, elapsed timers reset, and waitlisted players fill any open seats. Players may join again while the room is back in the lobby.
18. **Reconnects are automatic.** Clients retry the WebSocket every 1–2 seconds, restore host presence, and re-subscribe to active paths. Identity and room state survive refreshes through `localStorage` and the room tree.
19. **The network is the transport.** The app cannot fix isolated guest networks, VPNs, or firewall rules; those are host-network concerns.
20. **Firebase is optional.** The default local flow never loads the Firebase SDK or its config. Firebase mode requires the config file, Anonymous Auth, published rules, and the emulator or a real project.
21. **The announcer is host-led.** Spoken calls use the host browser's `speechSynthesis`; players can opt in to hear the same calls on their own device, muted by default. The host's voice and speed are synced to the room, but voice availability and pronunciation still vary by browser and operating system. Announcer settings live in the host browser's `localStorage`.
22. **The waitlist caps at 50.** Names must be unique across seated players and the queue. Promotion happens only when the room returns to the lobby, in `joinedAt` order, and waitlisted players never keep a room alive.
23. **Elapsed time is derived from authoritative room timestamps.** `startedAt`, `pausedAt`, `pausedTotalMs`, and `finishedAt` are stored on the room and read with backend `serverTime()`; the clock freezes on pause and finish, continues across Classic rounds, and resets on restart.
24. **Fullscreen is best-effort.** Browsers grant it only during a user gesture, iOS Safari has platform limits, and `Esc` exits fullscreen. Unsupported browsers keep normal chrome, and the optional manifest only affects installed/standalone launches.

---

## Production notes

- Replace the in-memory local server with a persistent, authenticated backend before using this beyond a trusted LAN.
- Bind player and host identities to verified accounts if rooms become public.
- Move draw selection and claim validation fully server-side for competitive play; the current host browser is trusted.
- Add host recovery, player removal, reconnect banners beyond the current indicator, and room history if the game moves beyond a single evening.
