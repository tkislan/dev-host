# 0001: Keep project knowledge in `docs/`

- Status: Accepted
- Date: 2026-12-21

## Context

Coding agents do much of the work here and keep nothing between sessions. Decisions and
hard-won facts need a home that every agent and contributor can read, whichever tool they
use.

## Decision

Knowledge lives in this repository, as Markdown under `docs/`, laid out as in
[pi-mission-control](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0001-project-knowledge-in-docs.md):

- `docs/adr/` holds architecture decision records: numbered, and never rewritten once
  accepted.
- `docs/kb/` holds notes on facts, one topic per file, corrected in place.
- `docs/README.md` indexes both and lists open questions.

Decisions the app and the host must agree on stay in pi-mission-control, and this repository links to them.

`AGENTS.md` carries the rules for maintaining them and stays short, because agents load it
in every session.

## Alternatives

- **A single `docs/kb/` for everything.** Simpler, but decisions need their history kept
  while facts need to be overwritten, and one directory can't follow both rules.
- **An agent's own memory feature.** Tied to one tool and one machine, and not reviewed.
- **A wiki.** Changes separately from the code, so it drifts.

## Consequences

Knowledge is reviewed with the code it describes. Every change carries the extra step of
checking whether `docs/` needs an update.
