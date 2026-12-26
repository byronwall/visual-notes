# Pathways: done cards and cards from research

The app has no agent of its own. Outside agents read and edit maps with the `pathways_*` MCP tools ([mcp-connector.md](mcp-connector.md)).

## Done cards

The map shows the frontier: what is still open. A card has one of four statuses: `open`, `chosen` (committed, still shown), `done` (finished), or `dropped` (not wanted).

- The map hides done cards. `frontier()` in `src/lib/pathways/frontier.ts` joins each done card's parents to its children, so a path stays whole when a step in the middle is done. Dropped cards still cut the path.
- The card after a done card shows a "✓ <title>" badge. Below full zoom, the hover peek lists the done cards instead.
- "Show N done" draws the done cards again, faded.
- Mark a card done with the status control in the side panel, or select it and press `d`. Earlier steps stay open. Mark each one done yourself.
- Agents still read done cards with `pathways_get`.

## Research to map

A card's research findings stay in the side panel. An outside agent turns them into cards with `pathways_edit` (`fromResearch` on a new card).

- A card built from research shows a "from research" badge on the map. Its side panel links back to the researched card and lists its sources. The researched card lists every card built from it.
