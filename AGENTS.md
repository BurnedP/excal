# excal

A native desktop app for `.excalidraw` files. One window per file. The app saves to the file you opened, and the canvas reloads when another program (an AI agent, git, an editor) rewrites that file. The editor is upstream `@excalidraw/excalidraw`, unmodified, so drawing behaves like excalidraw.com.

Status: open source (MIT), pre-alpha, developed by GIPA (gipapartners.com). The repo is public: commit nothing private.

## Layout

```
app/                 React + Vite frontend. Upstream Excalidraw + our shell. Shared by every host.
  src/host/types.ts  THE HOST CONTRACT (see below). Every host implements it.
  src/host/web.ts    Dev/test host that runs in a normal browser (no native APIs).
crates/excal-core/   Rust library: open, atomic save, conflict check, file watch. No GUI deps.
hosts/oxreact/       Runs app/ on Oxreact (V8 + wgpu/Vello, no WebView). THE PRIMARY RUNTIME.
  spike/             Feasibility spike (reference only). Findings: docs/oxreact-findings.md.
hosts/tauri/         Runs app/ on Tauri 2 (system WebKitGTK). Fallback; must keep building.
bench/               Bake-off scripts and results. fixtures/private/ is gitignored (real client diagrams).
desktop/             .desktop file, MIME type, install script.
docs/                Design notes.
tasks/               Local planning notes (gitignored): todo.md, lessons.md, architecture-log.md.
```

## Pinned versions

- `@excalidraw/excalidraw` **0.18.0-0d9da45** exactly: the master snapshot of 2026-12-12 (npm `next` tag), the same code excalidraw.com runs. NOT 0.18.1: excalidraw.com now writes a newer arrow-binding format (`mode`, `fixedPoint`) and elbow arrows, and saving those files through 0.18.1 would downgrade them. Bump the snapshot on purpose, never with a range. React 19.
- Rust stable (system cargo 1.99). Edition 2021.
- Tauri 2.x. `@oxreact/cli` pinned EXACTLY (0.6.1 at the time of the spike): the runtime is weeks old and changes fast.

## Runtime decision (2026-12-13, bake-off on athens, synthetic-663)

| | Oxreact + snapshot | Tauri |
|---|---|---|
| Launch to first onChange | 457 ms | 806-886 ms |
| RSS, 1 window | 287 MiB | 632-692 MiB |
| RSS, 3 windows | 445 MiB (one process) | ~2 GB (three processes) |

Oxreact is primary. Process model differs per host:
- **Oxreact: one process, many windows.** The page sees argv only when the app declares a file association, which makes it single-instance: a second launch hands its path to the running process (8-9 ms). `openWindow` opens a new window in the same process. Each window is its own document with its own state. The `.desktop` line is `Exec=excal -- %F`.
- **Tauri: one process per file** (`openWindow` spawns a process).
The app must not assume either: no state shared across windows through module globals or localStorage, except the theme preference.

## The host contract (app/src/host/types.ts)

```ts
export interface FileDoc {
  path: string;      // absolute path
  contents: string;  // raw file text
  hash: string;      // lowercase hex sha256 of contents (UTF-8 bytes)
  mtimeMs: number;
}

export type HostErrorKind = "NotFound" | "Invalid" | "Conflict" | "Io";
export class HostError extends Error {
  kind: HostErrorKind;
  disk?: FileDoc;    // set when kind === "Conflict": what is on disk now
}

export interface Host {
  readonly name: "oxreact" | "tauri" | "web";
  initialPath(): Promise<string | null>;              // file given on the command line, absolute
  open(path: string): Promise<FileDoc>;               // throws HostError
  save(path: string, contents: string, expectedHash: string | null): Promise<FileDoc>;
      // expectedHash = hash we last loaded/saved. If disk hash differs -> HostError Conflict (with disk).
      // null = no check (new file / save as / user chose "keep mine").
  watch(path: string, knownHash: string | null, onChange: (doc: FileDoc) => void): Promise<() => void>;
      // knownHash = the hash the app loaded; the watcher reports any disk content that differs
      // from it, including a write that landed between open() and watch().
      // fires after the file content changes on disk (debounced ~150 ms), including atomic
      // replace (write temp + rename), which is how Claude, git and most editors write.
  pickOpenPath(): Promise<string | null>;
  pickSavePath(suggestedName: string): Promise<string | null>;
  setTitle(title: string): void;
  openWindow(path: string | null): Promise<void>;     // new independent window for path (or empty)
  scratchPath(): Promise<string>;
      // a new unique absolute path for an untitled drawing, in the app's data dir
      // (~/.local/share/excal/scratch/untitled-YYYYMMDD-HHMMSS-<pid>-<4 random hex>.excalidraw). Unique across processes. The file is not created.
  onCloseRequested(handler: () => Promise<boolean>): () => void;
      // the host calls handler when the user closes the window. true = close now. false = keep
      // the window open (the final save failed; the app shows why and offers Save as / Discard).
      // The host waits up to 10 s; with no answer (hung page) it closes. Returns unsubscribe.
  closeWindow(): Promise<void>;
      // close this window now without asking the app again ("Discard and close").
}
```

## The Rust core contract (crates/excal-core)

```rust
pub struct FileDoc { pub path: PathBuf, pub contents: String, pub hash: String, pub mtime_ms: u64 }

pub enum CoreError {            // thiserror; serde::Serialize as { kind, message, disk? }
    NotFound(PathBuf),
    Invalid(String),            // not JSON, or JSON whose "type" != "excalidraw"
    Conflict { disk: FileDoc }, // expected_hash given and disk differs
    Io(std::io::Error),
}

pub fn open(path: &Path) -> Result<FileDoc, CoreError>;
pub fn save(path: &Path, contents: &str, expected_hash: Option<&str>) -> Result<FileDoc, CoreError>;
pub fn hash(contents: &str) -> String;
pub struct Watcher { /* drop = stop */ }
pub fn watch(path: &Path, known_hash: Option<&str>, on_change: impl Fn(FileDoc) + Send + 'static) -> Result<Watcher, CoreError>;
```

Rules for `save` (v3, after the 2026-12-13 data-safety review):
- `expected_hash` is Some and the file is missing: return `NotFound` (moved or deleted by git/mv). Never recreate it silently.
- Target not writable by the user (e.g. `chmod a-w`): return `Io` ("file is read-only"). Never replace it via rename.
- Re-check the disk hash after the temp file is fsynced, immediately before the rename, to shrink the check-to-rename race to microseconds.
- `open` rejects non-UTF-8 content as `Invalid` (no lossy decode anywhere).
- Then: validate `contents` parses as Excalidraw JSON, write to a temp file in the same directory, fsync, rename over the target, fsync the directory. Keep the original file's permissions. Never leave a temp file behind on error. A crash at any point leaves either the old file or the new one, never a partial one.

Rules for `watch`: start from `known_hash` when given (else the disk hash). Treat notify rescan/overflow events (no paths) as a possible change to our file. Watch the parent directory and filter by file name (an atomic rename replaces the inode, so watching the file itself goes deaf after the first external save). Debounce ~150 ms. Emit only when the content hash differs from the last emitted/opened hash. Ignore unparseable intermediate states (retry once after the debounce, then skip).

## Frontend behaviour (app/)

- Start: `initialPath()`. Load it, or show an empty canvas titled `Untitled · excal`.
- Untitled drawings never get lost: on the first edit, take `scratchPath()` as the doc's path and autosave there like any file. The title still says `Untitled · excal` while the path is inside the scratch dir. Save as moves it to a real path (write the new file; leave the scratch file).
- Close: `onCloseRequested` cancels the autosave timer and, if dirty and not in conflict, saves immediately. In conflict, it saves the user's version next to the file as `name.conflict-YYYYMMDD-HHMMSS-<4 hex>.excalidraw` instead of overwriting, so neither side is lost. If the final save fails for any non-conflict reason, it saves to a new `scratchPath()` and closes; if that also fails, it returns false, keeps the window open and shows a bar: "Couldn't save: <reason>" with "Save as…" and "Discard and close" (`closeWindow()`).
- Save gets NotFound (file moved or deleted): show a bar "This file was moved or deleted." with "Save here again" (expectedHash null) and "Save as…". Autosave pauses until the user picks.
- A reload whose contents fail to parse goes to `conflict` with that disk doc pending; it never adopts the new hash while the editor shows the old scene.
- Save as during a conflict resolves the conflict for the new path (the pending disk doc belonged to the old path). "Keep mine" never changes the doc's path.
- Dirty tracking covers elements AND the saved appState fields (viewBackgroundColor, grid).
- Scratch detection matches the scratch dir pattern `/excal/scratch/untitled-`, not any `/scratch/` folder.
- Title: `name.excalidraw · excal`, with a leading `● ` while there are unsaved changes.
- Ctrl+S saves now. Autosave 1.5 s after the last change when the doc has a path and is dirty.
- Ctrl+Shift+S save as. Ctrl+O and Ctrl+N open a NEW window (`openWindow`); a window holds one file for its whole life.
- External change, doc clean: apply the new scene, keep the user's scroll and zoom.
- External change or save conflict, doc dirty: show a bar with two actions. "Load from disk" (drop my edits) or "Keep mine" (next save overwrites, expectedHash = disk hash).
- Ignore watch events whose hash equals the hash we just saved (our own write).
- Round-trip fidelity: open then save a file without edits must keep every element field, including new-format bindings (`mode`, `fixedPoint`) and elbow arrows. Tests prove it with fixtures in the new format.
- Serialize with Excalidraw's `serializeAsJSON(elements, appState, files, "local")`. Load with `restore`/`loadFromBlob` helpers so old files migrate the way excalidraw.com migrates them.
- Fully offline: self-host the Excalidraw fonts (`window.EXCALIDRAW_ASSET_PATH`). No network requests at runtime.
- Keep the state logic (dirty tracking, conflict state machine, title) in plain TS modules with unit tests, separate from React components.

## Engineering rules

- Immutability: build new objects, do not mutate shared state.
- Files 200 to 400 lines, 800 max. Functions under 50 lines.
- Handle every error explicitly. A save failure must be visible to the user, never swallowed.
- Tests: `cargo test -p excal-core`, `npm test` in app/ (vitest). New logic comes with tests.
- No secrets, no real client diagrams in git. Use synthetic fixtures (`bench/gen-fixture`).
- Conventional commits: `feat:`, `fix:`, `test:`, `chore:`, `docs:`, `perf:`.
- Do not touch directories outside your task's scope. Several agents work in parallel.
- Write docs in plain, direct English. No em-dashes.
