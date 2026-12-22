# Isolated UI audit harness

Use one app worktree, one assigned port, and a synthetic PostgreSQL database for each audit owner. The launcher starts the development app with a small environment copied from an explicit env file. It replaces the database name, requires a loopback database host, and sets `OPENAI_API_KEY` to an empty value.

## Prepare a worktree

Use Node 24 or newer. From that worktree's `app/` directory, install dependencies with the pinned pnpm version and verify Panda generated its import files:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm exec panda codegen
test -s styled-system/css/index.mjs
```

For a managed worktree outside the shared checkout, grant the requested scoped write access for dependency installation and code generation. Keep each worktree's `node_modules` independent. Use absolute worktree paths and explicit command working directories. Check `git status --short --branch` from the assigned worktree before and after edits.

## Get a database and start the app

Provision your own synthetic database with one command. Pick a short owner slug for your work (lowercase, digits, underscores):

```sh
corepack pnpm audit:db -- --owner <owner>
```

It reads the main checkout's `app/.env` itself (pass `--env-file <path>` to use another), creates `visual_notes_audit_<owner>` on the loopback PostgreSQL server, applies every migration, writes a fresh 0600 sign-in credential to `$TMPDIR/vn-audit-<owner>.password`, picks a free port from 3200–3399, and prints the exact `export` and `audit:harness` lines to run next. Rerunning it is safe: it reuses the database, credential, and (when free) the same port. Never open or grep the env file yourself; the scripts read it. If nothing answers on the env file's Postgres port, `audit:db` starts Homebrew's `postgresql@18` service, and it stops if another server (such as a Docker container) answers there. Don't start Docker or another Postgres server for dev; see [local-postgres.md](local-postgres.md).

Paste the printed commands. They look like:

```sh
export AUDIT_MAGIC_PASSWORD_FILE="$TMPDIR/vn-audit-<owner>.password"
export PLAYWRIGHT_MAGIC_PASSWORD_FILE="$TMPDIR/vn-audit-<owner>.password"
corepack pnpm audit:harness -- --env-file <main checkout>/app/.env --port <port> --database visual_notes_audit_<owner> --worktree <this worktree> --branch <this branch>
```

### Production-scale data

Production holds about 6,300 notes, and some bugs only appear at that size: the block migration's false loss reports (#143), swap exhaustion from loading every note body (#144), and 11–20 second keyword searches (#145) all passed on a 62-note database. Before you merge a change to note storage, search, previews, embeddings, or migrations, test it against a scale database too:

```sh
corepack pnpm audit:db -- --owner <owner>_scale --seed-scale 6000
```

The seed is deterministic. It mixes the imported-markdown shapes in `src/server/notes/imported-markdown-corpus.ts` (setext headings, empty links, tables, entities, raw HTML, code, tasks) with filler text. Half the notes are legacy rows (markdown and html only, `content` NULL), like unmigrated production notes; the other half go through the note store. Seeding appends, so seed a fresh owner when you need an exact count. When a new import shape breaks something, add it to the corpus: `imported-markdown-corpus.test.ts` runs every sample through the block migration.

When you are finished, drop the database and credential:

```sh
corepack pnpm audit:db -- --owner <owner> --drop
```

`--drop` only accepts `visual_notes_audit_` names on a loopback host. The launcher itself never creates, resets, or deletes data.

The launcher ignores any `MAGIC_PASSWORD` from the env file and requires this explicit value. Browser tests refuse a credential file that is readable by group or others, and they skip the local `.env` fallback whenever `PLAYWRIGHT_BASE_URL` is set. Delete the credential file when the owner stops the run.
The `--worktree` and `--branch` values must match the app's current Git checkout. The launcher rejects another worktree, `main`, and detached worktrees.

The app is available at `http://127.0.0.1:<port>`. Stop it with Ctrl+C. The launcher starts the app only when the port is free and forwards shutdown to its own child process group. It does not kill processes by name or reuse another server.

The persistent audit coordinator owns each long-lived server session and records its worktree, port, and terminal session. Bounded audit workers use that URL and close browser handles they create. They do not stop the coordinator's server.

## Record the run

Pass `--owner`, `--run-manifest`, and optionally `--fixtures` and `--evidence` (absolute paths) to the launcher. It writes one JSON run manifest with the source root, branch, commit, a hash of uncommitted changes, the port, the database name, launcher and server PIDs, and the fixture and evidence paths. It never records the database URL or credentials. The launcher records server shutdown itself; record page and browser closure as separate facts:

```sh
corepack pnpm audit:harness -- <launcher options> --owner harness --run-manifest /abs/evidence/run.json --fixtures /abs/evidence/fixtures.json --evidence /abs/evidence
corepack pnpm audit:run mark --manifest /abs/evidence/run.json --closed page
corepack pnpm audit:run mark --manifest /abs/evidence/run.json --closed browser
corepack pnpm audit:run verify --manifest /abs/evidence/run.json --artifact shot.png
```

`verify` prints the run identity and shutdown state, then fails if the source changed since launch, the fixture manifest is missing or belongs to another owner or database, the evidence directory is missing, or a named artifact (relative to the evidence directory) is absent. Files under the manifest, fixture, and evidence paths do not count as source changes. A source mismatch invalidates the proof; do not rebase or restart to make it pass. Whether the evidence is sufficient remains the reviewer's call.

## Record fixtures and evidence

Keep fixture ownership explicit. Each owner records only IDs returned by that owner's creation responses. Do not copy IDs from another audit, infer ownership from titles or recent activity, or use fixtures from the original database.

Record each fixture right after its create response, then clean up only through the same manifest:

```sh
corepack pnpm audit:fixtures record --manifest /abs/evidence/fixtures.json --owner harness --database visual_notes_audit_harness --kind Doc --id <id from create response> --route http://127.0.0.1:3115/docs/<id> --title "<synthetic title>"
corepack pnpm audit:fixtures cleanup --manifest /abs/evidence/fixtures.json --owner harness --database visual_notes_audit_harness --id <id> --dry-run
corepack pnpm audit:fixtures cleanup --manifest /abs/evidence/fixtures.json --owner harness --database visual_notes_audit_harness --id <id> --env-file /path/to/secure/local.env
```

Supported kinds are `Doc`, `ArchivedPage`, `TaskList`, `TimeBlock`, and `EmbeddingRun` (its `UmapRun` and `UmapPoint` rows cascade with it). Cleanup refuses an ID absent from the owner's manifest, a different owner or database, or a kind mismatch, and it checks all of these before connecting. It deletes one row by its exact ID from the loopback synthetic database and then removes the entry from the manifest. Cleanup still needs the coordinator's authorization; the command only limits what an authorized cleanup can touch.

The manifest looks like this:

```json
{
  "owner": "harness",
  "database": "visual_notes_audit_harness",
  "fixtures": [
    {
      "entityKind": "ArchivedPage",
      "id": "<id from this owner's create response>",
      "route": "http://127.0.0.1:3115/archive",
      "title": "<synthetic title>",
      "createdBy": "<creation action or response>"
    }
  ]
}
```

Use each entity's actual app route in `route`. For example, open an `ArchivedPage` from the Archive Explorer at `/archive`; do not treat its ID as a `/docs/<id>` route. Before reporting a metric or defect, capture the source URL, the visible locator used, and the completed user action. Record the observed result and a screenshot or browser trace when it helps reproduce the finding. Keep those observations separate from guesses about the cause.

Playwright global setup signs in once, outside the traced test run, and saves the session to `playwright/.auth/user.json`. Tests start from that session. `ensureAuthed(page)` never types the real credential inside a test, because traces record filled values; pass `{ password }` only for a mocked fixture page. Keep request headers and bodies out of reports unless a finding needs them.

When browser code creates a Playwright `Browser` handle, close that handle in a `finally` block with `await browser.close()`. The MCP `browser_close` tool may close only the active page, so it is not a substitute for closing a browser handle created by test code.

Never use the original app database for audit writes. Do not add an OpenAI key to this harness. The launcher sets OPENAI_API_KEY to an empty value.

## Real-component regression specs

`tests/e2e/` holds Playwright regressions that drive the actual routes instead of copied handlers: `late-note-share-responses`, `inline-title-failed-save`, `canvas-note-panel`, and `archive-title-cancel`. They hold one real server-action request (`helpers/server-actions.ts`) until the next note or visit is on screen, then let it finish or fail. They create their own fixtures through app endpoints and record each ID in the run's fixture manifest (`helpers/fixtures.ts`).

Run them against a launcher-started app. Add `--production` when the failure under test only shows in a built app (the Archive cancel case did):

```sh
corepack pnpm audit:harness -- <launcher options> --production --owner <owner> --run-manifest /abs/run.json --fixtures /abs/fixtures.json --evidence /abs/evidence
AUDIT_RUN_MANIFEST=/abs/run.json AUDIT_ENV_FILE=/path/to/secure/local.env \
  PLAYWRIGHT_BASE_URL=http://127.0.0.1:<port> PLAYWRIGHT_MAGIC_PASSWORD_FILE=<credential file> \
  corepack pnpm exec playwright test archive-title-cancel inline-title-failed-save late-note-share-responses canvas-note-panel
```

Then clean up every recorded ID with `audit:fixtures cleanup`. Do not delete a fixture manifest before its cleanup has run; the IDs in it are the only cleanup authority.

`AUDIT_ENV_FILE` is needed only by `canvas-note-panel`: Canvas lists notes only inside a UMAP region, and no endpoint can build one without OpenAI and the Python UMAP step, so the spec seeds a one-region projection directly into the run manifest's synthetic database and records its `EmbeddingRun`. Without an audit run the canvas file skips. The canvas reads the newest UMAP run, so its cases run one at a time. Do not run two canvas suites against one database at once.

CI's `Browser regressions` job has two legs with a throwaway Postgres each. One runs every spec against a production build. The other smokes each route on the dev server and runs the specs that import `helpers/mcp`, because a production build refuses `MCP_DEV_TOKEN`. CI writes its own run manifest, so the specs that seed rows directly run there too. A spec that is broken on main goes in `tests/e2e/known-broken.ts` with a reason, and the PR that fixes it removes the entry. The specs do not cover native clipboard (share Copy) or OS drag-and-drop.

## Screenshots and layout report

`pnpm audit:shoot` screenshots routes at several widths and prints one line per shot: load time, console and page errors, horizontal overflow, elements past the viewport edge, clipped text, overlapping controls, and small tap targets below 600 px. Details go to `<out>/report.json`. Use it instead of a one-off Playwright script, and treat its report as the layout check when you can't view images.

```sh
corepack pnpm audit:shoot -- --base http://127.0.0.1:<port> --routes "/,/tasks" --widths 1440,800,390 --out tmp/shots/after
```

Keep `--out` under `tmp/`. The session cache it writes there is a credential.

## Hand off work

One writer per worktree. Never send a second agent into a worktree another session owns, even if it looks idle: quiet git history doesn't mean the session has stopped. To take over, cut a new worktree from the owner's pushed branch.

Give each accepted change one current handoff instead of a stream of status messages. Update it when the source, proof, or limits change.

```md
- Source: <absolute worktree path> @ <branch> <short head SHA>
- PR: <number> (base <base branch>)
- Proof: <evidence paths, relative to the worktree>
- Checks: lint / type-check / test results, or "not run"
- Limits: what the proof does not cover
```

Before rebasing or restacking PRs, save each PR's current body, head, and base so screenshots and history can be compared afterwards:

```sh
gh pr view <number> --json number,title,body,headRefName,headRefOid,baseRefName > tmp/pr-<number>-before.json
```

## Check the PGM ledger

Run the read-only consistency report against a local PGM export before closing out a run:

```sh
corepack pnpm pgm:report --root /abs/path/to/pgm-export --project visual-notes-repository-improvement --repo-root /abs/path/to/worktree
```

It lists implemented nodes without a solution, open nodes that already record a solution (review their disposition), duplicate titles, invalid parents, thin open records, and referenced `tmp/`, `docs/`, or `app/` evidence paths that do not exist under `--repo-root`. Add `--json` for machine-readable output. It never edits or deletes nodes and does not start the PGM viewer.
