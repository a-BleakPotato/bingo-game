# Bingo Night

A local-first, realtime multiplayer bingo game for one host screen and up to **50 players** on the same Wi-Fi. Players use their phones, the host uses a laptop connected to a TV or projector, and every card, mark, call, and claim syncs through a small WebSocket server running on the host machine.

The server allows at most **5 active rooms** at a time. A sixth room is rejected with **“All 5 rooms are in use. Try again when a host closes their room.”** Closing a room frees its slot immediately. See [Room lifecycle](#room-lifecycle).

The default flow needs **only Node.js** — no Firebase account, emulator, Java install, login, or internet connection. Firebase is still supported as an optional second backend for later.

---

## What you need

- **Node.js 18 or newer** (Node 20/22 LTS recommended)
- npm 9+
- A modern browser on the host machine and on each player's phone
- Everyone on the **same Wi-Fi / LAN** as the host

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

Open that **LAN URL** on the host machine — not `localhost`. The host screen shows a warning if it is opened through `localhost`, `127.0.0.1`, or `::1`, because phones cannot reach those addresses.

Phones load the page from the host's LAN address and connect back to the same hostname on port **3001**, so make sure both ports are reachable on your local network.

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
| `npm test` | Game-logic, announcer, shortcut, and local-server tests |

---

## How to play

1. On the host machine, open `http://<LAN-IP>:5173` and choose **Create a room**.
2. The host screen shows a **5-character room code**, a QR code, and a join link.
3. Players scan the QR code (or open the join link) on their phones.
4. A player enters the room code if it was not pre-filled, then chooses a display name between 1 and 12 characters.
5. The player gets a unique 5×5 card. The center is a free space.
6. While everyone joins, the host picks a **Game mode** (Classic, Blackout, or Pattern) and, for Pattern, builds the winning pattern on the 5×5 editor.
7. When everyone is in, the host presses **Start game**. The mode locks as soon as the game starts.
8. The host picks **Manual** or **Auto** draw in the Controls card. Manual draws exactly one ball per **Draw ball** press; Auto shows **Start Auto Draw**, which calls the first ball and then repeats every **10–15 seconds** with a live countdown. The host can switch modes, pause, and resume at any time. On the host keyboard, **Space** draws or starts auto-draw and **P** pauses or resumes.
9. Players tap called numbers on their cards. Tapping a number that has not been called shakes the cell and does nothing.
10. When a player completes the winning pattern, their **BINGO** button unlocks. The first valid claim wins the round, and auto-draw stops.
11. The local server validates every claim against the authoritative called-number list and the player's saved card/marks before the host locks in the winner.
12. In Classic, the host starts the next round from the winner overlay. After the final round (or the single round in Blackout/Pattern), the host can **Start Another Game** or **Close Room**.

### Game modes

| Mode | Length | Win condition |
| --- | --- | --- |
| **Classic** | 3 rounds | LINE, then DOUBLE, then BLACKOUT |
| **Blackout only** | 1 round | Every space on the card; the center is already free |
| **Pattern** | 1 round | Every cell the host selected; the free center counts if it is part of the pattern |

The mode picker appears in the lobby and is locked once the game starts.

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
- **Auto** — press **Start Auto Draw** to call the first ball immediately and start the countdown. The next ball arrives every 10–15 seconds; the host can change the interval live.

Switching **Auto → Manual** stops the timer. Switching **Manual → Auto** waits for the host to press **Start Auto Draw** again rather than resuming on its own. **Pause** and **Resume** work in both modes. Auto-draw keeps running between Classic rounds and stops when a valid claim wins the round.

### Host shortcuts

The host screen listens for two keys while a game is running:

| Key | Manual mode | Auto mode |
| --- | --- | --- |
| **Space** | Draw one ball | Start auto-draw (ignored once it is running) |
| **P** | Pause / resume | Pause / resume |

Shortcuts use the same code path as the on-screen buttons, so they only fire when that button would be enabled. They are ignored in the lobby, between rounds, after the game ends, while the winner overlay is open, while typing in a form field, and when a modifier key is held. Holding a key down does not repeat the action.

### Announcer

The **Announcer** card on the host screen speaks each called ball out loud, for example **“B, 8”**, using the browser's built-in speech synthesis. It is host-only: phones never speak, and nothing is stored in the room, so reloading the host page does not replay old calls. The host can turn it on or off, choose an installed browser voice (English voices are preferred), adjust the speed, and press **Test voice**. Settings are remembered in `localStorage`. If the browser has no speech synthesis, the controls are replaced by a short “not supported” note and the game runs normally.

### Start Another Game

After the final round, the host overlay shows **Start Another Game** and **Close Room** (players see the same result with a **Waiting for the host…** note and no buttons). **Start Another Game** resets the room in one atomic update:

- The game number increments, the room returns to the **lobby**, and the round resets to 1.
- Called balls, the current ball, any pending claim, round winners, and the auto-draw timer are cleared.
- Every existing player keeps their seat and gets a freshly generated card, and all marks are cleared.
- The room code, players, mode, and pattern are kept, so the group can play the same style again.
- New players may join again while the room is back in the lobby, up to 50 players with unique names.

### Room lifecycle

- Players can join only while the room is in the **lobby**.
- At most **5 rooms** may exist at once. The shared limits live in `js/limits.js` (`MAX_ROOMS = 5`, `MAX_PLAYERS = 50`, `HOST_GRACE_MS = 45_000`).
- Rooms live in the local server's memory at `rooms/{CODE}` with an `activeRooms/{CODE}` index entry. Both are written together.
- **Close Room** deletes `rooms/{CODE}` and `activeRooms/{CODE}` immediately, in any game status. The slot is free as soon as the delete lands, and players see **“Room closed.”**
- Leaving the host page (`pagehide` / `beforeunload`) closes the room without waiting for a WebSocket round-trip: the local backend uses `navigator.sendBeacon()` (or a keepalive `fetch`), and Firebase removes the room directly and relies on `onDisconnect()` only if the unload request cannot finish.
- If the host connection drops unexpectedly, the server records `hostDisconnectedAt` and gives the host **45 seconds** (`HOST_GRACE_MS`) to reconnect.
- Reconnecting inside that window clears the marker and keeps the room and its slot.
- If the host does not return, the room and its index entry are deleted and every player sees **“Host left, room closed.”**
- Before every room creation the server also sweeps stale rooms: `hostDisconnectedAt` older than `HOST_GRACE_MS`, or no `hostLastSeenAt` heartbeat for `2 × HOST_GRACE_MS`. Players never keep an abandoned room alive.
- Reloading the host page counts as leaving: `pagehide` closes the old room, so a reload starts a fresh room with a new code. Reloading a player page while the room is still open restores the same player, card, marks, and game screen from `localStorage`; if the host closed, the player is returned to the landing page.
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
│   ├── limits.js              Shared MAX_ROOMS / MAX_PLAYERS / HOST_GRACE_MS + stale check
│   ├── game-logic.js          Pure rules, modes, patterns, checkWin, claim validation
│   ├── announcer.js           Host speech-synthesis wrapper and saved voice settings
│   ├── shortcuts.js           Pure host keyboard-shortcut decision helper
│   ├── host.js                Host UI, mode editor, draw modes, announcer, shortcuts, restart
│   └── player.js              Join flow, draw header, card marks, pattern preview, BINGO
├── server/
│   ├── index.js               WebSocket message router + sendBeacon close endpoint
│   └── store.js               In-memory JSON tree + atomic create/join/claim/draw + room sweep
├── scripts/
│   └── print-lan-url.js       Prints LAN host URL at startup
├── tests/
│   ├── game-logic.test.js     Pure rules, modes, presets, checkWin tests
│   ├── announcer.test.js      Speech text, settings, voice selection, controller tests
│   ├── shortcuts.test.js      Host shortcut guards and key mapping tests
│   └── local-server.test.js   Join cap, claims, draw modes, restart, host cleanup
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
heartbeatHost(roomCode, hostId)
closeRoomBeacon(roomCode, hostId)   // local backend: sendBeacon/pagehide path
sweepStaleRooms()                   // Firebase backend
createRoom(roomCode, hostId, initialState)
  -> { ok } | { error: "rooms_full" | "code_taken" }
joinRoom(roomCode, playerId, name, card) -> { ok } | { error }
claimRound(roomCode, playerId, round) -> { ok } | { error }
startAutoDraw(roomCode, number, intervalSec) -> { ok } | { error }
setDrawMode(roomCode, drawMode) -> { ok } | { error }
startGame(roomCode, mode, pattern) -> { ok } | { error }
startNextRound(roomCode, number, intervalSec) -> { ok } | { error }
setPaused(roomCode, paused) -> { ok } | { error }
setInterval(roomCode, intervalSec) -> { ok } | { error }
finalizeClaim(roomCode, claimKey) -> { ok } | { error }
rejectClaim(roomCode, claimKey, intervalSec) -> { ok } | { error }
clearClaim(roomCode, claimKey) -> { ok } | { error }
closeRoom(roomCode, hostId?)        // local backend checks the host when supplied
cleanupAbandonedRoom(roomCode)
```

`subscribe()` fires immediately with the current value and again whenever anything at or below the path changes, matching Firebase's `onValue` behavior. `joinRoom`, `claimRound`, `startGame`, `startNextRound`, `startAutoDraw`, `setDrawMode`, and finalize/reject are atomic on both backends: they run as one step, so simultaneous joins cannot exceed 50 players and simultaneous BINGO claims produce exactly one winner.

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
    mode: "classic" | "blackout" | "pattern"
    pattern: number[] | null    // selected cell indexes; pattern mode only
    gameNumber: number          // starts at 1, increments on Start Another Game
    round: 1 | 2 | 3
    playerCount: number
    players/
      {PLAYER_ID}/
        name: string
        joinedAt: number
        card: number[25]        // 0 = free center
        marks/                  // keyed by called number
          {NUMBER}: true
    drawn: number[]             // authoritative called-ball list
    current: { letter, number } | null
    drawMode: "auto" | "manual"
    autoRunning: boolean        // true only while the auto-draw loop is live
    timer:
      intervalSec: number
      nextDrawAt: number | null
      pausedRemainingMs: number
    claim:
      { playerId, name, round, claimedAt, wasAutoRunning } | null
    roundWinners/
      {ROUND}: { playerId, name, round, claimedAt }
    hostDisconnectedAt: number | null
    hostLastSeenAt: number        // host heartbeat; stale after 2 × HOST_GRACE_MS
```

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

The rules require `auth != null`. Hosts may write and delete only their own room; players may write only their own `players/{uid}` entry once in the lobby and their own `marks`. Room-level fields such as `drawn`, `current`, `status`, and `timer` are host-owned, and there is no public `rooms` listing. The `activeRooms` transaction is the primary 5-room guard; rules enforce `playerCount <= 50` and name length 1–12. Full cheat-proofing (server-side draw selection and claim validation) still needs a **Cloud Function** — see [Production notes](#production-notes).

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

You opened the host page through `localhost` or `127.0.0.1`. Use the LAN URL printed in the terminal, for example `http://192.168.1.42:5173`. The QR code and join link also use that LAN address.

### A phone cannot open the LAN URL or the game stays on “Reconnecting…”

- Confirm the phone and host are on the **same network**. Guest Wi-Fi networks often isolate clients from each other (“AP isolation” / “client isolation”); use the main Wi-Fi or a phone hotspot instead.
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
6. **Up to 50 players.** Joins are atomic, so the 51st simultaneous join is rejected. There is no kick or leave flow; a closed player tab leaves their entry in the room.
7. **Five active rooms.** Room creation is atomic, so simultaneous creates can never exceed five. Closing a room or letting it go stale frees the slot.
8. **Cards and marks persist across Classic rounds.** Rounds 2 and 3 continue from the same card and the same called-ball list. Only the winning pattern changes.
9. **Blackout and Pattern modes are single-round games.** Their first valid claim finishes the game; there is no second round.
10. **A pattern needs at least one selected cell besides the free center.** The center counts as marked when it is included. Extra marks outside the pattern are allowed.
11. **The game mode is chosen in the lobby and then locked.** Start Another Game keeps the same mode and pattern for the next game.
12. **A standard 75-ball card uses five numbers from each 15-number column.** Each column leaves ten numbers unused on that card.
13. **Room codes are five characters** from an unambiguous alphabet (no I, O, 0, or 1).
14. **The draw interval is 10–15 seconds.** The host can change it live; changes apply to the next scheduled draw. Manual mode has no timer.
15. **Host presence is enforced by both backends.** A dropped host has 45 seconds to reconnect; explicit close and page exit delete immediately. Players also keep a fallback cleanup timer so an abandoned room is removed even if the server misses a notification.
16. **A BINGO claim is final for the round.** Once validated, the round stops. Classic continues only when the host presses the next-round control; Blackout and Pattern go straight to the final overlay.
17. **Start Another Game resets cards.** Existing players keep their seats but receive new cards and clean marks in one atomic update. Players may join again while the room is back in the lobby.
18. **Reconnects are automatic.** Clients retry the WebSocket every 1–2 seconds, restore host presence, and re-subscribe to active paths. Identity and room state survive refreshes through `localStorage` and the room tree.
19. **Wi-Fi is the transport.** The app cannot fix isolated guest networks, VPNs, or firewall rules; those are host-network concerns.
20. **Firebase is optional.** The default local flow never loads the Firebase SDK or its config. Firebase mode requires the config file, Anonymous Auth, published rules, and the emulator or a real project.
21. **The announcer is host-side only.** Spoken calls use the host browser's `speechSynthesis`; voice availability and pronunciation vary by browser and operating system. Announcer settings live in the host browser's `localStorage` and are not part of room state.

---

## Production notes

- Replace the in-memory local server with a persistent, authenticated backend before using this beyond a trusted LAN.
- Bind player and host identities to verified accounts if rooms become public.
- Move draw selection and claim validation fully server-side for competitive play; the current host browser is trusted.
- Add host recovery, player removal, reconnect banners beyond the current indicator, and room history if the game moves beyond a single evening.
