<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/swing-dark.png">
  <img src="docs/brand/swing-light.png" alt="" width="108" height="58">
</picture>

# think

A canvas for drawing ideas and their relations, with or without words.
Place circles, pull them together, and let the layout settle around them.
See [what think is for](SPEC.md).

## Use

| Action             | Gesture                                                                                         |
| ------------------ | ----------------------------------------------------------------------------------------------- |
| Place an idea      | Tap empty space; if anything is selected, the first tap deselects.                              |
| Connect            | Drag one idea near another and release when the ghost link appears.                             |
| Move or disconnect | Drag slowly to pull linked ideas along; yank to tear stretched links.                           |
| Cut                | Start in empty space and swipe across links.                                                    |
| Select several     | Shift-click or long-press; move or connect the selection together.                              |
| Delete             | Drop the selection on the bin, or press Delete.                                                 |
| Edit               | Double-click, double-tap, or press Enter or F2 on a selected idea to open its panel.            |
| Pan and zoom       | Space-drag, use the wheel, or pan and pinch with two fingers; Home brings everything into view. |
| Undo and redo      | Use the corner buttons or Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z.                                      |

An idea needs no name.
Set a title, an icon or Markdown notes in the editing panel.
An icon takes the place of the title on the canvas; removing it reveals the title again.
Choose colours and link types in the selection toolbar.
Direct connections make an idea larger: each doubling adds 4 world pixels to its radius, up to 16 extra at 16 connections.
Labels move around nearby ideas without moving the ideas themselves; select a labelled link to read it at any zoom.
Select a single link and press Enter or choose **Edit link label** to name the relation; clear the field to remove its label.
Group links form a cloud; Depends links have direction, Loose links pull weakly over distance, and Opposes links push apart.

Select ideas and choose **Branch** (B) to grow one connected idea; press B again to continue the chain.
**Spotlight** (S) shows one hop, two hops, then the whole canvas; Escape leaves Spotlight without clearing the selection.
Spotlight changes only the view, not the saved or shared canvas.

Press **N** to place an idea, use the arrows to select another, Shift+arrows to extend the selection, and **L** to link to the last selected idea.
**Ctrl/Cmd+F** or **/** finds ideas by title or note; **?** shows the gestures.

## Your canvas and shared snapshots

Your canvas lives in this browser’s IndexedDB, without an account.
If think cannot establish what is already stored, it disables writes rather than treating the store as empty.
Idle tabs follow saves from other tabs; concurrent edits do not merge.
Undo and redo have no fixed step limit for the active canvas; reloading or following another tab’s replacement clears that history.

**Share** puts small snapshots in the URL fragment; larger ones ask before uploading a copy to your think server.
Anyone with the link can open its snapshot.
Server-backed snapshots can expire when storage fills, so a link is not a permanent backup.
Opening a link previews the snapshot without replacing your own canvas.
**Keep as mine** replaces your canvas after the snapshot is saved locally; if the write fails, the preview and link stay available to retry.

## Live rooms

Choose the cloud-plus button beside Share and confirm **Start live room** to upload a separate, editable copy of the ideas, links and notes.
**Copy invite** gives anyone with the URL permission to read and edit; treat it as a private edit key, not a read-only snapshot.
**Leave room** returns to your own canvas without replacing it.

Titles, colours, icons, notes, relation kinds, direction and labels sync; positions, motion, zoom, selection and Spotlight stay on each device.
Drag to rearrange your own view; connect or cut to change the shared graph.
The last edit the server accepts for a field wins, even if it was typed offline.
Remote edits clear local undo history rather than letting Undo replace a collaborator’s work.

The cloud shows the connection state; tap it for details.
Pending edits stay in this browser until acknowledged and retry when connectivity returns.
If browser storage fills or is unavailable, the indicator shows an error instead of promising those edits are safe.
Keep the tab open if it reports an edit could not be saved.
Rooms require HTTPS (or localhost), browser storage and Web Locks.
There is no account, public room directory, per-user permission or invite revocation.
Leaving does not delete the room from the server.

## Work with an agent

Configure your harness once: choose remote MCP (Streamable HTTP) and set its URL to `/mcp` on your Think instance.
For example, if you run Think locally on port 8080, use `http://localhost:8080/mcp`.
No OAuth setup or room-specific config.
In a live room choose **Copy invite**, then paste it into a trusted agent chat: “Open this room and tell me what depends on Checkout.”
Paste a different invite to work on another room through the same endpoint.
The invite and the returned handle both grant edit access, even after you leave the room; neither expires automatically.
Snapshot links and private browser canvases do not grant agent access.

No MCP client? Use the JSON graph API directly.
See [agent guide](public/llms.txt) for routes, patch examples and input schemas.

## Develop

Install [mise](https://mise.jdx.dev), then run `mise install` for the Node and Go versions in [mise.toml](mise.toml).

| Task                   | Result                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------ |
| `mise run dev`         | Vite with hot reload and physics tuning; only inline sharing is available without the Go server. |
| `mise run lint`        | TypeScript and Biome checks.                                                                     |
| `mise run fmt`         | Apply Biome fixes.                                                                               |
| `mise run test`        | Graph, layout, editor, document and persistence tests.                                           |
| `mise run test-server` | Go vet and server tests.                                                                         |
| `mise run e2e`         | Chromium desktop and emulated phone tests against the embedded app.                              |
| `mise run check`       | Lint, unit, server and end-to-end checks.                                                        |
| `mise run build`       | Build web assets in `server/dist`, then embed them in `build/think`.                             |
| `mise run serve`       | Build and serve the app on port 8080.                                                            |

Set `CHROMIUM` to a Chromium executable if Playwright’s browser is not installed; set `E2E_PORT` to run against a different local port.
A canvas holds up to 10,000 ideas and 40,000 links; these are document limits, not responsiveness targets.

### Brand assets

The empty canvas uses [Swing](design/think-swing.svg) directly.
Edit that SVG, then run `mise run brand` to regenerate the settled favicon, light and dark README marks, and [GitHub social preview](docs/brand/social-preview.png).
The generator uses the same Chromium setup as the browser tests and the app’s bundled Space Grotesk font.
To publish the 1280 × 640 PNG on GitHub, upload it under repository **Settings → General → Social preview**.

## Deploy

[think.apps.bugabinga.net](https://think.apps.bugabinga.net) runs the `main` branch of `vcs:think`.
[Luci](https://ci.bugabinga.net) checks each push before publishing the tested binary as `registry.bugabinga.net/think/web`.
Toad deploys that revision by image digest, checks `/healthz`, and keeps shared snapshots on the `data` volume across replacements.

For a local gesture benchmark, `node bench/canvas.mjs <production-url> [comparison-url]` measures drag, cut and placement with real Chromium input on two seeded graph sizes.
The reported interval ends at the next app frame, not display scanout.
`node bench/fitted.mjs <production-url> [comparison-url]` measures frame cadence while panning the entire graph in view.

## Host elsewhere

```sh
mise run image
docker run -d -p 8080:8080 -v think-data:/data think:latest
```

Set `CONTAINER=podman` for Podman or `IMAGE_TAG` for a different image name.
The distroless image runs as non-root with an embedded health check.
Put it behind a TLS proxy for public access.

| Environment       | Default                       | Meaning                                                                                             |
| ----------------- | ----------------------------- | --------------------------------------------------------------------------------------------------- |
| `THINK_ADDR`      | `:8080`                       | Listen address.                                                                                     |
| `THINK_DATA`      | `data` (`/data` in the image) | Snapshot directory.                                                                                 |
| `THINK_ORIGIN`    | unset                         | Public origin for room writes when TLS terminates at a reverse proxy, e.g. `https://think.example`. |
| `THINK_MAX_ROOMS` | `268435456`                   | Separate room storage quota in bytes; full storage refuses writes rather than evicting rooms.       |
| `THINK_MAX_SHARE` | `2097152`                     | Maximum compressed snapshot size in bytes.                                                          |
| `THINK_MAX_STORE` | `1073741824`                  | Snapshot quota in bytes; oldest snapshots are evicted first.                                        |
| `THINK_CLIENT_IP` | unset                         | Client address header supplied by a trusted proxy.                                                  |

Only configure `THINK_CLIENT_IP` when the server is reachable exclusively through a proxy that supplies the client address.
Without it, the 30-shares-per-minute limit applies to the connecting address.

[MIT license](LICENSE)
