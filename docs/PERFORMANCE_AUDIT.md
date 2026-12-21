# Performance & Power-Efficiency Audit — Implementation Handoff

> **Audience:** Implementing coding agent.
> **Goal:** Dramatically reduce iPhone PWA battery drain during 45–90 minute gym workouts (idle CPU/GPU wakeups, audio hardware locks, cellular radio wakeups) and improve cold-start speed & runtime responsiveness across frontend and backend.
> **Execution order:** Implement tasks in priority order (**P0 → P1 → P2**). Run verification checks after each group. Do not change user-visible features, German copy, or offline guarantees unless explicitly noted.

---

## 1. Baseline Measurements (Measured 2026-12-17)

### Frontend Production Build (`cd frontend && npm run build`)
| Asset | Raw Size | Gzip Size | Notes |
|---|---:|---:|---|
| `dist/assets/index-*.js` | **1,190.55 kB** | **323.66 kB** | Monolithic bundle: includes all 9 screens, `recharts`, `react-markdown`, `zod`, `shared/exercises.json` (172 kB), plan templates |
| `dist/assets/MuscleBody3D-*.js` | **650.57 kB** | **165.29 kB** | Three.js + GLTFLoader + MeshoptDecoder (already lazy-loaded) |
| `dist/assets/index-*.css` | 24.69 kB | 6.29 kB | |
| `dist/models/muscle-body.glb` | **1,024 kB** | — | Precached by Workbox on every install |
| Workbox SW precache | **3,258.14 KiB** | — | 14 entries |

### Test Suite Baseline
- **Frontend (`cd frontend && npm test`):** `18/18` test files, `120/120` tests passing.
- **Backend (`cd backend && npm test`):** `37/39` test files, `392/394` tests passing.
  - **Pre-existing failures (do not confuse with regressions):**
    1. `backend/test/exerciseSwap.test.js` — `speichert den Tausch und liefert ihn beim Resume zurück` (404 vs 200)
    2. `backend/test/progressionSnooze.test.js` — `Snoozes sind pro Nutzer isoliert` (`[]` vs `[{ user_id: 1 }]`)

### Target Goals
- **Idle WebGL / GPU:** `0 FPS` (0 draw calls/sec) when 3D model is static (`heat` mode, off-screen, backgrounded, or reduced motion).
- **Rest-timer CPU:** Zero full-screen `Heute` re-renders per second; countdown isolated to timer UI; no duplicate audio ticks.
- **Audio hardware:** `AudioContext` suspended when idle/muted — never held running across a 90–180 s rest period.
- **Radio / Network:** Zero `refetchOnWindowFocus` storms on iPhone lock-screen wakes; remove dead/duplicate API calls on `Fortschritt` and per-set `sessions-recent` refetches.
- **Initial JS Bundle:** Reduce `index-*.js` by **≥ 45–60%** (target `< 150–180 kB` gzipped) via route/modal code splitting and decoupling `shared/library`.
- **Transfer Size:** Enable `zstd`/`gzip` in Caddy (~70% wire-size reduction across JS, CSS, JSON).

---

## 2. P0 — Critical Battery & CPU Fixes (Highest Impact)

### P0-1: Convert Three.js 3D Muscle Map from Continuous 60 FPS Loop to On-Demand Rendering
- **Files:**
  - `frontend/src/components/MuscleBody3D.jsx` (lines 65–147, 162–275)
- **Root Cause:**
  1. Lines 249–260 run an unconditional `requestAnimationFrame(loop)` calling `renderer.render(scene, camera)` at 60 FPS **forever** while mounted—even in `heat` mode (`RecoveryMap.jsx`, where there is zero pulse animation), even when scrolled off-screen, even when the tab/PWA is backgrounded (`document.hidden`), and even when `prefers-reduced-motion: reduce` is enabled. With 28 `MeshStandardMaterial` slots and 3 lights, this issues **~1,680 WebGL draw calls/sec** while idle.
  2. Line 164 creates `new THREE.WebGLRenderer({ antialias: true, alpha: true })` without `powerPreference: 'low-power'`.
  3. Lines 128–140 group faces into slots using an **O(28 × faces)** nested loop (`for slot` → `for face`) on the main thread, and `classify()` performs 3 floating-point divisions per region per face.
- **Implementation Steps:**
  1. Add `powerPreference: 'low-power'` to `WebGLRenderer` options (line 164).
  2. Replace the unconditional `loop()` with an **on-demand render scheduler**:
     - Track `isVisible` (via `document.visibilityState === 'visible'` + `visibilitychange` listener) and `isIntersecting` (via `IntersectionObserver` on `host`).
     - Track `hasPulse`: `true` only when `!debugZones && !wantRef.current.heat && hasAnyPrimaryZone && !prefersReducedMotion()` (import `prefersReducedMotion` from `../lib/display.js`).
     - Track `isInteracting` / `isDamping` for `OrbitControls`:
       - On `controls.addEventListener('start', ...)`: set `interacting = true`, start loop.
       - On `controls.addEventListener('end', ...)`: set `interacting = false`, keep rendering until camera position + target delta between frames is `< 1e-4` (damping settled), then stop `raf`.
       - On `controls.addEventListener('change', requestRender)` (handles wheel/pinch zoom).
     - Expose `requestRender()` that renders a single frame (or starts `raf` only if `hasPulse || interacting || damping`) and only when `isVisible && isIntersecting`.
     - Call `requestRender()` after: model geometry loads (`loadGroupedGeometry().then(...)`), `applyWanted()`, `setView()`, `ResizeObserver` callback, and whenever `isVisible && isIntersecting` transitions to `true`.
     - When `!isVisible || !isIntersecting`, cancel any active `raf` immediately.
  3. Optimize `loadGroupedGeometry()` (lines 65–145):
     - Precompute `invRx: 1 / r[0], invRy: 1 / r[1], invRz: 1 / r[2]` in `REGION_TESTS` and multiply in `classify()`.
     - Replace the O(slots × faces) double loop (lines 130–140) with a 2-pass O(faces) counting sort:
       1. Count faces per slot into `counts = new Uint32Array(slotCount)`.
       2. Compute prefix sums into `offsets = new Uint32Array(slotCount)` and call `geo.addGroup(start * 3, counts[slot] * 3, slot)`.
       3. Single pass over `f = 0..faceCount-1`: write the 3 indices at `writePtr[slotOf[f]]`.
  4. Clean up `IntersectionObserver`, `visibilitychange`, and `controls` listeners in the `useEffect` return cleanup.
- **Acceptance Criteria:**
  - Opening `RecoveryMap` (`heat` mode) renders once on load, renders while dragging/damping, and stops `rAF` completely once settled (`0 FPS` idle).
  - Opening `MuscleModal` with `primary` zones pulses only while visible & intersecting (and stays static under `prefers-reduced-motion: reduce`).
  - No WebGL memory leaks on repeated open/close.

---

### P0-2: Isolate Rest-Timer Ticks & Stop Full-Screen `Heute` Re-renders Every Second
- **Files:**
  - `frontend/src/lib/restTimer.js` (lines 47–59)
  - `frontend/src/lib/useRestTimer.js` (lines 13–58)
  - `frontend/src/components/RestTimerBar.jsx` (lines 1–83)
  - `frontend/src/components/ExerciseFocus.jsx` (lines 121, 795–860)
  - `frontend/src/screens/Heute.jsx` (lines 121, 162, 216–231, 714–755, and where `RestTimerBar` / `ExerciseFocus` receive `rest`)
- **Root Cause:**
  1. `runCountdown()` (`restTimer.js:47`) runs `setInterval(..., 500)` and invokes `onTick(left)` **every 500 ms even when `left` has not changed**. In `useRestTimer.js:22`, `if (left > 0 && left <= 5) playTick()` therefore fires **twice per second** (10 beeps instead of 5).
  2. `useRestTimer()` holds `const [seconds, setSeconds] = useState(0)` inside `Heute.jsx` (a 1,580-line screen). Every second during rest (~60–75% of an entire workout = ~1,500–2,000 ticks), `Heute` re-renders completely and recomputes unmemoized derived work (`doneInWeek`, `applyWeekOrder` reading `localStorage`, `projectWeek`, `weekProgress`, `bestsByExerciseId`, `bodyweightAt`, `workoutProgress`, `estimateWorkoutSeconds`).
  3. `RestTimerBar.jsx:39-42` animates `width: ${progress * 100}%` with `transition: 'width 500ms linear'`, triggering CSS layout/reflow on every transition frame.
- **Implementation Steps:**
  1. **`frontend/src/lib/restTimer.js`:**
     - In `runCountdown(state, { onTick, onDone }, intervalMs = 500)`: track `let lastLeft = null;`. Only call `onTick(left)` when `left !== lastLeft` (update `lastLeft = left`).
     - Still check `if (left <= 0)` to clear interval and call `onDone()` once.
     - Add a `visibilitychange` listener inside `runCountdown` (guarded by `typeof document !== 'undefined'`) that calls `tick()` immediately when `document.visibilityState === 'visible'` so resuming from lock screen updates instantly without waiting for the next interval.
     - Keep signature & behavior compatible with `frontend/src/lib/restTimer.test.js` (verify all 6 tests pass).
  2. **`frontend/src/lib/useRestTimer.js`:**
     - **Remove `const [seconds, setSeconds] = useState(0)`** from `useRestTimer()` so `Heute.jsx` does NOT re-render every second!
     - Keep `runCountdown` in `useRestTimer` solely for audio (`if (left > 0 && left <= 5) playTick()`) and completion (`onDone: () => { playRestEnd(); setState(null); }`).
     - Return `{ state, active: isRestTimerActive(state), set: setState, skip, start }` (no `seconds` prop causing parent re-renders).
     - Note: if `ExerciseFocus` or `RestTimerBar` needs the live countdown number, create a tiny hook `useCountdownSeconds(timerState)` (using `runCountdown` with `onTick: setLeft, onDone: () => setLeft(0)` — only active when `timerState && !timerState.pausedAtMs`) and call it **inside** `RestTimerBar` and **inside** a small extracted `FocusRestBar` subcomponent of `ExerciseFocus`! That way ONLY the ~20-line timer bar re-renders 1×/sec—neither `Heute` nor `ExerciseFocus` re-renders!
  3. **`frontend/src/components/RestTimerBar.jsx`:**
     - Use `useCountdownSeconds(timerState)` internally instead of relying on `seconds` from `Heute`.
     - Replace the progress bar's `width: '${progress * 100}%'; transition: 'width 500ms linear'` with GPU-composited `width: '100%', transform: 'scaleX(${progress})', transformOrigin: 'left', transition: 'transform 500ms linear'`.
  4. **`frontend/src/screens/Heute.jsx`:**
     - Wrap expensive derived values in `useMemo`: `doneThisWeek`, `orderedPlan`, `projection`, `projectionByKey`, `progress`, `bests`, `bodyweightKg`.
- **Acceptance Criteria:**
  - Logging a set and letting a 60 s rest timer run triggers **0** re-renders of `Heute` during the countdown (only start and finish).
  - Final 5-second countdown plays exactly **5** ticks (1/sec), not 10.
  - `cd frontend && npm test` passes (`restTimer.test.js` green).

---

### P0-3: Fix `AudioContext` Hardware Wake Lock Leak
- **File:** `frontend/src/lib/workoutSounds.js` (lines 24–57)
- **Root Cause:**
  1. `unlockAudio()` (called whenever a rest timer starts, or when toggling sound on) creates and calls `ctx.resume()` **without checking `isSoundEnabled()`** and **without scheduling `suspendTimer`**.
  2. When sound is muted, `playTone()` returns early before `suspendTimer` is ever set, leaving `AudioContext` in `running` state (keeping iOS audio hardware powered) for the entire workout.
  3. Even when sound is enabled, `AudioContext` stays `running` for the entire 60–180 s rest period until the last 5 seconds when `playTick()` finally sets `suspendTimer`.
- **Implementation Steps:**
  1. At the start of `unlockAudio()`: `if (!isSoundEnabled()) return;`.
  2. After `ctx.resume()`, schedule `clearTimeout(suspendTimer); suspendTimer = setTimeout(() => ctx.suspend().catch(() => {}), 1500);` so iOS audio unlocks on the user gesture and then immediately sleeps until `playTone()` actually needs it.
  3. In `setSoundEnabled(enabled)`: if `!enabled && audioCtx && audioCtx.state === 'running'`, call `audioCtx.suspend().catch(() => {})` and `clearTimeout(suspendTimer)`.
- **Acceptance Criteria:**
  - Audio still plays reliably on iOS Safari at the end of a rest timer (gesture unlock works).
  - `audioCtx.state` returns to `'suspended'` within ~1.5 s after `unlockAudio()` and after tones finish, and immediately when muted.

---

### P0-4: Fix `ElapsedTimer` Tick Rate & Background Pausing
- **File:** `frontend/src/components/ElapsedTimer.jsx` (lines 15–27)
- **Root Cause:**
  1. Runs `setInterval(() => setNow(Date.now()), 1000)` even when `variant === 'minutes'` (where output only changes once every 60 seconds).
  2. Keeps ticking while `document.visibilityState === 'hidden'`.
- **Implementation Steps:**
  1. Use `const stepMs = variant === 'minutes' ? 15_000 : 1000;` (15 s keeps minute display accurate without waking every second; or align `setTimeout` to the next minute boundary).
  2. Listen to `document` `visibilitychange`: clear the interval when `document.visibilityState === 'hidden'`, and immediately call `setNow(Date.now())` + restart the interval when `'visible'`.
- **Acceptance Criteria:**
  - `variant="mmss"` updates every 1 s when visible, 0×/s when hidden, and immediately catches up on resume.
  - `variant="minutes"` wakes at most 4×/min (or 1×/min) instead of 60×/min.

---

## 3. P1 — Network / Radio Efficiency & Cold-Start Bundle Splitting

### P1-1: Stop Cellular Radio Storms (React Query Config + Redundant / Dead Queries)
- **Files:**
  - `frontend/src/main.jsx` (line 16)
  - `frontend/src/screens/Heute.jsx` (lines 96–136, 200–203, 253–311)
  - `frontend/src/screens/Fortschritt.jsx` (lines 139–200, 382, 426)
- **Root Cause:**
  1. `main.jsx:16` uses `new QueryClient()` with all defaults (`staleTime: 0`, `refetchOnWindowFocus: true`, `retry: 3`). Every time the user unlocks their iPhone between sets in the gym, React Query refetches **all 7+ active queries simultaneously**, waking the cellular radio and burning battery.
  2. `Heute.jsx:253-311` has `useEffect(..., [dayKey, plan])`: whenever `plan` refetches and gets a new object reference, it re-runs `load()`, firing an extra `GET /history`, reading IndexedDB, and **overwriting local workout state**.
  3. `Heute.jsx:200-203` calls `queryClient.invalidateQueries({ queryKey: ['sessions-recent'] })` on **every single logged set**, causing 20–30 redundant `GET /sessions/recent` requests per workout.
  4. `Fortschritt.jsx:139-144` fetches `ownProgress` (`GET /progress`) whenever `!viewPartner`, but `exerciseSection` is **only rendered when `viewPartner` is true** (line 426) — dead API call!
  5. `Fortschritt.jsx:192-200` fetches `heatmapRange` (`GET /sessions` for 2 weeks), which is a strict subset of `recapRange` (lines 151–160, which already fetches 5 weeks of sessions).
- **Implementation Steps:**
  1. **`frontend/src/main.jsx`:** Configure `QueryClient`:
     ```js
     const queryClient = new QueryClient({
       defaultOptions: {
         queries: {
           staleTime: 2 * 60 * 1000, // 2 min; mutations invalidate explicitly
           gcTime: 10 * 60 * 1000,
           refetchOnWindowFocus: false,
           retry: 1,
         },
       },
     })
     ```
     (Check if any screen relies on window-focus refetch—e.g. `Freunde.jsx` can optionally keep `refetchOnWindowFocus: true` if desired, though 2 min staleTime on tab switch is already plenty.)
  2. **`frontend/src/screens/Heute.jsx`:**
     - Stabilize the `load()` effect dependency (lines 253–311): key off `dayKey` and `plan?.id` (use a ref for `plan` or `plan?.id ?? null`) so background plan updates don't wipe in-progress sets or re-fetch `/history`.
     - Replace `onSent: () => queryClient.invalidateQueries({ queryKey: ['sessions-recent'] })` (line 201) with an in-place cache update of `['sessions-recent']` (or only update `cacheSet('sessions-recent', ...)` locally using `setsRef.current`), eliminating 20–30 network GETs per workout while preserving offline-resume behavior! Keep `invalidateQueries({ queryKey: ['sessions-recent'] })` on session start, finish, and discard.
  3. **`frontend/src/screens/Fortschritt.jsx`:**
     - Remove the unused `ownProgress` (`['progress']`) query (lines 139–144) and simplify `const progress = viewPartner ? partnerData : null;`.
     - Remove the redundant `heatmapRange` (`['sessions-recovery']`) query (lines 192–200) and pass `recapRange.sessions` directly to `<RecoveryMap sessions={recapRange.sessions} />` (`buildFreshness()` already filters to the last 72 hours!).
- **Acceptance Criteria:**
  - Switching away from the PWA and returning mid-workout fires **0** redundant network requests.
  - Logging a set fires only `POST /api/sessions/:id/sets` (no follow-up `GET /api/sessions/recent`).
  - Opening `Fortschritt` fires 2 fewer API requests (`/progress` and duplicate `/sessions`).

---

### P1-2: Code-Split Routes, Heavy Modals & Decouple `shared/exercises.json` (172 kB)
- **Files:**
  - `frontend/src/App.jsx` (lines 12–25, 95–114)
  - `frontend/src/lib/exerciseLibrary.js` (line 120) + `frontend/src/components/ExerciseDetailSheet.jsx` (line 2)
  - `frontend/src/screens/Heute.jsx` (lines 12–14, 38, 42–44)
  - `frontend/src/screens/Auswertung.jsx` (line 4, 194)
  - `frontend/vite.config.js` (line 18) & `frontend/src/sw.js` (lines 13–17)
- **Root Cause:**
  - `index-*.js` is **1,190.55 kB (323.66 kB gzip)** because `App.jsx` eagerly imports all 9 screens, pulling `recharts` (~400 kB), `react-markdown` (~150 kB), `zod` (~70 kB), `PLAN_TEMPLATES`, and `shared/exercises.json` (172 kB) into the initial bundle parsed on every cold launch of `Heute`.
  - `ExerciseDetailSheet.jsx` imports `demoSearchUrl` from `exerciseLibrary.js`, which statically imports `shared/library` (172 kB JSON) even though `demoSearchUrl` does not use the library at all!
  - `vite.config.js` precaches `muscle-body.glb` (1,024 kB) in the Service Worker on initial install.
- **Implementation Steps:**
  1. **`frontend/src/App.jsx`:**
     - Keep `Heute` statically imported (primary gym screen).
     - Convert `Login`, `Register`, `Onboarding`, `Plan`, `Fortschritt`, `Freunde`, `Kalender`, `Auswertung` to `lazy(() => import('./screens/...'))`.
     - Wrap `<Routes>` (or lazy route elements) in `<Suspense fallback={<LoadingScreen />}>`.
  2. **Decouple `demoSearchUrl` from `shared/library`:**
     - Move `demoSearchUrl` into `frontend/src/lib/display.js` (or a new tiny `frontend/src/lib/demoUrl.js`), re-export it from `exerciseLibrary.js` for backward compatibility if needed, and import it directly from the lightweight file in `ExerciseDetailSheet.jsx`.
  3. **Lazy-load heavy overlays in `frontend/src/screens/Heute.jsx`:**
     - Convert `ExerciseSwapSheet` (imports `shared/library`), `WorkoutCompleteOverlay`, `WrappedStory`, `ProgressionProposals`, and `ReadinessDialog` to `React.lazy()` wrapped in `<Suspense fallback={null}>` (only mounted when their open state is truthy).
     - Note: `monthLabel` is a tiny helper imported from `WrappedStory.jsx` — move `monthLabel` to `frontend/src/lib/dates.js` (or a tiny helper) so `Heute.jsx` and `Fortschritt.jsx` don't eagerly pull `WrappedStory.jsx`!
     - Same for `readinessAdaptations` in `ReadinessDialog.jsx`: move that pure function to `frontend/src/lib/readiness.js` so `Heute.jsx` doesn't eagerly pull `ReadinessDialog.jsx`.
  4. **Lazy-load `ReactMarkdown` in `frontend/src/screens/Auswertung.jsx`:**
     - `ReactMarkdown` is only used as a legacy fallback when `!evaluation.summary`. Wrap it in `const ReactMarkdown = lazy(() => import('react-markdown'))` with `<Suspense fallback={null}>`.
  5. **Service Worker `.glb` runtime caching (`frontend/vite.config.js` + `frontend/src/sw.js`):**
     - In `vite.config.js:18`, change `globPatterns: ['**/*.{js,css,html,ico,png,svg,glb}']` to `['**/*.{js,css,html,ico,png,svg}']` so SW install doesn't force a 1 MB `.glb` download upfront.
     - In `frontend/src/sw.js`, register a `CacheFirst` route (from `workbox-strategies`) for `/models/` (`.glb` files) with a dedicated cache name (e.g. `models-v1`) so once viewed, it works offline permanently.
- **Acceptance Criteria:**
  - Run `cd frontend && npm run build`: initial `dist/assets/index-*.js` should drop from **1,190 kB (324 kB gzip)** to **< 500 kB (< 160 kB gzip)** — verify `recharts`, `react-markdown`, `shared/exercises.json`, and `Plan` are in separate lazy chunks.
  - Workbox precache shrinks by ~1 MB+.
  - All frontend tests pass (`cd frontend && npm test`).

---

### P1-3: Enable Compression & Immutable Asset Caching in Caddy
- **File:** `deploy/Caddyfile` (lines 1–10)
- **Root Cause:** `workout.tunikb.com` has **no `encode` directive**, so Caddy serves JS, CSS, JSON API payloads, and `.glb` uncompressed over mobile networks.
- **Implementation Steps:**
  - Update `workout.tunikb.com` block in `deploy/Caddyfile`:
    ```caddy
    workout.tunikb.com {
      encode zstd gzip
      handle /api/* {
        reverse_proxy api:3000
      }
      handle {
        root * /srv/frontend
        @assets path /assets/*
        header @assets Cache-Control "public, max-age=31536000, immutable"
        try_files {path} /index.html
        file_server
      }
    }
    ```
- **Acceptance Criteria:**
  - Valid Caddyfile syntax; `/api/*` and static assets are served with `zstd`/`gzip` encoding; hashed `/assets/*` get immutable caching while `index.html` and `sw.js` remain revalidated.

---

## 4. P2 — CSS Compositor, IndexedDB & Backend SQLite Optimizations

### P2-1: Reduce GPU Blur & Compositor Layer Overhead in CSS
- **File:** `frontend/src/index.css` (lines 416–467, 512–525)
- **Root Cause:**
  1. `.mesh i` sets `will-change: transform` and `filter: blur(16px)` unconditionally on every button and every completed set pebble, forcing WebKit to retain ~20–30 offscreen GPU blur layers even while `animation-play-state: paused`.
  2. `.mesh-stage i` renders 4 huge `95vmax` elements with `filter: blur(56px)` animating continuously on overlays (`Onboarding`, `AuthShell`, `WrappedStory`, `WorkoutCompleteOverlay`, `#splash`).
- **Implementation Steps:**
  1. Remove `will-change: transform;` from `.mesh i` (line 420) and only apply it on `.btn-primary:active:not(:disabled) .mesh i, .set-logged-pulse .mesh i, .mesh-stage i`.
  2. For `.mesh-stage i`, replace `filter: blur(56px); background: var(--mN);` with pre-feathered soft radial gradients:
     `background: radial-gradient(circle, var(--m1) 0%, transparent 68%);` (and `m2`, `m3`, `m4` respectively) and remove `filter: blur(56px)` — eliminates 4 full-viewport Gaussian blur passes on mobile GPUs while keeping the same soft aurora aesthetic.
  3. *(Optional UX note — ask user before changing if unsure)*: `frontend/src/lib/splash.js:3` enforces `MIN_MS = 1500` artificial splash delay on every cold launch. Consider reducing to `600`–`800` ms or skipping when `/me` resolves from cache.

---

### P2-2: Reuse IndexedDB Connection & Batch Queue Reads
- **Files:**
  - `frontend/src/offlineQueue.js` (lines 14–40, 78–86)
  - `frontend/src/components/OfflineIndicator.jsx` (lines 12–18)
- **Root Cause:**
  - `withStore()` opens a new `indexedDB.open()` connection and calls `db.close()` on every single read/write.
  - `OfflineIndicator.refreshPending()` calls `getQueuedSets()` then `getFailedEntries()`, opening/reading/closing IndexedDB **twice** back-to-back.
- **Implementation Steps:**
  1. Cache the `openDb()` promise in `offlineQueue.js` (clear cached promise on `db.onclose` / `db.onversionchange` / error) and stop calling `db.close()` after every transaction.
  2. Add a `getQueueCounts()` helper (or read `getAll()` once) and use it in `OfflineIndicator.refreshPending()`.
- **Acceptance Criteria:**
  - `frontend/src/offlineQueue.test.js` (16 tests) continues to pass.

---

### P2-3: Eliminate SQLite Write Locks on Every GET Request & Add Missing Indexes
- **Files:**
  - `backend/src/auth.js` (lines 62–67)
  - `backend/src/db.js` (lines 11–14)
  - New migration: `backend/migrations/014_perf_indexes.sql`
  - `backend/src/routes/history.js` (lines 74–92)
- **Root Cause:**
  1. `auth.js:62-67` executes `UPDATE auth_sessions SET expires_at = ?` on **every single authenticated GET request**, acquiring a synchronous SQLite write lock even though sessions last 90 days. Parallel GETs on page load serialize on this write lock.
  2. `db.js` enables `WAL` but omits `synchronous = NORMAL` and `busy_timeout = 5000`.
  3. Core workout tables (`sessions`, `plans`, `set_logs`, `max_tests`) have **no secondary indexes** for their hottest `WHERE`/`ORDER BY` clauses.
  4. `history.js:82-92` runs an N+1 query (`SELECT ... FROM set_logs WHERE session_id = ?`) inside a `.map()` loop for `recent_sessions`.
- **Implementation Steps:**
  1. **`backend/src/auth.js`:** Only refresh `expires_at` + `setSessionCookie` when remaining lifetime is `< 60 * 24 * 60 * 60 * 1000` (i.e. once every 30 days, or once per 24 hours: `new Date(row.expires_at).getTime() - Date.now() < SESSION_TTL_MS - 24 * 60 * 60 * 1000`). Check `backend/test/auth.test.js` to ensure no test asserts that `expires_at` changes on every single request (if a test does, keep sliding-window threshold or update test accordingly — verify `auth.test.js`!).
  2. **`backend/src/db.js`:** Add:
     ```js
     db.pragma('synchronous = NORMAL');
     db.pragma('busy_timeout = 5000');
     ```
  3. **Create `backend/migrations/014_perf_indexes.sql`:**
     ```sql
     CREATE INDEX IF NOT EXISTS idx_sessions_user_status_finished
       ON sessions (user_id, status, finished_at DESC);
     CREATE INDEX IF NOT EXISTS idx_sessions_user_status_started
       ON sessions (user_id, status, started_at DESC);
     CREATE INDEX IF NOT EXISTS idx_plans_user_active
       ON plans (user_id, active);
     CREATE INDEX IF NOT EXISTS idx_set_logs_exercise_session
       ON set_logs (exercise_id, session_id);
     CREATE INDEX IF NOT EXISTS idx_max_tests_user
       ON max_tests (user_id);
     ```
  4. **`backend/src/routes/history.js`:** Batch-load `set_logs` for `recentSessionRows` in a single `WHERE session_id IN (...)` query instead of 5 separate queries.
- **Acceptance Criteria:**
  - `cd backend && npm test` has no new failures (at least `392/394` passing, `auth.test.js`, `history.test.js`, `migrate.test.js`, `sessions.test.js` all green).

---

## 5. Final Verification Checklist for Implementing Agent

1. **Frontend build & bundle check:**
   ```bash
   cd frontend && npm run build && npm run lint && npm test
   ```
   Confirm:
   - `dist/assets/index-*.js` reduced by **≥ 45–60%** vs. baseline (`1,190.55 kB` / `323.66 kB gzip`).
   - `dist/sw.js` precache reduced by **≥ 1,000 KiB** vs. baseline (`3,258.14 KiB`).
   - `18/18` test files (`120/120` tests) pass, `oxlint` clean.
2. **Backend test check:**
   ```bash
   cd backend && npm test
   ```
   Confirm `migrate.test.js`, `auth.test.js`, `history.test.js`, `sessions.test.js`, `stats`/`progress` tests all pass with 0 new failures.
3. **Report back** before/after bundle sizes, precache sizes, and list of completed tasks.
