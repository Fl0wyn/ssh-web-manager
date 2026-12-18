# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

SSH Web Manager is a UI for browsing hosts from `~/.ssh/config` and opening interactive SSH terminal/SFTP sessions (xterm.js).

**Desktop mode (`desktop/`) is now the only shipping target.** It's a standalone Windows `.exe` built with [Wails](https://wails.io): the Next.js frontend is exported statically (`output: "export"`) and embedded in the binary; the entire backend (SSH config, auth, shell, SFTP, HTTP API, WebSocket bridge) is a from-scratch Go port, so the `.exe` has **no Node.js dependency at all**. See "Desktop mode" below.

The historical **web mode** (`app/api/**`, `ws-server/`, a Next.js dev/prod server on port 9100 talking to a standalone Node `ws-server` on port 4101) is **no longer functional as a standalone mode**: `app/api/**` was deleted (all those routes now live only in Go, under `desktop/internal/httpapi`) and `next.config.ts` sets `output: "export"`, so `next start`/`pnpm start` will not serve a working app. `lib/*.ts` and `ws-server/` still exist in git history/on disk as the TypeScript reference the Go port was translated from, but they are not wired into any running mode. If web mode needs to come back, restore `app/api/**`, drop `output: "export"`, and point `NEXT_PUBLIC_WS_URL` back at the Node `ws-server`.

The frontend code (`components/`, `lib/use-*.ts`) is shared as-is: it was written against the same HTTP routes and WebSocket JSON protocol (`types/ssh.ts` / `types/sftp.ts`) in both the old Node backend and the current Go one.

## Commands

Package manager is **pnpm** (see `pnpm-lock.yaml` / `pnpm-workspace.yaml`).

- `pnpm dev` — runs both the Next.js dev server (`:9100`) and the ws-server (via `tsx watch`) concurrently.
- `pnpm dev:next` / `pnpm dev:ws` — run just one side.
- `pnpm build` — `next build` (does not build the ws-server; it runs directly via `tsx`).
- `pnpm start` — runs both production processes concurrently (`next start -p 9100` + `tsx ws-server/index.ts`).
- `pnpm build:exe` — builds the desktop `.exe` end to end (`scripts/build-exe.ps1`: `pnpm build` → copy `out/` to `desktop/out/` → `wails build -skipbindings`). `pwsh scripts/build-exe.ps1 -Run` also restarts the app on the new binary; `-SkipFrontend` reuses the existing `out/`.
- `pnpm lint` — ESLint (flat config, `eslint-config-next` core-web-vitals + typescript).

There is no test suite configured in this repo.

## Versioning

The `VERSION.md` file at the repo root tracks a simple `MAJOR.MINOR` number (starts at `1.0`). On every change made to this repo, increment the minor number by 1 (e.g. `1.0` → `1.1` → `1.2`, ...).

## Architecture

### SSH config as the source of truth

There's no database. All host/key data comes from the user's real `~/.ssh/config` and `~/.ssh/` directory:

- `lib/ssh-config.ts` parses `~/.ssh/config` with the `ssh-config` package. `listHosts()` extracts non-wildcard `Host` aliases (a leading comment line inside a host block is treated as its description). `resolveHost(alias)` uses `config.compute(alias)` to resolve the effective `HostName`/`User`/`Port`/`IdentityFile`/`ProxyJump` for an alias, expanding `~` in identity file paths. The host `github` is hardcoded-excluded from listings (`EXCLUDED_HOSTS`).
- Writing config (`writeConfigFile`) validates by re-parsing with `SSHConfig.parse` before persisting — this is the only guard against corrupting the user's real config file.
- API routes under `app/api/ssh/` are thin wrappers around `lib/ssh-config.ts` (`hosts`, `hosts/[name]`, `config`, `keys`, `keys/[name]`). `open-terminal/route.ts` is an exception: it shells out to `wt.exe ssh <alias>` (Windows Terminal) as a detached process — a way to hand a session off to a native terminal instead of the in-browser one.

### Terminal session flow (ws-server)

`ws-server/index.ts` opens a raw `WebSocketServer` (no Next.js involvement) and hands each connection to `attachSshBridge` (`ws-server/ssh-bridge.ts`), which holds at most one `SshSession` per socket and speaks a small JSON protocol defined in `types/ssh.ts` (`ClientMessage` / `ServerMessage`: `connect`, `data`, `resize`, `keyboard-interactive-response`, `disconnect` ↔ `ready`, `data`, `keyboard-interactive-prompt`, `error`, `closed`).

`lib/ssh-session-manager.ts` (`createSshSession`) does the actual `ssh2` work:
- Resolves the alias via `resolveHost`, then tries each `IdentityFile` in order.
- If a key needs a passphrase, it doesn't prompt synchronously — it emits a `keyboard-interactive-prompt` over the WebSocket and waits for `respondPrompt()`, retrying up to `MAX_PASSPHRASE_ATTEMPTS`. This same keyboard-interactive path is also used for real SSH keyboard-interactive auth from the server side (`conn.on("keyboard-interactive", ...)`), so both "give me your key passphrase" and "server wants keyboard-interactive auth" are funneled through one prompt mechanism to the client.
- Once connected, it opens a `shell()` channel and streams stdout/stderr both ways; `resize()` maps to `stream.setWindow`.

On the frontend, `components/ssh/Terminal.tsx` owns the WebSocket lifecycle and the xterm.js instance for a single host tab. It has local client-side state (`promptModeRef`) to buffer keystrokes and mask/echo them while a `keyboard-interactive-prompt` is pending, only forwarding the completed line as a `keyboard-interactive-response` — the server never sees raw keystrokes during a passphrase/2FA prompt.

### UI composition

`components/ssh/SshManager.tsx` is the top-level client component: a 2-row/2-col grid — Shell/Explorer toggle (top-left) + `HostList` (bottom-left, spans the sidebar width) + `SessionTabs` (right column, spans both rows). The four dialogs (`ConfigEditorDialog`, `KeysExplorerDialog`, `HistoryDialog`, `SftpConnectDialog`) are triggered from an icon row at the bottom of `HostList`, not from a header — there is no top header bar any more. `SessionTabs` is loaded via `next/dynamic` with `ssr: false` since xterm.js requires a DOM. Favorites are client-only, persisted to `localStorage` (`lib/use-favorites.ts`), not part of the SSH config.

`components/ui/` holds small Radix/cva-based primitives (`button`, `card`, `input`, `icon`) in the shadcn structure but restyled as WinUI controls (see below); `lib/utils.ts` has the `cn()` class-merge helper.

### Visual style: Windows 11 (Fluent / WinUI)

The whole UI imitates a native Windows 11 app (Settings / Terminal), in both light and dark (`layout.tsx` toggles `.dark` from `prefers-color-scheme`). Everything is driven from `app/globals.css` — keep new UI on these tokens and classes rather than ad-hoc colours:

- **Surfaces, bottom to top:** `--mica` / `bg-background` (window background: sidebar, tab strip, dialog footers) → `bg-layer` (content area under the tabs) → `bg-card` (cards on the layer, e.g. explorer panels) → `bg-popover` (dialogs, flyouts). In the `.exe` the Mica is the real DWM backdrop: `desktop/main.go` sets `Windows.WindowIsTranslucent`, `WebviewIsTransparent` and `BackdropType: windows.Mica`, and the inline script in `app/layout.tsx` adds `native-mica` to `<html>` when running under Wails (`wails:` / `wails.localhost`), which makes the page background transparent. Anything meant to sit "on the Mica" must therefore paint no opaque background. In a plain browser the `--mica` CSS gradient is the fallback.
- **Fills and strokes:** `--accent` / `--muted` are neutral low-alpha "subtle" fills for hover/selected states (not tinted); `--border` is a hairline alpha stroke. `--primary` is the Windows accent (default blue `#005FB8` light / `#60CDFF` dark, with `--primary-hover` / `--primary-pressed`); `--destructive` stays red. To change the accent, edit only those `--primary*` and `--ring` values in `:root` and `.dark`.
- **Geometry:** `rounded-md` = 4px (controls, list rows), `rounded-lg` = 8px (cards, dialogs, flyouts, tab tops). Shadows are defined in `@theme` (`shadow-lg` = flyout, `shadow-2xl` = dialog). The root font size is 18px, so every rem-based utility is ~1.125× its nominal px value.
- **Shared `win-*` classes** (`@layer components`): `win-control` (standard button), `win-accent` (accent button), `win-field` (text field with accent underline on focus), `win-row` (+ `data-selected`) and `win-pill` (list/nav item with the left accent pill), `win-icon-btn`, `win-smoke` + `win-dialog` + `win-dialog-header` / `-title` / `-footer` (ContentDialog), `win-flyout` (acrylic context menu / popover), `win-scroll` (thin scrollbar). `Button` variants map onto them (`default` → `win-accent`, `outline`/`secondary` → `win-control`).
- **Icons:** no emoji. `components/ui/icon.tsx` renders glyphs from the system font Segoe Fluent Icons (fallback Segoe MDL2 Assets, same codepoints) via the `font-icon` utility. Add a glyph by codepoint to its `GLYPHS` map and check that it actually renders — the font only exists on Windows.
- **Tabs (`SessionTabs.tsx`):** the tab strip sits on the Mica with an inset bottom hairline; the focused tab is opaque and covers that line so it merges with the content below (`bg-layer` for an explorer, `#0a0a0a` for a terminal). Non-focused tabs must stay semi-transparent so the line shows through.

Previewing: `pnpm dev:next` serves the UI on `:9100` (`.claude/launch.json` has a `next` entry), but without the Go backend `/api/**` 404s, so the host list is empty and dialogs show their error states.

### Session layout: recursive split tree (`SessionTabs.tsx`)

Sessions (terminal/explorer tabs) live in one global header strip (drag to reorder, middle-click to close) and are displayed in an unbounded binary split tree, not a fixed 2-pane layout:

- `Node = { type: "leaf", id, sessionId } | { type: "split", id, dir: "row"|"col", ratio, a: Node, b: Node }`. A leaf shows at most one session; dragging a tab onto another leaf's edge splits that leaf recursively, so splits can nest without limit (VS Code-style).
- Tree ops (`splitLeaf`, `removeLeaf`, `mapLeaf`, `setRatio`, `findLeafOfSession`, `allLeaves`) are pure functions over `Node`, never mutating in place — each drag/close computes a new tree and calls `setTree`.
- **Rendering never nests split containers** (that caused a remount bug — see git history): `layout(tree)` flattens the whole tree into a flat `Map<leafId, Rect>` of 0–1 fractions, and every session body is rendered exactly once, as an absolutely-positioned sibling sized from that Rect, `hidden` when its leaf doesn't match any entry. This is why a session is never unmounted (and its WebSocket never reconnects) just because the tree around it changes shape.
- Drag/drop hit-testing (`hitTest`) is computed from a single `window` `pointermove` listener using `getBoundingClientRect()` on ref-tracked elements, not from per-element `onPointerMove` handlers — xterm.js's own DOM sits on top of the drop-zone overlays and swallows pointer events otherwise bubbled from inside it.
- `Terminal.tsx` takes both `active` (visible → `fit()`) and `focused` (shown in the currently-focused leaf → `term.focus()`) so that multiple simultaneously-visible terminals (after a split) don't fight over keyboard focus.

### Platform coupling

This app is currently Windows-specific in places: `open-terminal` spawns `wt.exe` directly. Keep this in mind if asked to add cross-platform terminal handoff — there's no abstraction for it yet.

## Desktop mode (`desktop/`)

A separate Go module (`desktop/go.mod`, module `sshwm`) that bundles the Next.js static export into a Wails app. Built with `wails build` (CLI: `go install github.com/wailsapp/wails/v2/cmd/wails@latest`), **not** `pnpm`.

### Build pipeline

1. `next.config.ts` has `output: "export"` and `images.unoptimized: true` — there are no Next.js API routes any more (`app/api/` was removed; all backend routes live in Go). `.env.production.local` pins `NEXT_PUBLIC_WS_URL=ws://127.0.0.1:4101` for the production/export build (dev mode still uses `.env.local`'s `ws://localhost:4101`).
2. `pnpm build` exports the static site to `out/` at the repo root.
3. Copy `out/` into `desktop/out/` (`rm -rf desktop/out && cp -r out desktop/out`) — `main.go` embeds it with `//go:embed all:out` + `fs.Sub(embeddedAssets, "out")`. `scripts/build-exe.ps1` does this copy.
4. `cd desktop && wails build -skipbindings` compiles `desktop/build/bin/SSH-Web-Manager.exe`. Always pass `-skipbindings`: the app has no JS↔Go bindings, and the bindings step runs a temporary `wailsbindings.exe` that Windows Defender blocks. `wails.json` sets `frontend:dir` to `..` (the Next.js project at the repo root) — Wails refuses to build without an existing frontend directory, and there is no separate `desktop/frontend/` any more.

`pnpm build:exe` (`scripts/build-exe.ps1`) wraps steps 2–4 in one command, fails fast on the first broken step, and removes the `SSH-Web-Manager.exe~` backup Wails leaves behind (unless a running instance still locks it).

Because the embed requires `desktop/out/` to exist, `go build`/`go vet`/`go mod tidy` in `desktop/` will fail with "pattern all:out: no matching files found" until step 2–3 have run at least once.

### Go backend (`desktop/internal/`)

Faithful line-by-line ports of the TS backend, one package per `lib/*.ts` file:

- `sshconfig` — port of `lib/ssh-config.ts`, using `github.com/kevinburke/ssh_config` instead of the `ssh-config` npm package. `ListHosts`/`ResolveHost` reproduce the same wildcard/`github` exclusion and "first node of the Host block is a comment → description" rule.
- `sshsession` (`auth.go`, `session.go`) — port of `lib/ssh-auth.ts` + `lib/ssh-session-manager.ts` using `golang.org/x/crypto/ssh`. Passphrase retry loop happens *before* `ssh.Dial` (load key → `PassphraseMissingError`/decrypt error → prompt → retry, up to `maxPassphraseAttempts`); server-side keyboard-interactive auth goes through the same blocking `Prompter` callback. **Parity note:** like the original ssh2 code, there is no host key verification (`ssh.InsecureIgnoreHostKey()`) and `ProxyJump` is resolved but never actually used to dial through a jump host (same gap as `ssh-auth.ts`).
- `sftpsession` / `localfs` / `sftpstore` — ports of `lib/sftp-session-manager.ts`, `lib/local-fs.ts`, `lib/sftp-connections.ts` (`github.com/pkg/sftp`). `sftpstore` resolves its JSON file via `os.UserConfigDir()/ssh-web-manager/sftp.json` instead of `process.cwd()` (meaningless for a standalone `.exe`).
- `wsbridge` — port of `ws-server/`: a `gorilla/websocket` server on `127.0.0.1:4101` (`/shell`, `/sftp`), same JSON message shapes as `types/ssh.ts`/`types/sftp.ts`. `CheckOrigin` is an explicit allowlist (`wails://`, `http://wails.localhost`, `http://localhost`, empty Origin) — never `return true`, since this socket drives SSH auth and local file I/O. One `connWriter` per connection serializes concurrent writes (stdout/stderr/progress can race).
- `httpapi` — port of `app/api/**/route.ts` as a `net/http` mux, wired into Wails' `assetserver.Options.Handler` (called for any GET that misses the embedded static assets, and for all non-GET requests). There is no dashboard/status endpoint (removed, see below).

`main.go` calls `wsbridge.Listen()` synchronously before `wails.Run` — if port 4101 is already taken (a stale Node `ws-server`, another instance of this app), it shows a native Win32 message box (`messagebox_windows.go`) and exits instead of failing silently. On success it hands the listener to `wsbridge.Serve()` in a goroutine, then calls `wails.Run` with `AssetServer.Assets` = the embedded `out/` and `AssetServer.Handler` = `httpapi.NewHandler(...)`. `app.go`'s `App` struct carries no JS↔Go bindings — the frontend only talks HTTP/WebSocket.

### Removed: dashboard/host-status

The "Dashboard" tab (per-host disk/memory/OS status via SSE) was removed entirely in both the frontend (`components/ssh/Dashboard.tsx` deleted, `SessionTabs.tsx`/`SshManager.tsx` no longer know a `"dashboard"` session kind) and the backend (`app/api/dashboard/status/route.ts` and `lib/ssh-exec.ts` removed from the web mode's conceptual surface — desktop mode never had them: `handleDashboardStatus` and the `sshexec` Go package were deleted before ever shipping). If this is re-added, it needs both a web route and a Go port in `httpapi`/a new `sshexec`-equivalent package.

### Known gaps vs. web mode

- No installer/signing: `wails build` produces an unsigned `.exe`; Windows Defender/SmartScreen will flag a freshly-built binary until it builds reputation (NSIS packaging is available via `wails build -nsis` but unconfigured).
- `scripts/build-exe.ps1` is a local PowerShell script only — there is no CI/release pipeline.
