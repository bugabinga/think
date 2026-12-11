# History capture during one-node edits

Compare production builds of the same working tree, changing only the history implementation.
Use one headless Chromium process, 1280×800, a fresh Playwright page/context per build and sample, real time, no CPU throttling.
For each size, run eight pairs, alternating AB / BA; discard pair one and report medians, in milliseconds.

- Use `(nodes, links) = (2000, 3905)` and `(9999, 39999)`; `w = ceil(sqrt(nodes * 1.6))`.
- Node `i`: `[i, (i % w)*80, floor(i/w)*80, 1+i%7, 4, "abc"]`.
- Link `j`: `i = j % nodes`, `k = floor(j/nodes)`, row `[i, (i+[1,w,w+1,w-1,2][k]) % nodes, (i+k+1)%4]`.
- Wait for `app.ready`; reset with `replace`, `awake = false`, `showAll(1280,800)`, `history.clear()`, `select([0])`; verify cardinality.
- Time synchronous App commands with `performance.now()` in the page, listeners installed: first `setNote(0,"hi")`, undo; reset; first `setTitle(0,"def")`, undo.
- Reset; time 20 distinct note values with `seal()` before each; follow with 100 more without sealing; verify history depth stays at 20.
- Select only link 0; time 12 `flip()` calls; reset, select link 0 and time 100 flips; verify depth and direction, divide batch times by command count.
- Reset; press Enter, click **Edit notes**, focus Notes, then type `a` and `b` with Playwright's keyboard, sealing before each key so both must record history.
- Measure capture-phase `input` to document bubble listener and to second `requestAnimationFrame`; verify note `ab` and no page errors.

The short title keeps its radius; this compares history cost, not a physics wakeup.
The frame interval includes a presentation opportunity, not display scanout or keyboard hardware latency.
