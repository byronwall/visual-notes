# MCP connector

The app serves an MCP endpoint at `/mcp` (Streamable HTTP, stateless, JSON responses). A connected agent, such as ChatGPT or Claude, can do nearly everything the user can in the UI: read and write notes, research topics, tasks, collections, the time-blocks calendar, events and places, and the web archive, and see recent activity. [mcp-parity.md](mcp-parity.md) maps every app action to its tool, or says why it stays with the user. Planning history lives in `docs/intent/chatgpt-mcp-notes/`.

The server is built per request in `server/mcp/tools.ts`, which makes one registrar (`tool-registry.ts`) and calls one `register*Tools` per family.

## Rules

- **Agents can edit any note.** `Doc.originalSource = "chatgpt"` marks a note an agent created, and tools report it as `createdBy: "agent" | "user"`. It does not limit edits. Agents can change the body, title, or path of any note, restore its versions, embed a collection view in it, and change the text of its task blocks. The server instructions tell agents to edit a note the user wrote only when the user asked or the edit plainly serves the request, to prefer `notes_edit_blocks`, and to keep the user's wording. Every edit snapshots a `DocRevision` first, so the user can restore the earlier version from the note page. `notes_propose_edits` is for changes the user wants to review first: the user accepts each one in the editor (see [Inbox](#inbox) and [agent-inbox.md](agent-inbox.md)).
- **Metadata is open.** Task status, dates, and tags, collection values, event decisions, and note `meta` can change on any record, including the user's.
- **Deleting stays with the user**, and so do leaving research comments (agents resolve them) and layout choices (column widths, manual order, calendar settings). Agents cancel a task or a show, hide research cards (undoably), or remove a note from a collection instead.
- **Every write is visible.** It logs an `ActionEvent` with `actorType = "chatgpt"` (shown "via <client name>" in the activity timeline), and publishes a live update so open tabs refresh (see [Live updates](#live-updates)).
- **Every call is recorded.** The registrar logs one `mcp.call.<ok|refused|failed|denied>` `ActionEvent` per tool call (`server/mcp/call-log.ts`): the tool is `entityId`, the call id is `requestId`, and the payload holds the client name (`agent`), trimmed arguments, duration, refusal code, and, for writes, how many events the call caused. Domain events logged during the call get the same `requestId` and `agent` through `server/events/event-scope.ts`, so tool families never pass them along. The Activity page's **MCP** tab shows these calls with a summary of clients and top tools; the **All** tab and `activity_query` leave them out unless asked (`domain: "mcp"`).
- **Saving well** is a line of the server instructions (`tools.ts`) from the October 2026 MCP activity review: keep links, evidence dates, and unverified points; name the one record that holds the current decision and label other copies as dated snapshots; record confirmed inputs and channel preferences; and report exact states (request submitted, price shown, quote saved, verified, waiting on the user). Research topics start from a one-sentence criteria card that is updated or marked as the earlier baseline when the premise changes.
- **Writes go through the app's stores.** Note bodies go through `server/notes/note-write.ts` / `note-store.ts`, tasks through `server/tasks/task-store.ts`, collections through `server/collections/collection-store.ts`, time blocks through `server/time-blocks/time-block-store.ts`, events and places through `server/calendar/event-store.ts` / `place-store.ts`, the archive through `server/archive/archive-store.ts`, and annotations, requests, and proposed edits through `server/annotations/`. The connector never has its own write path.

## Tools

65 tools. Reads need the `notes:read` scope and writes need `notes:write`.

Every family registers through `tools.read` / `tools.write` in `server/mcp/tool-registry.ts`. That registrar sets the scope from read vs. write, the annotations, the `[mcp]` log line, and how store errors become refusals. ZodError, `ResearchIngestError`, `TimeBlockInputError`, and plain "not found" / "invalid" errors become `invalid` or `not_found`. Each family file exports one `register*Tools(tools)` and a line for the server instructions. `handler.ts` derives the per-tool `securitySchemes` from the same read/write annotation, so there is no scope table to keep in sync.

### Conventions

Agents get the same answer shapes from every family:

- **Names** are `<area>_<verb>[_<object>]`: `notes_`, `research_`, `tasks_`, `pathways_`, `collections_`, `time_blocks_`, `events_`, `places_`, `people_`, `archive_`, `activity_`. `search` is the one cross-area tool.
- **Verbs**: `list` enumerates a small set (lists, paths, tags, topics, places). `query` finds a family's items with filters. `get` reads by id. `create`, `update`, and `set` write. `add` and `remove` change membership. `upload` stores a file and says where it lives.
- **Ids**: a tool's own records are `id` / `ids`. Records in other areas are `noteId`, `listId`, `showId`, `pageId`, `parentTaskId`. An event is addressed by its note's `noteId`.
- **Links**: `appUrl` always opens the record in Visual Notes. `url` is always a web address: a research source, an event's ticket page, an archived page.
- **Results** are JSON objects. Lists sit under a named key (`{ notes }`, `{ tasks }`, `{ rows }`), never bare. `truncated` says a limit cut the list.
- **Linked notes** read `{ id, title, appUrl }` wherever they appear (tasks, time blocks, search groups).
- **Who wrote a note** is `createdBy: "agent" | "user"`.
- **Refusals** are `code: message`, with codes `not_found`, `invalid`, and `duplicate`. A batch refusal starts with `Nothing was written. Fix these and retry:` and lists every problem.

### Notes

| Tool                | Kind  | Notes                                                                                                                                                                                                                                                                                     |
| ------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search`            | read  | Keyword search (the app's `searchDocs`) fused with meaning-based matches; each note says `match: keyword`, `semantic`, or `both`. Always returns `{ notes }`; `include: ["research", "tasks", "archive"]` (any subset) adds one group per kind matched by the words (`search-groups.ts`). |
| `notes_query`       | read  | Newest first; filter by `since`, `path`, `createdBy: "agent" \| "user"`                                                                                                                                                                                                                   |
| `notes_list_paths`  | read  | Dot-path tree with direct and total counts                                                                                                                                                                                                                                                |
| `notes_get`         | read  | Up to 10 notes as markdown with block ids, `meta`, collection values, and `embeds`; unknown ids under `missing`                                                                                                                                                                           |
| `notes_create`      | write | Any path, new or existing; `idempotencyKey` makes retries safe                                                                                                                                                                                                                            |
| `notes_update`      | write | Replace title, path, and/or markdown.                                                                                                                                                                                                                                                     |
| `notes_append`      | write | Add markdown at the end.                                                                                                                                                                                                                                                                  |
| `notes_edit_blocks` | write | `replace`, `insert_after`, or `delete` blocks by id; other blocks stay byte-identical.                                                                                                                                                                                                    |

| `notes_upload_image` | write | Store an image from `file` (a ChatGPT file), `data` (base64 or a data URL), or `url` (downloaded by the server); returns `{ url, src, markdown, mime, bytes, width, height }` to embed with a note write. Changes no note. |
| `notes_attach_file` | write | Store any file from `files` (ChatGPT files), `data` + `name`, or `url`, and with `noteId` add it to that note (any note) as an attachment card, at the end or after `afterBlockId`. Returns `attached` (`name`, `display`, `mime`, `bytes`, `src`, `url`, `markdown`, `blockId`) and `note`. |

Each note write snapshots a `DocRevision` first and logs `doc.create` or `doc.update`. When the note has task lines, the write's answer lists them under `tasks` (`id`, `description`, `status`, `dueDate` as a day, `created`), and a write that adds more than three new Inbox tasks gets a `notice` suggesting one task line plus a numbered procedure (`server/mcp/note-write-tasks.ts`).

### Images

Agent images are stored like the app's own: content-addressed files in `DOC_IMAGE_STORAGE_DIR`, served from `/api/doc-images/<sha256>.<ext>` (`server/mcp/note-images.ts`, which reuses `persistImageBuffer` from `server/lib/inline-image-migration.ts`).

- **`notes_upload_image`** is the way in. It stores the bytes and returns markdown (`![alt](/api/doc-images/…)`) for `notes_create`, `notes_append`, or `notes_edit_blocks`, so the note write stays with those tools. The same bytes always give the same `src`. It logs no activity event of its own; the note write that embeds the image does.
- **Accepted**: PNG, JPEG, GIF, WebP, AVIF, HEIC (also stored as JPEG), and BMP, up to 10 MB, sniffed from the bytes. SVG is refused, because a file served from the app's origin can run script.
- **Whole files only.** `checkImageIntegrity` (`server/lib/image-integrity.ts`) walks each format's structure: PNG chunks to `IEND`, JPEG segments to the end-of-image marker, RIFF and BMP sizes, ISO-BMFF boxes, the GIF trailer. Bytes cut off part way, such as base64 an agent stopped copying early, are refused with `invalid: … is cut off`, so a broken upload never replaces a good image. The editor's upload route shares the check. Results include `width` and `height` from the header.
- **`url` uploads** go through `fetchPublicFile` (`server/lib/public-fetch.ts`): http(s) only, at most 3 redirects, 15 s, and every address is checked when the socket connects, so loopback, private, link-local, and metadata addresses are refused even after a redirect or a DNS change.
- **Inline `data:image/…` sources** in any note write's markdown are stored the same way before parsing, so a note body never holds base64. Other image urls stay as links to that site; agents that want a lasting copy upload them first.

### Files

Attachments are content-addressed files in `DOC_FILE_STORAGE_DIR` (default `app/data/doc-files`), served from `/api/doc-files/<sha256>/<file name>`. See [note-files.md](note-files.md) for storage, serving, and the editor side.

- **ChatGPT hands files over by reference.** `notes_attach_file` lists `files` in `_meta["openai/fileParams"]` (and `notes_upload_image` lists `file`), so ChatGPT fills them with `{ download_url, file_id, mime_type?, file_name? }` for files the user uploaded or shared, instead of the model copying bytes into base64. The schema declares those four properties with the first two required; ChatGPT's tool scan rejects a schema that leaves one out (`note-files-tools.test.ts` checks it). The server downloads the url through `fetchPublicFile`.
- **Other clients** pass `data` (base64 or a data URL) with `name`, or a public `url`. A name without an extension gets one from the bytes or `mimeType`.
- **Pictures** (PNG, JPEG, GIF, WebP, AVIF, HEIC, BMP up to 10 MB) go to `/api/doc-images` and show inline unless `display: "file"`; everything else becomes a card. Up to 10 files per call, 50 MB each.
- **Attaching to a note** (`noteId`) goes through `attachToNote` in `notes-write.ts`: one transaction, a `chatgpt.attach` revision, and `doc.update`. A file whose `src` is already a block in the note is not added again; its `blockId` comes back with `alreadyAttached: true`, so a retried call is safe.
- **In markdown** an attachment is `[name](/api/doc-files/<hash>/<name>)` alone on its line. Every note write checks that a new one points at a stored file (else nothing is written) and fills in its type and size. `notes_get` lists them under `attachments` with a full `url`.

#### When ChatGPT cannot attach a file

Open the Activity page's **MCP** tab, filter to `notes_attach_file`, and match what you see:

| What the MCP tab shows                                  | Meaning                                                                                            | What to do                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No row                                                  | The call never reached the server. ChatGPT decides this on its side.                               | Attach the file to the same message that asks for it, then try again in ChatGPT web and in the desktop app. Refresh the connector in ChatGPT settings if the tool is missing. Community reports say ChatGPT web may not hand files to developer-mode connectors, and OpenAI does not document this. |
| Refused, `No file reached Visual Notes`                 | The call arrived with no file. The model had no attachment to pass, or ChatGPT left `files` empty. | Attach the file in this chat. A file from another chat, a connector, or the web is not an attachment.                                                                                                                                                                                               |
| Refused, `is a path in the chat's sandbox`              | The model sent a path to a file it made or read itself.                                            | Ask ChatGPT to give you the file, then attach it in the chat.                                                                                                                                                                                                                                       |
| Refused, `Expected object, received string at files[0]` | ChatGPT sent a file reference, not a file object. The arguments in the row show what it sent.      | This is a reported mobile behavior. Try ChatGPT web or the desktop app.                                                                                                                                                                                                                             |
| Refused, `<host> answered 403`                          | The temporary download url expired or was refused.                                                 | Ask ChatGPT to try the call again.                                                                                                                                                                                                                                                                  |

The SDK checks arguments against the schema before a tool's callback runs. `handler.ts` records those refusals (`mcp.call.refused`, code `invalid`), because the registrar never sees them.

### Note context

What surrounds a note, read from the same views the note page and Tags page use (`server/notes/note-links.ts`, `note-views.ts`, `note-revisions.ts`, `note-meta.ts`). Open tasks in notes are `tasks_query` with `inNotes: true`.

| Tool                     | Kind  | Notes                                                                                |
| ------------------------ | ----- | ------------------------------------------------------------------------------------ |
| `notes_get_backlinks`    | read  | Notes linking to a note or its blocks, with the linking text                         |
| `notes_list_tags`        | read  | Every tag with counts, or with `tag`, the blocks carrying it grouped by note         |
| `notes_list_revisions`   | read  | Saved versions, newest first, with the reason each was kept                          |
| `notes_restore_revision` | write | Any note. Snapshots the current version first, like the note page's restore.         |
| `notes_list_meta_keys`   | read  | Meta field names in use with counts, or with `key`, the values it holds              |
| `notes_set_meta`         | write | Set or remove flat `meta` fields on up to 50 notes, any owner. Content is untouched. |

### Research

Research topics are boards of cards laid out in streams (see [research-threads.md](research-threads.md)). Every card write goes through `writeBatch` in `research-shared.ts`: a batch in the topic's history, recorded with the caller (`actorId`, or the `agent` argument), that the user can undo. Batch writes return `{ batchId, batchKey, replayed, …, warnings, appUrl }`. `warnings` is lint guidance from `lintTopic` (long titles, missing gists, cards in no stream, fan-out over 8, criteria used as folders, loose sources), never a rejection.

| Tool                                          | Kind  | Notes                                                                                                                                                                                                                                                |
| --------------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `research_list_topics`                        | read  | Open/card counts, the topic answer (or older accepted summary), link; `includeArchived`                                                                                                                                                              |
| `research_get_topic`                          | read  | Markdown by stream: topic answer, kinds, criteria, each stream's answer, open questions/tasks with their chain, options with fields and open blockers, open comments, what is worth fixing, recent batches; `depth: "full"` for every card by stream |
| `research_get_card`                           | read  | One card in full: stream, gist, fields, body, answers, results, sources, blockers, what it led to, comments                                                                                                                                          |
| `research_list_batches`                       | read  | The topic's history with batch ids and undone flags                                                                                                                                                                                                  |
| `research_create_topic`                       | write | One topic = one board                                                                                                                                                                                                                                |
| `research_update_topic`                       | write | The frame as one batch: `streams` (upsert by key: title, goal, answer, order), `removeStreams`, `kinds` (replaces the list), topic `answer`. Also renames or archives                                                                                |
| `research_add_cards`                          | write | Nested cards (`type` or a declared `kind`, `title`, `gist`, `body`, `fields`, `stream`) and typed links (`blocks`, `answers`, `supports`, `relates_to`) as one transactional batch; `batchKey` makes retries safe                                    |
| `research_set_card_states`                    | write | Open, done, or dropped                                                                                                                                                                                                                               |
| `research_update_cards`                       | write | Title, gist, body, url, snippet, imageUrl, kind, fields, stream, or `parent` (move a card) of existing cards                                                                                                                                         |
| `research_remove_cards`                       | write | Hide cards; a card with children goes only with them                                                                                                                                                                                                 |
| `research_undo_batch` / `research_redo_batch` | write | By batch id or `batchKey`; refused while later batches build on it                                                                                                                                                                                   |
| `research_resolve_comments`                   | write | Resolve the user's comments with a note on what changed (`resolved: false` reopens). Comments are not batches                                                                                                                                        |

Writes log `research.*` events. Leaving comments stays with the user; the board's layout is computed, so there are no positions to set.

### Tasks

| Tool                | Kind  | Notes                                                                                                                                               |
| ------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tasks_list_labels` | read  | The user's labels in order, each with its one-line meaning and open count                                                                           |
| `tasks_query`       | read  | Filter by status (open by default), due range, `label`, `noteId`, `inNotes`, text (title or notes), top level only; `sort: "now"` for the Now order |
| `tasks_create`      | write | Title, then optional notes, importance, parent, due date, duration, labels, meta; filed in Inbox, or under its parent                               |
| `tasks_update`      | write | Up to 50 tasks: status, title, notes, importance, due date, duration, labels, meta; `closingNote` says why when it closes a task                    |
| `tasks_move`        | write | To a new parent and position, with its subtasks                                                                                                     |

Each task has an absolute `appUrl` for `/tasks/<id>`. The source note keeps its own `note.appUrl`.

A task has a short `title` and optional `notes`. A title over 100 characters is refused, and the refusal shows a title-plus-notes example. `importance` is `normal`, `high` or `urgent`. A write that would leave more than 3 open urgent or 10 open high tasks in the whole app is refused and names the open ones (the caps are provisional, and they count tasks the user raised too). `sort: "now"` uses `sortNow` in `services/tasks/rank-now.ts`, the same function as the Tasks page: urgent; overdue; due today; high; due in the next 7 days; then the rest by due date and age. Today is the day in `America/Indiana/Indianapolis`.

Labels come only from the user's list (`TaskLabel`, edited on the Tasks page). A label name is kebab-case; a write folds case and spaces (`"Quick Win"` is `quick-win`). A name not on the list is refused, and the refusal lists every label with its meaning and asks the agent to call `feedback_submit` for a new one, so the request shows up in the user's feedback notes. Each task in a result carries `labels` and `source`: `note` when it was written in a note, else `agent` or `you` from `createdVia` (`unknown` for old tasks no `task.created` event marks as an agent's).

Lists are internal now: a task's `listId` is Inbox unless it came from an old list or a pathway export, and no tool takes or returns a list.

Agents can change any task, including the text of a task block in a note the user wrote. `tasks_create` with `noteId` also adds the task to the end of that note as a task block, through the note write path (one revision). Agents set `cancelled` instead of deleting. Writes log `task.*` events. The Tasks page's own edits are not logged.

### Pathways

Decision maps: a root question, options, steps, and outcomes, with the person's goals, reactions, notes, weights, research, and Next steps. Tools share the page's store (`server/pathways/pathway-store.ts`) and edit format (`lib/pathways/graph-ops.ts`), and every write saves a revision first.

| Tool                       | Kind  | Notes                                                                                                                                                             |
| -------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pathways_list`            | read  | Maps by last change, with card and open Next steps counts                                                                                                         |
| `pathways_get`             | read  | Goals and Q&A, cards (reactions, notes, weights, research), edges, where paths meet, research queue, Next steps                                                   |
| `pathways_create`          | write | From a question, a task (`fromTaskId`), or a note (`fromNoteId`); `import` copies a whole map                                                                     |
| `pathways_edit`            | write | One batch: new cards by ref, edges, merges, drops, chosen, done, dated notes, updates, removes; goals text and goal questions. Unknown ids come back in `skipped` |
| `pathways_set_plan`        | write | Replaces open Next steps (finished ones stay); `updates` marks tasks done or skipped with what happened                                                           |
| `pathways_report_research` | write | Findings and sources for a card's research question                                                                                                               |
| `pathways_undo`            | write | Restores the map to before its last write, whoever made it                                                                                                        |

Exporting Next steps to real tasks stays with the person on the page. Writes log `pathway.*` events.

### Collections

Rows are notes, so a new row is a note the agent owns. Agents name properties and options and send plain text (`"In progress"`, `"2026-11-01"`, `["a", "b"]`); `collections-agent.ts` maps those to ids, the same way paste does on the collection page. Missing option names are created. `events_create` writes its `values` through the same path.

A dated row must be an event. When any row in a collection has an event, `collections_get` returns `eventRows` and a note that points to `events_create`. `collections_query` returns each row's `event` (next show, place, decision, shows, link) and can filter and sort by those names; `event: null` marks a plain note among events. `collections_add_row` and `collections_add_rows` return a `notice` when they add a plain note to such a collection. The event columns come from `server/calendar/event-columns.ts`, which the collection page also uses.

| Tool                                                       | Kind  | Notes                                                                                                                                                                                  |
| ---------------------------------------------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `collections_list` / `collections_get`                     | read  | Collections with counts; schema with kinds, options, and views                                                                                                                         |
| `collections_query`                                        | read  | Start from a saved `view`, then add `where` (`{ property, op, value }`, all must match), `sort`, and `search`. Values come back as text.                                               |
| `collections_create` / `collections_update`                | write | New collection (Status, Tags, plus any properties); rename, describe, or set `showRowsInRecent`                                                                                        |
| `collections_add_property` / `collections_update_property` | write | Add a property; rename one or add options                                                                                                                                              |
| `collections_add_row`                                      | write | A new note in the collection with values; the body is optional                                                                                                                         |
| `collections_add_rows`                                     | write | Up to 50 new rows in one call. All values are checked first; a row whose body is refused is listed under `failed` with its `index`. Rows whose first paragraph repeats get a `notice`. |
| `collections_set_values`                                   | write | Up to 200 rows, each with its own values; validated before anything is written                                                                                                         |
| `collections_add_notes` / `collections_remove_notes`       | write | Membership. Moving carries values by name; removing keeps them stored.                                                                                                                 |
| `collections_create_view`                                  | write | Table, board, gallery, or calendar with filters and sorts. With `hostNoteId`, it returns the `{{collection-view:id}}` line to put in that note.                                        |

Changing a view, property kinds, and manual order stays with the user. Writes log `collection.*` events. `notes_get` reports a row's `collectionId` next to its values.

### Time blocks

| Tool                        | Kind  | Notes                                                                                                                                                          |
| --------------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `time_blocks_query`         | read  | Blocks and day values for `from`..`to` (days, both included; the next 7 days by default), plus the calendar's `timeZone`; `noteId` for blocks linked to a note |
| `time_blocks_create`        | write | Title, ISO start/end with offset, fixed or flexible, color, comments, linked note                                                                              |
| `time_blocks_update`        | write | Up to 50 blocks; validated before anything is written                                                                                                          |
| `time_blocks_set_day_value` | write | One value per day, key, and contributor; sets or replaces                                                                                                      |

Bare `YYYY-MM-DD` days use the server's time zone, the same local midnight the calendar stores for day values. Writes log `time_block.*` and `time_block_day.*` events (Calendar in the activity filter).

### Events and places

An event is a note with dated shows, a place, and decisions. Tools address the event by its `noteId` and each show by `showId`. Event dates are local to `DEFAULT_TIME_ZONE` (`lib/events/types.ts`) unless a show passes `timeZone`, and `events_query` reports that zone.

| Tool                     | Kind  | Notes                                                                                                                                              |
| ------------------------ | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `events_query`           | read  | Upcoming shows, one row each, oldest first; filter by day range, collection, effective decisions, place, title text                                |
| `events_get`             | read  | One event with every show in local terms and its collection values                                                                                 |
| `events_find_duplicates` | read  | Likely matches by canonical URL, title, and show dates. Call before `events_create`.                                                               |
| `events_create`          | write | Note, details, place, shows and/or a repeat rule, optionally as a collection row with `values`. Refuses likely duplicates unless `allowDuplicate`. |
| `events_update`          | write | Web url, summary, place, decision, decisionNote; makes a note an event if it isn't one                                                             |
| `events_add_shows`       | write | A list and/or a repeat rule; repeat dates already present are skipped                                                                              |
| `events_update_show`     | write | One show's date/time, place, ticket status, status, decision. A show that was called off gets `status: "cancelled"`.                               |
| `events_list_feeds`      | read  | Calendar feeds and their selection rule; subscribe tokens never leave the server                                                                   |
| `places_list`            | read  | Places with address and coordinates                                                                                                                |
| `places_upsert`          | write | Find by normalized name + city or create; `update` patches a match, `geocode` asks OpenStreetMap                                                   |

Writes log `event.*` events (Events in the activity filter) and publish the `events` live area. Deleting events, shows, and places stays with the user.

### People

People is a private relationship memory, separate from notes: profiles, remembered facts, shared encounters, and organizations. A fact never changes last contact; an encounter is one record shared by its participants, and only participants with `countsAsContact` update last contact. Days are `YYYY-MM-DD` in `America/Indiana/Indianapolis`; encounters cannot be in the future. Writes take an optional `requestKey`, stored with the record, so a retry returns the first result. Agent facts and encounters default their source to `Agent: <client name>`.

| Tool                          | Kind  | Notes                                                                                                                                                                                                            |
| ----------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `people_search`               | read  | Names, aliases, contacts (phones by digits), facts, encounters, roles; `matchedIn` says why; filter by context, organization, contact window, archived; cursor paging                                            |
| `people_get`                  | read  | The profile with nested ids, every fact, and a page of encounters (`historyCursor`)                                                                                                                              |
| `people_query_facts`          | read  | Facts across people by person, text, category, learned day range, current/retired                                                                                                                                |
| `people_query_interactions`   | read  | Encounters across people by person, text, kind, day range, archived; cursor paging                                                                                                                               |
| `people_query_organizations`  | read  | Organizations with member counts, website, summary, and `icon` (found, none, unchecked); `missing: ["url"]` lists the ones without a website                                                                     |
| `people_get_organization`     | read  | Member roles with kind, status, partial dates, period text, and source, plus the linked note; `personId` adds dated overlaps with that person                                                                    |
| `people_import_career`        | write | Preview, then apply, a career-history collection into native roles; repeat-safe by row; reports conflicts                                                                                                        |
| `people_list_followups`       | read  | The reconnect queue with sources and stable keys, plus a plain-text `digest`                                                                                                                                     |
| `people_add_followup`         | write | An explicit reason to reconnect with one person                                                                                                                                                                  |
| `people_update_followup`      | write | Snooze, dismiss, resolve, or reopen one item by key; never counts as contact                                                                                                                                     |
| `people_query_relationships`  | read  | Explicit relationships from one person's side, and introduction paths (explicit edges only; shared organizations as leads)                                                                                       |
| `people_update_relationship`  | write | Add a typed relationship, or correct / archive one by id                                                                                                                                                         |
| `people_find_duplicates`      | read  | Possible duplicates of one person with evidence; merging stays in the app                                                                                                                                        |
| `people_create`               | write | Profile with optional contacts, roles, and linked notes. Same-name people come back as `candidates` unless `allowDuplicate`.                                                                                     |
| `people_update`               | write | Field patch plus exact nested `{add, update, remove}` for contacts and roles (status, partial dates, source, `sourceKey`) and `{link, unlink}` for notes, plus `identities`, in one transaction; archive/restore |
| `people_add_fact`             | write | One short sourced detail                                                                                                                                                                                         |
| `people_update_fact`          | write | Correct one fact, or `retired: true` to move it to history                                                                                                                                                       |
| `people_log_interaction`      | write | One encounter with every participant; `countsAsContact: false` for someone only discussed                                                                                                                        |
| `people_update_interaction`   | write | Correct day, kind, summary, source, or the whole participant list; archive/restore                                                                                                                               |
| `people_create_organization`  | write | Same-name organizations come back as `candidates` unless `allowDuplicate`                                                                                                                                        |
| `people_update_organization`  | write | Fields, linked note, archive/restore                                                                                                                                                                             |
| `people_update_organizations` | write | Websites, summaries, kinds, or `iconUrl` for up to 50 organizations; each item applies on its own and reports `icon` found or none                                                                               |

`search` takes `include: ["people"]` for a People group that leads to `people_get`. Agents never delete People records. People use the same `notes:read` / `notes:write` scopes as every other area, so any connected client with those scopes can read and write People. Public note shares never include People data.

### Web archive

Snapshot HTML stays on disk; agents get the stored text snippets.

| Tool               | Kind  | Notes                                                                                 |
| ------------------ | ----- | ------------------------------------------------------------------------------------- |
| `archive_query`    | read  | Pages by words in the title, url, or notes, plus group, hostname, capture date        |
| `archive_get`      | read  | One page with all its notes, by `id` or by `url` (`archived: false` when never saved) |
| `archive_add_note` | write | A text note (and optional image url) on a saved page; logs `archive.note_added`       |

Capturing, retitling, regrouping, editing or deleting pages and notes, and the archive canvas stay with the user.

### Activity

| Tool             | Kind | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `activity_query` | read | The Activity page's timeline since a time (24 hours by default), optionally for one domain (`doc`, `task`, `research`, `collection`, `time_block`, `event`, `archive`, …) or one `noteId`. Each event is the page's one-line summary with its `id`, `via` when an agent did it, and `callId` shared by a tool call and the changes it made; with `domain: "mcp"` each call also has `tool`, `outcome`, `durationMs`, `code`, and the records it `changed`. `until` bounds the window, and `pollSince` (just past the newest event) is the `since` for the next poll, so overlapping polls never repeat an event. A call with `since` (and no `cursor` or `until`) reads forward: when `truncated`, it holds the oldest events after `since`, and its `pollSince` (`<createdAt>~<id>` of the last event returned) picks up the rest, so a busy stretch, even many events with one timestamp, is never skipped. Without `since`, a truncated answer holds the newest events and `nextCursor` pages back. |

### Inbox

The user leaves requests for agents on notes, passages, and tasks, and agents answer them. Behavior, the request lifecycle, and the UI are in [agent-inbox.md](agent-inbox.md). The server instructions add one inbox line (`ANNOTATION_INSTRUCTIONS` in `annotations-tools.ts`). `AGENT_INBOX=false` leaves these five tools out.

| Tool                  | Kind  | Notes                                                                                                                                                                                                                                                                                                                          |
| --------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `inbox_get`           | read  | Open and claimed requests, oldest first: `ask`, `on` (`note`, `passage`, `task`), the note or task and `appUrl`, the passage and `blockId`, the `thread`, the note's `otherAnnotations` of every type, `claimedBy`, and `claimable`. Also open research comments. `since` returns only what changed; pass the last `pollSince` |
| `inbox_claim`         | write | Takes an open request. One claim wins (a conditional update); a claim lapses after 24 hours with no reply. Refused for a request that is ready or closed                                                                                                                                                                       |
| `inbox_reply`         | write | Adds a reply to the thread; `ready: true` hands it back for review. Refused once the user closes it                                                                                                                                                                                                                            |
| `notes_annotate`      | write | A **From AI** annotation on any note: a passage (`blockId` + exact `quote`) or the whole note. `requestId` ties it to a request                                                                                                                                                                                                |
| `notes_propose_edits` | write | Block edits on any note (same ops as `notes_edit_blocks`) for the user to review, held until the user accepts or rejects each one in the editor. `requestId` ties them to a request                                                                                                                                            |

Writes log `annotation.*` events (shown under Notes in the activity filter) and publish the `inbox` live area.

## Markdown dialect

`notes_get` and every note write use one markdown dialect, parsed by `fromNoteMarkdown` in `lib/note-content/note-markdown.ts` (the inverse of `toMarkdown`). Imports and legacy rows still go through plain `fromMarkdown`.

| Markdown                                               | Becomes                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ` ^a1B2c3D4e5` at the end of a block (read only)       | The block id for `notes_edit_blocks`. Code blocks and tables have it on the next line. Agents never send these.                                                                                                                                                                 |
| `{{task:taskId}} text` on its own line                 | A task block backed by that `TaskItem`. The text is the task title; status lives on the task. A new line for a missing task is refused. `notes_get` lists each one under `tasks`. `{{task}} text` (no id) makes a new Inbox task; the server writes the feedback task this way. |
| `- [ ] text` / `- [x] text` (top level)                | A plain checkbox, not a task. A checkbox written over a task block (same block id, else same text) keeps that task, and its checkbox sets the task's status. The write result says how to make a task (`tasks_create` with `noteId`).                                           |
| `[[Label\|noteId]]`, `[[Label\|noteId#blockId]]`       | A note link (and a `DocLink` backlink). New links to missing notes are refused.                                                                                                                                                                                                 |
| `#tag` (starting with a letter)                        | A tag on that block. `#42` stays text.                                                                                                                                                                                                                                          |
| `{{collection-view:viewId}}` on its own line           | An embedded collection view. `notes_get` names each one under `embeds`.                                                                                                                                                                                                         |
| `[name](/api/doc-files/<hash>/<name>)` on its own line | A file attachment card. The file must already be stored (`notes_attach_file`). `notes_get` lists each one under `attachments`.                                                                                                                                                  |
| `\#`, `\[`, `\]`, `\<`                                 | The literal character. `toMarkdown` escapes these itself (`\<` before text that looks like an HTML tag).                                                                                                                                                                        |

## Live updates

Every agent write reaches open tabs over the `/ws/notes` socket ([live-note-updates.md](live-note-updates.md)). Note writes publish `notes:changed` through the Prisma extension on `Doc`. Other writes call `publishAppChange(area, ids)` for `research`, `tasks`, `collections`, `time-blocks`, `archive`, or `events`, and the open page revalidates that area. Pages that save locally skip their own echo (Tasks for 2 seconds; the calendar while a write or drag is in flight).

## Meaning-based search

When `OPENAI_API_KEY` is set and at least one embedding run exists (`/embeddings`), `search` also embeds the query with the newest run's model. It then ranks notes by cosine similarity against that run's doc vectors and merges the two lists with reciprocal rank fusion. Hits below a 0.25 similarity are dropped.

- Doc vectors are loaded into memory once. When the run's embedding count or newest row changes, only rows the cache has not seen are read; a refresh deletes and recreates the rows it re-embeds. Each embedding refresh, including the boot sweep, then warms the index off the search path.
- Read stored vectors only through `readDocVectors` or `loadUmapVectors` (`server/lib/embedding/doc-vectors.ts`), which get each vector from Postgres as bytes. A Prisma `findMany` that selects `vector` took 10–12 s and up to 2.6 GB of process memory for 7,000 notes (the 20 s searches in the October 2026 MCP review).
- `search` waits at most 3 s (`SEMANTIC_BUDGET_MS`) for meaning-based matches. Past that it answers with keyword matches and `semantic: "loading"`, and the load continues. Every result says `semantic` (`used`, `off`, `loading`, or `failed`) and `truncated`.
- After any connector write, the app waits 10 seconds and then embeds up to 25 missing and 25 changed notes into the newest run, using the same pipeline as a manual run. A note the agent just saved therefore becomes findable by meaning shortly after the save.
- Without a key or a run, or if the provider call fails, `search` falls back to keyword-only results.

## Configuration

| Variable                | Purpose                                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------------------ |
| `MCP_CONNECTOR_ENABLED` | `true` serves `/mcp` (and the OAuth routes). Anything else returns 404. This is the kill switch.       |
| `MCP_TOKEN_SECRET`      | HMAC secret for access tokens. Rotating it invalidates every issued access token.                      |
| `MCP_DEV_TOKEN`         | Static bearer for local runs (smoke script, Inspector, e2e specs). Ignored when `NODE_ENV=production`. |
| `AGENT_INBOX`           | `false` leaves out the inbox tools and returns no annotations or proposals. Stored rows stay.          |
| `PUBLIC_BASE_URL`       | Origin used for links in tool results.                                                                 |

## OAuth

ChatGPT connects with OAuth 2.1, served by the app itself for its single user:

| Endpoint                                      | Purpose                                                                                                                                              |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/.well-known/oauth-protected-resource[/mcp]` | RFC 9728 metadata. Served from middleware, because the file router skips dot-folders.                                                                |
| `/.well-known/oauth-authorization-server`     | RFC 8414 metadata: S256 PKCE, dynamic registration, `iss` on responses                                                                               |
| `/oauth/register`                             | RFC 7591 dynamic client registration. Public clients only. Redirects must be HTTPS, or loopback HTTP for native apps such as Claude Code (RFC 8252). |
| `/oauth/authorize`                            | Requires the normal login (via `/login?next=…`), then shows a consent page                                                                           |
| `/oauth/token`                                | `authorization_code` with PKCE, and rotating `refresh_token`                                                                                         |

- Access tokens are HS256 JWTs. They live for one hour, have `aud` set to `<origin>/mcp`, and carry the grant id. `/mcp` checks the signature, `iss`, `aud`, `exp`, and that the grant is not revoked, on every call.
- Codes and refresh tokens are stored only as SHA-256 hashes. Codes are single use. A refresh token that has already been rotated is refused.
- `tools/list` adds a per-tool `securitySchemes` entry, which ChatGPT reads and the MCP SDK doesn't emit. A call without the needed scope returns the `mcp/www_authenticate` challenge that makes ChatGPT offer to reconnect.
- Revoke one connection at `/admin/connections`. To revoke everything, rotate `MCP_TOKEN_SECRET`.

## Testing

- **Unit and DB tests** live next to the tools in `server/mcp/`. `*.db.test.ts` files connect a real `McpServer` to the official client over `InMemoryTransport` and run against `TEST_DATABASE_URL` (they skip without it):

  ```sh
  cd app
  TEST_DATABASE_URL=postgresql://…/visual_notes_ci pnpm test src/server/mcp
  ```

- **Smoke script.** `scripts/mcp-smoke.ts` uses the official MCP client over HTTP. It checks the tool list and that every tool follows the naming convention, then one read and one write per family. Everything it creates is named `mcp-smoke <run id>` (notes under the `mcp-smoke.run-<id>` path). It cancels its task and removes its rows from the collection, but deleting is human-only, so the rest stays as clearly named fixtures. Run it only against a local or disposable database:

  ```sh
  MCP_URL=http://127.0.0.1:<port>/mcp MCP_BEARER=<MCP_DEV_TOKEN> \
    node --experimental-strip-types scripts/mcp-smoke.ts [--human-note <id of a user-written note>]
  ```

- **Browser specs** drive `/mcp` while a page is open and check that it refreshes: `research-editing`, `task-agent-sync`, `time-blocks-agent-sync`, `archive-agent-sync`, and `live-note-updates` in `tests/e2e/`. They need `MCP_DEV_TOKEN`, so they skip in CI's production build. Run them against the [audit harness](audit-harness.md) with `PLAYWRIGHT_BASE_URL`, `MCP_DEV_TOKEN`, `RESEARCH_AGENT_TOKEN`, and `PLAYWRIGHT_MAGIC_PASSWORD_FILE` set. `archive-agent-sync` also needs `ARCHIVE_INGEST_TOKEN` for its page fixture.
- **Interactively:** `pnpm dlx @modelcontextprotocol/inspector`, connected to the same URL with the bearer header.

## Deploying and connecting ChatGPT or Claude

1. Set these on the production app, then deploy. The migrations run at container start.
   - `MCP_CONNECTOR_ENABLED=true`
   - `MCP_TOKEN_SECRET=$(openssl rand -hex 32)`
   - `PUBLIC_BASE_URL=https://<your notes origin>`. Tokens are issued for `<origin>/mcp`, so this must be the public HTTPS URL.
2. Check from outside:
   - `curl https://<origin>/.well-known/oauth-protected-resource/mcp` returns `resource: https://<origin>/mcp`.
   - `curl -i -X POST https://<origin>/mcp` returns `401` with a `WWW-Authenticate` header that has `resource_metadata`.
3. In Claude Code, add the server once for every project with `claude mcp add --scope user --transport http visual-notes https://<origin>/mcp`, then choose Authenticate under `/mcp`. Claude Code registers a loopback callback such as `http://localhost:52986/callback`; later sign-ins may use another port, which `/oauth/authorize` accepts for loopback redirects only.
4. In ChatGPT, turn on developer mode (Settings → Apps & Connectors → Advanced). Create a connector with the URL `https://<origin>/mcp` and OAuth authentication. ChatGPT registers itself, then opens the Visual Notes login and consent page. Approve it.
5. Smoke test in a chat:
   - "Save a short plan about X to my notes." Expect a title, a path (possibly new), and a link that opens in the app.
   - In a new chat: "Find what we saved about X and add a next step." Expect `search` → `notes_get` → `notes_edit_blocks`/`notes_append`, and a version row for the edit.
   - "Rename my note <title of a note you wrote>." Expect a refusal and an offer to create a linked note.
   - "What's open on my task list this week?" Expect `tasks_query`.
6. Watch the `[mcp]` and `[oauth]` log lines during the run.

Rollback: set `MCP_CONNECTOR_ENABLED=false`. `/mcp`, `/oauth/*`, and the metadata routes then return 404, and ChatGPT reports the connector unavailable. Everything already saved stays as normal app data.
