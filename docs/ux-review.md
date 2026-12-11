# Deployed UX review: 2f0fd1c

## Evidence

Three rounds judged the public release, not the subsequent local fixes.
Scores are discovery / control / confidence, from 1 (blocks the task) to 5 (direct).
Judges did not receive peers’ verdicts.
Fable completed a hands-on first round; M and GLM timed out during exploration and issued their first-round judgments against a shared Chromium evidence packet.
Rounds two and three also used shared evidence, not nine independent browser sessions.
Mouse and emulated touch were observed, not physical phones, Safari or assistive technology.

| Task              | Fable | M     | GLM   | Decisive evidence                                                                                                                                    |
| ----------------- | ----- | ----- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| First canvas      | 3/4/4 | 3/3/4 | 3/2/3 | At phone width Help disappeared while a selection was active; first idea was easy to place, first connection harder to discover.                     |
| Name a relation   | 2/4/3 | 3/4/4 | 2/4/3 | Enter worked, but Help described nodes only, the editing glyph meant Notes, and double-click did nothing for links.                                  |
| Recover and share | 4/3/2 | 3/2/3 | 3/3/2 | Undo restored the relation and label; inline sharing opened a preview, but crossing the inline limit sent a server request without another decision. |

## Decisions

- Keep Help away from the phone’s selection bar; teach the connecting gesture on the empty canvas rather than introducing a tutorial.
- Give link labels a distinct glyph and the same double-tap opening gesture as nodes.
- Ask before uploading a large snapshot; leave small inline sharing one click.
- Keep the existing replacement confirmation: a separate live check saw the two-node warning and verified Cancel → Back preserved both nodes.
- Do not interpret restored-but-unselected links as lost links or globally change undo selection semantics.

## Market and review

Market `e3027a8d-0a1e-4d1e-afe1-27ad9d48ac60` admitted one proposal each from M, GLM and Opus.
All three were eligible; none received paid backing, so there was no market winner.
All three proposed neighbourhood focus; M also proposed branching and lasso, Opus emphasized anchors and reuse, and GLM proposed directed tracing and selection by group.
One independent Fable review recommended **Branch + Spotlight** over adopting an entire proposal.
GLM’s inference that link labels had not deployed contradicted direct browser evidence.

| Priority       | Capability                                                         | Decision                                                                                                        |
| -------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Now            | Grow a thought                                                     | Branch creates one idea linked to the selected ideas in one undo step; use a button or B, not a timed drag.     |
| Now            | Explain a thought                                                  | Spotlight shows one hop, two hops, then all; ordinary gestures still work and the view never enters a snapshot. |
| Next candidate | Local file backup and restore                                      | Preview imported data before replacing anything; test recovery and validation before shipping.                  |
| Next candidate | Duplicate a selected subgraph                                      | Preserve internal relation kinds, directions and labels; define what happens to edges crossing the selection.   |
| Explore        | Anchors, group selection, directed dependency tracing              | Test the physics and touch interaction costs separately before adding controls.                                 |
| Defer          | Lasso, dwell gestures, multi-canvas libraries, presentation frames | No new mode should steal blade, pan or long-press; keep the single-canvas workflow small.                       |

The local first slice adds no account, server endpoint or document-format change.
Warm fitted draws in headless Chromium at 9,999 nodes / 39,999 links measured about 20 ms with Spotlight off, at one hop, and at two hops for a small neighbourhood.
That is drawing time with cached link ink, not cold redraw time, worst-case hub cost or display latency.
