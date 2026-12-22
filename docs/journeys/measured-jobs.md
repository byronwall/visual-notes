# Visual Notes jobs, measured

These are jobs that people do in Visual Notes, tried in the running app by agents. The agents saw only screenshots: no code, no page structure. Code checked the result, not the agent. The steps, the odds and the files behind each screen are in [measured-jobs.yaml](measured-jobs.yaml).

Runs: December 2026, at commit `da2bedf3`, on a seeded database of invented notes, in a 1280 by 800 window.

| Job | Odds given first | Done, new to the app | Done, told what exists | Actions (new / told) |
| --- | --- | --- | --- | --- |
| File four unfiled notes together | 25% | 3 of 3 | 3 of 3 | 31–32 / 14–19 |
| Put a task on the list with a due date | 50% | 3 of 3 | 3 of 3 | 4–8 / 5–7 |
| Put back the version that named the lenders | 31% | 3 of 3 | 3 of 3 | 6–8 / 7 |

- **Odds given first** is srcly's estimate of one clean try, written from the code before the app was opened.
- **New to the app** means that the agent got only the job. **Told what exists** means that it also knew the feature exists, but not where.
- Each column is three runs of one model. Read a count as a sign, not a rate. An agent is also more patient than a person: a job done in 30 actions is a job many people would drop.

## What happened

### File four unfiled notes together

> How do the four notes get the path of the other kitchen notes?

Every run opened Inbox to look for unfiled notes, and it was empty. Runs that did not know several notes can be filed at once opened each note in turn, which took twice the actions. In those runs the path box took no typing until it was clicked a second time.

**Next change:** Show the row checkboxes without a hover, and focus the path box when it opens.

### Put a task on the list with a due date

> Is the passport task on the list, due on March 14, 2031?

Every run typed the date after an @ and got it right. The list then showed "Mar 14" with no year for a task due in 2031, and all six runs said so.

**Next change:** Show the year when it is not this year.

### Put back the version that named the lenders

> Which earlier version says who lent each thing, and how does it come back?

The versions list shows ages and no text. Five of six runs restored the wrong version first, read it, and tried again.

**Next change:** Show what a version says before it is restored.

## Keep this current

Run `srcly journeys check . --map docs/journeys/measured-jobs.yaml` after a change to one of these screens. When a fix lands, run the job again and replace its row. The harness and the full set of jobs are in srcly's [`eval/journeys`](https://github.com/byronwall/srcly/tree/main/eval/journeys), under `apps/visual-notes`.
