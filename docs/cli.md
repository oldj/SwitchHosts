# SwitchHosts CLI

Headless command-line tool shipped with SwitchHosts v5. It reads the same data directory as the GUI (`~/.SwitchHosts` by default) and uses the same apply, toggle, and refresh pipelines as the desktop app.

## Bundled with the desktop app

Production builds copy `switchhosts-cli` next to the GUI binary inside the app package:

- **macOS:** `SwitchHosts.app/Contents/MacOS/switchhosts-cli`
- **Windows:** next to `SwitchHosts.exe` in the install directory
- **Linux:** next to the main binary in the package / AppImage layout

You can run it from Terminal with the full path, or add that directory to your `PATH`.

## Build and install (from source)

Prerequisites match the [development guide](guide.md): Rust ≥ 1.90.

```bash
# Debug binary in the repo
cargo build --manifest-path src-tauri/Cargo.toml --bin switchhosts-cli

# Install into ~/.cargo/bin
cargo install --path src-tauri --bin switchhosts-cli
```

Release build:

```bash
cargo install --path src-tauri --bin switchhosts-cli --release
```

## Commands

| Command | Description |
|--------|-------------|
| `switchhosts-cli version` | App version string |
| `switchhosts-cli data-dir` | Resolved data directory |
| `switchhosts-cli list [--json]` | Flat hosts list (same data as HTTP `/api/list`) |
| `switchhosts-cli toggle <id\|title>` | Toggle entry and apply to system hosts |
| `switchhosts-cli apply` | Re-apply current selection |
| `switchhosts-cli refresh <id\|title>` | Refresh remote/domain entry |
| `switchhosts-cli content show <id\|title>` | Print entry source file |
| `switchhosts-cli content set <id\|title> [--file path]` | Update entry content (stdin if no `--file`) |
| `switchhosts-cli system` | Print system hosts file |
| `switchhosts-cli config show [--json]` | Show preferences |
| `switchhosts-cli export -f backup.json` | Export v5 backup JSON |
| `switchhosts-cli import -f backup.json` | Replace all data from backup (confirmed) |
| `switchhosts-cli trash list [--json]` | List trashcan items |

Privileged writes use the same OS flows as the GUI (admin prompt on macOS, etc.). Set **write mode** in the GUI once before using `toggle` or `apply` from the CLI.

## Relation to the HTTP API

The GUI can still expose the local HTTP API on port 50761. The CLI does not require the app to be running; it operates on storage directly. When the main window is open, prefer the CLI for scripting so you do not race with in-app apply/recovery state.

When SwitchHosts **is** running, the app watches the data directory for external writes (including CLI). After `toggle`, `apply`, `refresh`, `content set`, or `import`, the CLI also pings the running GUI (single-instance) so the main window, tray list, and system-hosts panel reload — usually within about a second, without quitting the app.

If the UI still looks stale, quit SwitchHosts fully (menu **Quit**, not only closing the window) and reopen once, or rebuild from a branch that includes the storage watcher (see PR #1080).