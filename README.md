# think

A quiet, infinite canvas for thinking in graphs. Ideas are nodes, relations are links, and a gentle
physics simulation keeps the picture untangled while you work.

No accounts, no tracking. Your canvas lives in your browser; share a snapshot as a link when you want to.
If the browser's storage fails or stops answering, think says so and never writes over what it holds;
opening a shared canvas never replaces yours until you keep it, and undo brings yours back.

## Use

| Do              | Gesture                                                                                                                                                                                                                                                                                                   |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New idea        | tap empty space (if you selected something, the first tap clears it)                                                                                                                                                                                                                                      |
| Link            | drag a node onto another, drop when the ghost link shows                                                                                                                                                                                                                                                  |
| Move a cluster  | drag slowly: linked nodes follow                                                                                                                                                                                                                                                                          |
| Tear a link     | yank a node away fast (over 3000 px/s); a slower drag pulls its links along                                                                                                                                                                                                                               |
| Cut links       | swipe across them on empty space                                                                                                                                                                                                                                                                          |
| Select several  | shift-click or long-press; dragging the group links all of them to the target                                                                                                                                                                                                                             |
| Delete          | drag an unlinked selection to the bin, or <kbd>Del</kbd>                                                                                                                                                                                                                                                  |
| Pan / zoom      | two fingers, space-drag, wheel, pinch                                                                                                                                                                                                                                                                     |
| Name a new idea | type right after placing it, or tap the selected node (<kbd>F2</kbd>); Enter keeps it, Esc takes it back                                                                                                                                                                                                  |
| Edit            | <kbd>Enter</kbd>, double tap, or the toolbar: title, icon, colour, notes (Markdown)                                                                                                                                                                                                                       |
| Lost?           | <kbd>Home</kbd>, or the corner button that appears when something is off screen; <kbd>+</kbd> <kbd>−</kbd> <kbd>0</kbd> zoom                                                                                                                                                                              |
| Undo / redo     | <kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd>, or the corner buttons                                                                                                                                                                                                       |
| Keyboard only   | <kbd>N</kbd> new node, arrows move between nodes, <kbd>Shift</kbd>+arrows add, <kbd>L</kbd> links to the last added, <kbd>Ctrl/Cmd+A</kbd> all, <kbd>Ctrl/Cmd+F</kbd> or <kbd>/</kbd> find in names and notes (<kbd>↑</kbd> <kbd>↓</kbd> step through), <kbd>?</kbd> help, <kbd>Del</kbd>, <kbd>Esc</kbd> |

Link types — set in the toolbar:

- **Group** (default): close relation, shown as a shared cloud.
- **Depends**: directed; cycles turn red.
- **Loose**: weak, long relation.
- **Opposes**: holds ideas at a distance, never tears.

## Develop

Every tool version is pinned in [`mise.toml`](mise.toml). Install [mise](https://mise.jdx.dev), then:

```bash
mise install
```

```bash
mise run dev
```

| Task           | Does                                                                                                                          |
|----------------|-------------------------------------------------------------------------------------------------------------------------------|
| `dev`          | Vite dev server with hot reload (share links stay inline)                                                                     |
| `lint` / `fmt` | TypeScript + Biome                                                                                                            |
| `test`         | unit tests: graph, physics quality, document format, sharing                                                                  |
| `test-server`  | Go vet + tests                                                                                                                |
| `e2e`          | Playwright against the production server, desktop and phone, on a test-controlled clock; waits on I/O by count, never by time |
| `check`        | all of the above                                                                                                              |
| `build`        | `build/think`: one static binary with the app embedded                                                                        |
| `serve`        | run that binary on :8080                                                                                                      |
| `image`        | OCI image `think:latest` (`CONTAINER=podman` to use podman)                                                                   |

`e2e` needs a Chromium; point `CHROMIUM` at it if Playwright's own is not installed.

## Host

```bash
mise run image
```

```bash
docker run -d -p 8080:8080 -v think-data:/data think:latest
```

The server is Go standard library only: it serves the app (gzip, ETag, strict CSP) and stores shared
snapshots that are too big for a URL, content-addressed, in `/data`.

| Env               | Default                       |                                                                      |
| ----------------- | ----------------------------- | -------------------------------------------------------------------- |
| `THINK_ADDR`      | `:8080`                       | listen address                                                       |
| `THINK_DATA`      | `data` (`/data` in the image) | snapshot directory                                                   |
| `THINK_MAX_SHARE` | `2097152`                     | largest snapshot in bytes                                            |
| `THINK_MAX_STORE` | `1073741824`                  | total snapshot bytes; the oldest are dropped beyond it               |
| `THINK_CLIENT_IP` | unset                         | header your proxy puts the client address in, e.g. `X-Forwarded-For` |

The image is distroless, runs as non-root and has a health check. Put it behind a TLS proxy and set
`THINK_CLIENT_IP`, so share rate limits (30 shares a minute per client) apply per client rather than to
the proxy.

A canvas holds up to 10,000 ideas and 40,000 links. On a typical laptop it stays fluid up to about 2,000;
beyond that the layout settles in slow motion.

## Layout

```
src/core     graph store, physics, topology, document format, history — no DOM
src/view     Canvas2D renderer, group clouds, theme
src/ui       toolbar, node sheet, find, side cards, namer, icon picker, markdown, toasts
src/icons    icon sources (emoji, Lucide) behind one interface
src/main.ts     wiring and the frame loop
src/app.ts      state and commands;  src/input.ts  pointer gestures
src/keys.ts     key commands;  src/speed.ts  pointer speed (for tearing)
src/session.ts  your canvas vs a shared one;  src/store.ts  IndexedDB;  src/share.ts  share links
server/      Go server
```

## License

[MIT](LICENSE)
