# AGENTS.md - Visual Notes + Base Component System

Repo-level agent instructions. SolidJS-specific guidance lives in the
focused skills listed under [Skills](#skills).

## Route map

| Need | Where |
| --- | --- |
| Setup (Node 24+, pinned pnpm 9.15.9 via Corepack) | [README Getting Started](README.md#getting-started) |
| Checks | `cd app && pnpm lint && pnpm type-check && pnpm test` (oxlint ~2s, TypeScript 7 ~5s cold / <1s warm); CI runs the same in [checks.yml](.github/workflows/checks.yml); the [pre-commit hook](.githooks/pre-commit) (installed by `pnpm install`) runs lint on staged files plus type-check |
| Generated output | `cd app && pnpm panda` (Panda); `pnpm install` runs `prisma generate` |
| Local Postgres without Docker (Homebrew `postgresql@18`, one shared server, one database per worktree; start, reset, migrate, copy old data) | [app/docs/local-postgres.md](app/docs/local-postgres.md) |
| Test database (`pnpm audit:db -- --owner <slug>`), isolated browser audits, screenshots (`pnpm audit:shoot`), fixtures, cleanup, handoffs | [app/docs/audit-harness.md](app/docs/audit-harness.md) |
| One-off Playwright checks (sign-in, hydration wait, widths, layout report, exit codes) | [app/docs/browser-checks.md](app/docs/browser-checks.md) |
| UI design judgement calls (checked in review) | [CODING_STANDARDS.md](CODING_STANDARDS.md) |
| Merging a PR or stack (base check, review, merge, prove it landed) | [merge-prs skill](.agents/skills/merge-prs/SKILL.md) |
| Live note updates (`/ws/notes`, open-note refresh, kill switch) | [app/docs/live-note-updates.md](app/docs/live-note-updates.md) |
| Note audio recordings (recorder, chunked upload, iOS caveats) | [app/docs/note-audio.md](app/docs/note-audio.md) |
| Note images (paste/drop/upload pipeline, `/api/doc-images`, import from other sites) | [app/docs/note-images.md](app/docs/note-images.md) |
| Note files (attachment cards, `/api/doc-files`, drop/paste/`/file`, safe serving) | [app/docs/note-files.md](app/docs/note-files.md) |
| MCP connector (`/mcp` tools, ownership rules, smoke script) and what each app action maps to | [app/docs/mcp-connector.md](app/docs/mcp-connector.md), [app/docs/mcp-parity.md](app/docs/mcp-parity.md) |
| Tasks (task shape, Now order, importance caps, labels, tasks in notes, closures, mail links) | [app/docs/tasks.md](app/docs/tasks.md) |
| People (relationship memory: rules, stores, seed, tests) | [app/docs/people.md](app/docs/people.md) |
| Agent inbox (Note to AI, typed highlights, suggested edits, `/inbox`, `inbox_*` tools, fake-agent script) | [app/docs/agent-inbox.md](app/docs/agent-inbox.md) |
| Pathways agent (prompts, model choice, `pnpm eval:pathways` evals) | [app/docs/pathways-agent.md](app/docs/pathways-agent.md) |
| Note cleanup (decision-model triage, `NoteAssessment`, Jev / OpenAI / heuristic providers) | [app/docs/note-cleanup.md](app/docs/note-cleanup.md) |
| Formatting cleanup | `cd app && pnpm run fix:unstaged` |

## Note storage (blocks)

- `Doc.content` (TipTap JSON) is the canonical note body; every block carries a stable `id`. `html`/`markdown` are derived on each write until the legacy-column drop (plan: [docs/intent/block-storage](docs/intent/block-storage/implementation-plan.md)).
- One headless schema in `app/src/lib/note-content/schema.ts` is shared by the editor, server, and migration. Add a node type there (UI-free), then layer any Solid NodeView in `components/editor/extensions/`.
- Write content only through `server/notes/note-write.ts` / `note-store.ts` (lint enforces this) and keep `rebuildNoteIndex` in the same transaction; `DocBlock`/`DocLink` and inline-task sources are derived from it.
- Keyword search uses `Doc.searchText`. Keep it current through `contentColumns`; the startup backfill handles existing notes.
- Read content through `readNoteContent` / `noteText` / `noteMarkdown` / `noteHtml` so `NOTE_CONTENT_READ=legacy` can roll every reader back.
- A task in a note is a `taskRef` block, written `{{task:id}} text` in agent markdown; a top-level `- [ ]` line is a plain `checkItem`, never a task. Run `pnpm check:task-roundtrip` on a local copy of production before changing either form; it must report 0 changed.

## Visual Notes Agent Instructions

## Working in this repo

### Quick rules

- Capabilities map
  - `docs/capabilities/*.yaml` says what the product does, one promise per capability, with its entry, implementation and test files. CI runs `srcly capabilities check` on every PR.
  - When you add a code file, list it under the `entry` or `implementation` of the capability it serves. When a change alters what a capability does, edit its `promise` in the same PR. A new behavior gets a new capability with a promise and a test.
  - Run the check before you push: `uvx --from "git+https://github.com/byronwall/srcly@ba41d651eb6d133d43a847530eb36ecda8d25705#subdirectory=server" srcly capabilities check .` (the same pin as `.github/workflows/checks.yml`). Each error names the fix.
- Generated output
  - `app/styled-system/` is generated by Panda; do not edit by hand.
  - If styles/types look wrong, run `cd app && pnpm panda` (`pnpm dev` and `pnpm build` also run it first).
- Package manager commands
  - Use `pnpm` for all package/scripts commands.
  - For one-off CLI execution, use `pnpm dlx`.
  - Do not use `npx`.
- Prisma migrations
  - Default to generating migrations via Prisma CLI: `cd app && pnpm prisma migrate dev --name <migration_name>`.
  - Do not hand-write migration SQL unless there is a rare, clearly needed complex migration (for example, data transforms/backfills or database-specific manual steps).
- Data loading (SolidStart)
  - Reads: `query()` + `createResource()`
  - For `createResource`, prefer consuming `resource.latest` by default to avoid transient loading/null visual bumps during revalidation.
  - Use `resource()` (non-latest) only when you intentionally want loading-state transitions or explicit visual refresh bumps, and only inside a `<Suspense>` child in the same file (lint: `vn/resource-read-latest`). A plain read re-suspends on every refetch outside a transition, and a boundary falling back removes everything under it.
  - A resource read suspends the boundary above the reader's owner, not the one nearest in the JSX. A memo in a component body escapes a `<Suspense>` further down that component's JSX, so read in the JSX or put the boundary above the component.
  - `.latest` still suspends until the first value arrives. A resource that starts fetching after an interaction (keyed on `open()`, a search, a selected id) takes `onDemand` from `~/utils/kept-async`, so it never suspends. SSR-loaded resources keep suspending under a local boundary on first read.
  - `~/components/ui` overlay `Content` and `SidePanel` already have their own boundary, so an overlay's first read blanks the overlay, not the page. The shell logs `[suspense-flash]` when it falls back after hydration.
  - Writes: server actions
  - Avoid `fetch()` in UI components for app data, and avoid adding React Query/SWR/etc.
  - Note views stay live through `docs-*`/`activity-*` query keys. A view that holds a note in `createResource` must use `useLiveNoteResource` (swap with `mutate`, not `refetch`, and read with `fetchDocLatest`); see [live-note-updates.md](app/docs/live-note-updates.md#adding-a-note-view).
- Component size & composition
  - Prefer small components; keep files ~200 lines when feasible and split early.
  - Split into separate files for subcomponents/hooks/helpers/types when possible.
  - Avoid excessive prop drilling; use shared context or a small store when needed.
  - Keep styles next to their users; do not extract CSS-in-JSS unless reused.
- UI + styling
  - Prefer `~/components/ui/*` wrappers over direct Ark UI usage in routes.
  - When wrapping Ark primitives, do not override relationship-critical DOM ids directly on subparts such as `Trigger`, `Content`, or `Positioner`. Use Ark’s structured `ids`/root APIs instead; manual ids can break trigger-to-overlay positioning and accessibility wiring.
  - Prefer Panda (`css`, `styled-system/jsx`, `recipes`) over ad-hoc CSS.
  - Token usage only; avoid raw hex codes or arbitrary spacing unless a token is missing.
  - For runtime-calculated geometry/positioning values (for example calendar/time-grid blocks, drag ghosts, overlays): do not rely on dynamic class-name generation for `top/left/width/height/transform`; set these values via inline `style` at render time.
  - For runtime-calculated colors or other token values that are not statically analyzable by Panda, do not generate dynamic utility classes; set them with inline `style` at render time.
  - For sidebar/flyout nested menus: use controlled `Menu.Root` + `Portal` for
    `Menu.Positioner`/`Menu.Content`, and apply token z-index (`popover` or
    `tooltip`) at the menu call site to avoid stacking-context regressions.
  - For Ark `Select`/popover-like controls inside sticky, absolute, transformed, or canvas/sidebar shells: prefer `Portal` + explicit `positioning` at the call site (`strategy: "fixed"` when needed) and verify in Playwright that the overlay anchors to the trigger rather than rendering at `(0, 0)` or under adjacent rails.
  - If a shared select/popover supports optional portalling, do not mount the floating subtree in-tree and then move it into a portal after hydration. Gate portal-mode overlay rendering until hydrated to avoid zero-size reference measurements.
- Routes are routes
  - Do not create reusable UI under `app/src/routes/`.
  - Keep route modules focused on routing + data + page composition; move reusable UI to `app/src/components/` (or `~/components/*`).
- End-of-session cleanup (optional, before commit)
  - Command: `cd app && pnpm run fix:unstaged`
  - Use at the end of a series of edits to auto-run oxlint fix + Prettier on unstaged files under `app/`.
  - Optional: skip when you do not want automatic formatting/content changes yet.
- Verification after sizable changes
  - In `app/`, run `pnpm lint`, `pnpm type-check`, and `pnpm test` after sizable refactors or feature edits.
  - Treat this as the default verification gate before handing work off or committing.
  - While iterating, scope checks to what you touched: `pnpm exec oxlint <paths>` and `pnpm exec vitest related --run <files>`. `pnpm type-check` is incremental, so re-runs are cheap.
  - Run checks one at a time, not in parallel shells. Several worktrees type-checking at once have been killed for memory (exit 137).
  - `pnpm type-check` runs TypeScript 7 (`typescript7` alias). Keep `typescript` 5.x installed: Panda and Prisma use its JavaScript API. Lint is oxlint with `eslint-plugin-solid` as a JS plugin; repo guard rules live in `app/lint/oxlint-plugin-vn.mjs`.
  - For Playwright: point specs at your running audit-harness server (`PLAYWRIGHT_BASE_URL=…`, printed by `pnpm audit:db`) and run one spec or `--last-failed`; without a server, `PLAYWRIGHT_WEB_SERVER=dev` skips the production build. Write one-off checks with the browser-check kit ([app/docs/browser-checks.md](app/docs/browser-checks.md)), never with `waitForTimeout`.
  - For UI work that changes navigation, drawers, popovers, or row actions, add a Playwright smoke pass that covers:
    - route render for every affected page/utility route
    - hover states for primary and nested interactive targets
    - click behavior for row-level actions vs nested actions
    - popover/menu/dialog open states and anchor positioning
    - direct-browser behavior for download/review routes
- Logging + debugging
  - Prefer structured console logs with a stable unique prefix at the start of the first string argument, e.g. `[docs-index] loaded 25 items`.
  - When adding or touching debug instrumentation, keep prefixes consistent per feature/module so logs are filterable in the console log panel.
  - Prefer `console.debug`/`console.info` for routine diagnostics and reserve `console.warn`/`console.error` for degradations and failures.
- SSR + hydration invariants (high priority)
  - Default to SSR-first components: server render should match the first client render.
  - Do not gate normal UI controls behind `onMount`/`isClient` just to avoid SSR work; prefer rendering the real control during SSR.
  - Treat client-only rendering as an exception. Only use it for browser-only APIs or overlays that cannot safely render on the server.
  - For responsive shells/layouts, mount route/page children exactly once and use CSS responsive display rules instead of runtime viewport branch swaps.
  - Avoid placeholder-to-real control swaps that change dimensions after hydration; when a fallback is truly required, match final layout size to prevent CLS.
  - If you intentionally use client-only rendering, add a short code comment explaining why SSR is unsafe for that case.

## Skills

Repo skills live in `.agents/skills/`; `.claude/skills` links to the same folder, so Codex and Claude both list them with their descriptions. Open a skill's `SKILL.md` when its description matches the task:

- Solid: `solid-reactivity-control-flow`, `solid-props-state-patterns`, `solidstart-data-async`, `solid-ui-composition-patterns`, `solid-structure-types-quality`
- Editor: `tiptap-nodeview-migration-playbook`, `tiptap-codeblock-stability-playbook`, `toc-rail-layout-playbook`
- UI and process: `component-structure-minimal-dom`, `improve-via-playwright`, `post-work-doc-playbook`, `merge-prs`
