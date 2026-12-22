# Mirro architecture

## Services

```mermaid
flowchart LR
  subgraph Browser
    UI[React UI + canvas renderer]
    YD[(Y.Doc)]
    IDB[(IndexedDB cache)]
    UI <--> YD
    YD <--> IDB
  end
  YD <-- "y-websocket protocol /sync/:boardId" --> SYNC
  UI -- "REST /api" --> API

  subgraph "API instance (MODE=api), N of these"
    API[Express API: auth, workspaces, permissions, comments, versions, objects, AI jobs]
    SYNC[Sync server: role-checked websocket]
    ROOM[(Live BoardRoom: in-memory Y.Doc per board)]
    API --> ROOM
    SYNC <--> ROOM
  end

  ROOM <-- "pub/sub: updates + presence" --> REDIS[(Redis)]
  ROOM -- "append updates, compact snapshots" --> PG[(Postgres)]
  API --> PG

  WORKER["AI worker (MODE=worker)"] -- "claim jobs: FOR UPDATE SKIP LOCKED" --> PG
  WORKER -- "Gemini API" --> GEMINI[(gemini-3.5-flash-lite)]
  WORKER -- "POST /api/internal/boards/:id/ai-apply" --> API
```

There is one codebase, and `MODE` selects the service:

- `api`: REST API plus the realtime sync server. They share the in-memory documents, so a REST write is the same Yjs transaction a websocket client would send.
- `worker`: the async AI worker.
- `all`: both in one process, for development or a minimal deployment.

## Data model

### CRDT document (one `Y.Doc` per board)

| Key | Type | Contents |
|---|---|---|
| `objects` | `Y.Map<id, Y.Map>` | One nested map per canvas object: `type, x, y, w, h, text, color, z, from, to, fontSize` |
| `aiRuns` | `Y.Map<jobId, object>` | Per AI edit: `created` objects, `before`/`after` field values, `undone`, `by` |
| `meta` | `Y.Map` | `commentCounts`, `commentsRev`, written by the server so badges update live |

- Connectors store `from` and `to` object ids. Endpoints are computed at render time, so moving a shape moves its arrows.
- Frames are rectangles. Children are found geometrically (objects inside the frame move with it).
- Z-order is a float `z`. Frames sit in a lower band.

### Postgres

| Table | Purpose |
|---|---|
| `users`, `workspaces`, `workspace_members(role)` | Identity and workspace-wide roles |
| `boards`, `board_members(role)`, `share_links(token, role, revoked)` | Per-board roles and link sharing |
| `board_updates(id, board_id, data bytea)` | Append-only incremental Yjs updates |
| `board_snapshots(board_id, data, upto_id)` | One compacted full state per board, covering updates up to `upto_id` |
| `board_versions(id, data, label, object_count)` | Named or autosaved points in time for history and restore |
| `comments(object_id, parent_id, body, resolved)`, `notifications` | Threads, @mentions, inbox |
| `ai_jobs(kind, input, status, progress, message, result)` | Async AI queue and progress |

## How conflicts resolve

Yjs is a sequence/map CRDT. Each client has a `clientID`, and every operation carries a Lamport-style clock `(clientID, clock)`. Replicas apply the same set of operations and converge to the same state regardless of order or duplication.

- **Different objects** never conflict.
- **Different fields of the same object** never conflict. Each object is its own `Y.Map`, so one user moving a note while another edits its text keeps both changes. The unit test is `model.test.ts`, and the e2e offline test checks this across a disconnect.
- **The same field written concurrently** (two people drag the same note at the same time): Y.Map keeps one value per key. When two writes are concurrent (neither saw the other), Yjs picks the deterministic winner by client id. Every replica picks the same one, so the board converges; the e2e "6 browsers move one object" test checks this. Later writes always win over earlier ones they had seen.
- **Delete vs. edit:** a deleted object stays deleted. An edit to a field of a deleted map has nothing to show.

**Trade-off:** `text` is a plain string field, not a `Y.Text`. Concurrent typing inside the same note therefore resolves last-writer-wins on the whole string, instead of merging characters. I chose this because it keeps the object schema flat and the REST API simple (`text` is a string in and out). Simultaneous typing in one sticky is rare in retros and brainstorms. Switching `text` to `Y.Text` would give character merging if needed.

## How permissions are enforced

- **REST:** `requireBoardRole(min)` resolves the effective role as `max(board role, workspace role)` and returns 404 or 403.
- **Websocket:** the token and role are checked on upgrade. For viewers and commenters, the server answers sync step 1 (so they can read) but **drops every sync step 2 or update message**, so a modified client cannot write to the CRDT. Presence (cursors) is allowed for everyone. The e2e test injects a write from a viewer browser and checks that the server never applies it.
- **Comments:** commenter or higher. AI board edits: editor or higher. AI critique only leaves comments, so commenters can run it.

## How snapshots and updates are stored

1. Every change to a live board's doc (from a websocket client, REST, AI or restore) fires `doc.on('update')`.
2. Updates are buffered for 40 ms, merged with `Y.mergeUpdates`, and appended as **one row** in `board_updates`. REST and AI requests `await` this flush, so a 2xx response means the change is durable.
3. **Load:** read the board's snapshot, then apply every update with `id > upto_id`. Yjs updates are commutative and idempotent, so ordering or duplication can't corrupt state.
4. **Compaction:** after `COMPACT_EVERY` (200) appended rows, and when a board unloads after 60 s idle, the server:
   - locks the board row (`FOR UPDATE`)
   - reads the snapshot plus all newer updates **from the database** (not from memory, so another instance's updates are never lost)
   - re-encodes them through a fresh `Y.Doc`, which garbage-collects deleted content
   - writes the new snapshot and deletes the folded rows, all in one transaction

   The unit test `persistence.test.ts` checks the round trip.
5. **Versions** are full encoded states:
   - saved manually
   - autosaved every 10 minutes while a board changes
   - saved as "Before restore" automatically before any restore

## How restore works

Restore never rewinds CRDT history, because that would break every client's state vector. The server loads the old version into a temporary doc and runs `reconcileObjects` on the live doc in one transaction. That transaction:

- deletes objects that weren't in the version
- re-adds missing ones
- rewrites only the fields that differ

The result is an ordinary forward edit, so it syncs live, merges with offline clients, and can itself be undone by restoring the "Before restore" version.

## How the AI edit stays undoable for everyone

1. `POST /api/boards/:id/ai/:kind` inserts an `ai_jobs` row and returns 202. The browser polls `/api/ai/jobs/:id` for `progress` and `message`.
2. The worker claims the job with `SKIP LOCKED` and reads the board from Postgres. It calls Gemini with a JSON schema (structured output via `generationConfig.responseSchema`), then deterministically lays out the result. For diagrams this is a layered left-to-right layout; for clusters, one frame per theme.
3. The worker posts the result to the API instance that owns the live doc. The API applies it as **one Yjs transaction**, and in that same transaction writes an `aiRuns[jobId]` entry holding:
   - the full objects it created
   - the previous value of every field it changed, such as notes' old positions
4. Because it's one transaction, every client receives it atomically, like any other edit.
5. Undo works two ways:
   - **For the user who ran it:** their client sees the new `aiRuns` entry by them and pushes an "AI" step into their personal undo history. Ctrl+Z then reverts it, interleaved correctly with their own `Y.UndoManager` steps.
   - **For anyone else with edit rights:** the AI panel lists every run with Undo and Redo buttons.

   Undo deletes the created objects and restores the recorded previous values. Redo re-creates them with the same ids. Both are normal CRDT transactions, so the undo itself syncs to everyone and works on any client, even if the original requester has left.

Personal undo for ordinary edits uses `Y.UndoManager` with `trackedOrigins = {this client's origin}`. It only reverts your own changes and never a collaborator's (e2e: "undo is per user").

## Realtime scale-out (2+ instances)

Each instance keeps a live `BoardRoom` only for boards someone is using there. When `REDIS_URL` is set:

- Every local update and awareness change is published on `mirro:board:<id>`, framed with the instance id so an instance ignores its own echo.
- Other instances that have the board loaded apply it with origin `redis` and forward it to their sockets.
- Only the originating instance persists the update.
- Compaction reads from the database, and Yjs is idempotent, so a missed or duplicated pub/sub message can't corrupt anything. A client that misses one still converges at its next sync.

## Performance

| Concern | Approach | Result |
|---|---|---|
| Load | One compacted snapshot plus a few updates, and one websocket sync message. The IndexedDB cache makes repeat opens instant. | 2,000-object board: navigation to fully synced in ~70 ms locally (e2e asserts < 2 s) |
| Rendering | Immediate-mode canvas 2D, redrawn only when dirty | Smooth panning at 2,000 objects |

Rendering details:

- Viewport culling, so only visible objects are drawn.
- A wrapped-text layout cache keyed by text, width and font.
- Level of detail: text becomes grey bars below 35% zoom.
- Shadows are skipped at low zoom.

## Trade-offs and what I'd do next

- **`text` as a string, not `Y.Text`:** a simpler schema and REST, at the cost of character-level merging (see above). Next step: `Y.Text` for multi-line text objects.
- **AI applied server-side** rather than by the requesting client: it works even if the requester closes the tab, and the inverse is stored in the doc. The cost is a custom undo entry instead of a native `UndoManager` item.
- **Postgres as the job queue** (`SKIP LOCKED`) instead of BullMQ: one less dependency, and good enough for this load. Next step: `LISTEN/NOTIFY` to drop the 500 ms poll.
- **Comments in Postgres, not the CRDT:** they need server-side notifications and permissions. The CRDT only carries a counter so badges stay live.
- **Next:** a spatial index (R-tree) for hit testing beyond ~20k objects, WebGL rendering, and per-object locks.
