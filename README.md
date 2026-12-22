# Mirro: realtime collaborative whiteboard with an AI facilitator

Mirro is an infinite canvas where many people edit at once with no conflicts. Offline edits merge cleanly when you reconnect. An AI facilitator clusters sticky notes, turns text into diagrams, summarises the board and reviews system designs. Every AI result lands as a normal, undoable CRDT edit.

- **Live app:** https://mirro-94j3.onrender.com
- **Architecture, data model and trade-offs:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Test logins

With `SEED_DEMO=1` (on in the deployment), these accounts exist and own a sample board, **Demo team → Sprint 42 retro**. The password for all of them is `mirro-demo-2026`. The login page also has one-click buttons for each.

| Role | Email |
|---|---|
| Owner | `owner@demo.mirro` |
| Editor | `editor@demo.mirro` |
| Commenter | `commenter@demo.mirro` |
| Viewer | `viewer@demo.mirro` |

You can also sign up with any email.

### Opening a board with an eval token

Any board URL accepts `?token=<jwt>`. For example, `/b/<board_id>?token=<editor_token>` signs that browser in as that user. This lets the tokens from `POST /api/eval/session` open the board in several browsers.

## Required test hooks (kept exactly)

These are enabled with `EVAL_HOOKS=1`.

| Endpoint | Notes |
|---|---|
| `POST /api/eval/session` | Creates a board with four users. Returns `{board_id, owner_token, editor_token, commenter_token, viewer_token}`. |
| `GET /api/boards/{board_id}/objects` | Returns `{"objects": [{id, type, x, y, w, h, text, ...}]}`. Viewer or higher. |
| `POST /api/boards/{board_id}/objects` | Body `{type: sticky\|rect\|ellipse\|text\|connector\|frame, x, y, w, h, text}`. Returns `{id}`. Editor or higher. |
| `PATCH /api/boards/{board_id}/objects/{id}` | Updates the fields sent. Editor or higher. |
| `DELETE /api/boards/{board_id}/objects/{id}` | Extra. |

Send `Authorization: Bearer <token>`. REST writes are applied as Yjs transactions to the same live document the browsers are synced to, so they show up on every canvas immediately.

## Feature status

| Requirement | Status | Where |
|---|---|---|
| **M1** Auth, workspaces, boards, roles enforced server-side, share links | ✅ | `server/src/permissions.ts`, `api/routes/*`, websocket read-only enforcement in `sync/wsServer.ts` |
| **M2** Infinite pan and zoom; sticky, rect, ellipse, text, connector, frame; select, move, resize; per-user undo and redo | ✅ | `web/src/board/Canvas.tsx`, `render.ts`, `store.ts` |
| **M3** CRDT sync, live cursors and names, 10+ concurrent editors, reconnect and offline merge | ✅ | Yjs + y-websocket, IndexedDB offline cache. e2e: 6 browsers + 30 REST writers, offline merge test |
| **M4** Snapshot compaction, version history with restore, 2,000 objects load in < 2 s | ✅ | `docs/persistence.ts`, `api/routes/versions.ts`. e2e load test |
| **M5** Comments on objects, threads, @mentions, notifications | ✅ | `api/routes/comments.ts`, `CommentsPanel.tsx`, `NotificationBell.tsx` |
| **M6** AI: cluster, text to diagram, summary; async with progress; synced and undoable | ✅ | `server/src/ai/*`, `AIPanel.tsx` |
| **G1** Export PNG, SVG, PDF; templates (retro, user journey, brainstorm, system design) | ✅ | `exporter.ts`, `templates.ts` |
| **G2** Smooth panning at 2,000 objects | ✅ | Viewport culling, cached text layout, low detail when zoomed out. Use "⋯ → Stress test" to try it |
| **Bonus** Voice to sticky notes | ✅ | Web Speech API (Chrome or Edge) in the AI panel |
| **Bonus** AI "critique my system design" that leaves comments | ✅ | Posted as threaded comments by the "Mirro AI" user |
| **Bonus** Realtime across 2 instances (Redis pub/sub) | ✅ | `docs/redisBus.ts`; `e2e/scale.spec.ts`; `docker-compose.yml` runs 2 instances |

**Known limits.** Text inside one object is a whole-field value, so two people typing in the same note at the same instant end with one version (last writer wins). Different notes, and different fields of the same note, always merge. See ARCHITECTURE.md for why.

## Running locally

Requirements: Node 20+ and Postgres. Redis is optional.

```bash
npm install
cp .env.example .env          # then set DATABASE_URL etc.; createdb mirro
npm run build                 # builds the web client into web/dist
npm start                     # API + sync + AI worker on :4000, also serves the web app
```

For development with hot reload, run `npm run dev` (API on :4000, Vite on :5173 proxying `/api` and `/sync`).

To run the full multi-service stack, with two realtime instances behind Redis and a separate AI worker, use `docker compose up --build`. The two instances are served on :4000 and :4001.

### AI configuration

Set `GEMINI_API_KEY` (a free key, no card required: https://aistudio.google.com/apikey). The model defaults to `gemini-3.5-flash-lite` and can be changed with `AI_MODEL`. Without a key, every AI feature still works using built-in heuristics: TF-IDF/concept clustering, diagram templates and `A -> B` parsing, extractive summaries, and rule-based critique. The panel says when this is the case.

## Tests

```bash
npm test                                 # unit: CRDT merge rules, compaction round-trip, AI layout (needs Postgres: mirro_test)
npm run build && npm start &             # then, against the running app:
E2E_URL=http://localhost:4000 npm run e2e
E2E_URL=http://a:4000 E2E_URL_2=http://b:4001 npm run e2e   # also runs the 2-instance Redis test
```

The e2e suite (Playwright) covers:

- 6 browsers plus 30 concurrent REST writers, with no lost edits and convergence on conflicts
- Offline edits merging on reconnect
- Viewers and commenters blocked even when they bypass the UI
- Per-user undo
- AI edits synced to everyone and undoable
- 2,000-object board load time

## Deployment

The repo includes a `Dockerfile` and a Render blueprint (`render.yaml`) for the free deployment this project actually uses: one Render free web service running `MODE=all` (API, realtime sync and the AI worker all in one process), with Postgres hosted separately on [Neon](https://neon.tech)'s free tier.

Why Postgres isn't on Render too: Render's free Postgres instances expire after a limited window, which would take a graded submission's link down. Neon's free tier doesn't expire (it only scales compute to zero when idle, waking in well under a second on the next request), and `db.ts` already detects `neon.tech` in `DATABASE_URL` and enables the TLS settings it needs.

To deploy:

1. Create a free Postgres project at [neon.tech](https://neon.tech) and copy its connection string.
2. In the Render dashboard: **New → Blueprint**, connect this repo. Render reads `render.yaml`.
3. When prompted, set `DATABASE_URL` to the Neon connection string, and `GEMINI_API_KEY` (free, no card: https://aistudio.google.com/apikey) if you want live AI instead of the heuristic fallback. `JWT_SECRET` and `INTERNAL_SECRET` are generated for you.
4. Once deployed, check `GET /api/health` returns `{"ok":true,...}`.

Redis and a separate AI worker service are optional and only needed to run multiple realtime instances behind one board (for horizontal scale-out) -- see `docker-compose.yml` for that setup, exercised by `e2e/scale.spec.ts`.

## AI usage log

| What | Tool | Notes |
|---|---|---|
| Initial scaffold, server modules, canvas renderer, panels, tests, docs | Claude Code (Claude Opus 5.5) | Generated from my architecture plan, then reviewed and tested end to end with Playwright |
| Bug found in testing: new note's text editor lost focus | Claude Code | Caught by the e2e suite. Fixed by preventing the default pointerdown focus change on the canvas |
| Heuristic clustering quality | Claude Code | Added a concept lexicon after seeing poor bag-of-words results on short notes |
| AI facilitator at runtime | Gemini API (`gemini-3.5-flash-lite`), free tier | Structured JSON output via `generationConfig.responseSchema`; switched to Gemini from an earlier Claude-based version to keep the deployment fully free |

*(Add your own entries as you continue: prompts, what you changed by hand, what you rejected.)*
