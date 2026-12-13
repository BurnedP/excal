# Oxreact feasibility spike: findings

Date: 2026-12-13. Machine: athens, EndeavourOS, GNOME 51 Wayland, NVIDIA RTX 3070,
proprietary driver 615.78.08, Vulkan. Oxreact `@oxreact/cli` 0.6.1, Node 25.5,
system cargo 1.99 (no rustup). Code and raw evidence: `hosts/oxreact/spike/`.

## Recommendation: go-with-fallback

Build the real host on Oxreact and keep `hosts/tauri` as the fallback.

Every capability the host contract needs works on athens, with both
Excalidraw 0.18.1 and the master snapshot `0.18.0-0d9da45`. One window costs
287 MiB against Tauri's 632 to 692 MiB. The scene reaches its first onChange
in 457 ms against 806 to 886 ms. The price is a 106 MiB binary against 27 MiB.

It is not a plain "go" for two reasons. Oxreact is 17 days old and was renamed
four days ago. It also has one real bug that hits Excalidraw master (custom
clipboard types arrive as files, see below). The bug does not show through the
system clipboard today, but it is a sign of what the next release can break.
Pin exact versions, keep `app/` host-agnostic, and keep the Tauri host
building in CI so a switch costs a day, not a rewrite.

## Capability table

"Injected" means driven through Oxreact's test-control socket
(`--test-control`): real runtime, real window and GPU, synthetic input events,
in-memory clipboard, queued dialog answers. "System" means a normal launch
with the desktop clipboard and the XDG portal.

| Capability | 0.18.1 | 0.18.0-0d9da45 | Evidence |
| --- | --- | --- | --- |
| Boots, renders the scene on NVIDIA/Vulkan (hand-drawn strokes, hachure, freedraw, Excalifont, Nunito, Comic Shanns) | works | works | `evidence/*-synthetic-nvidia.png`; log line `selected Vulkan adapter "NVIDIA GeForce RTX 3070"` |
| Renders the real excalidraw.com file (663 elements, 33 arrows with `mode` + `fixedPoint` bindings) | loads all 663, not viewed | works | snapshot: screenshot viewed before the power loss, not committed (private); 0.18.1: startup runs report 663 elements |
| Read argv (file path) in the page | works with workaround | same | drive check "load scene from argv". Needs `shell.fileAssociations` and a `--` before the path, see Risks |
| Native Rust module, path dependency on a local crate | works | same | `native/` depends on `core-stub/` by path; `notify` and `sha2`, absent from Oxreact's lockfile, resolve under its `--locked` build |
| Rust pushes an event to JS (file watcher) | works | works | drive check "external rewrite reloads canvas": temp file + rename reaches the page in under 5 s |
| Set window title at run time | works | works | `native.window.setTitle` read back as `synthetic.excalidraw · excal` with `xdotool` under XWayland |
| Second window | works | works | Rust `create_window`, JS `window.open`, Ctrl+O; `window.list` shows 4 windows |
| Second process launch | works, forwarded | same | `excal-spike -- file` hands off to the running process in 8 to 9 ms and exits 0; `on_second_launch` opens the window |
| Native open/save dialogs | works | same | System: `dbus-monitor` sees `FileChooser.OpenFile` titled "Open drawing" with filter "Excalidraw". Injected: queued answer opens the file in a new window. No human clicked through a dialog |
| Ctrl+S / Ctrl+O / Ctrl+N reach the app | works (injected) | works (injected) | drive checks "Ctrl+S saves", "Ctrl+O opens file in new window". A real keyboard was not tested (see Manual checks) |
| Tool keys (T, A, P) | works | works | needs `handleKeyboardGlobally`, as in a browser |
| Text editing in a text element | works | works | drive check "type into a text element": `Hello oxreact 42` in a textarea |
| Draw with the pointer: bound arrow, elbow arrow, freehand | not run | works | `evidence/0.18.0-0d9da45-drawn-nvidia.png`; new bindings carry `mode` (`inside`, `orbit`) and `fixedPoint` |
| Copy + paste elements, system clipboard | works | works | system clipboard keeps text/plain, so Excalidraw's JSON round-trips (drive check "system clipboard types") |
| Copy + paste elements, clipboard that keeps custom types | works | **broken** | Oxreact bug, see below. Only reachable through test-control today |
| Image paste | works | works | drive check "paste image": 1 image element, 1 file |
| System clipboard: page reads text, page writes text, page reads PNG | works | same runtime | `evidence/0.18.1-system-probes.txt` with `wl-copy` / `wl-paste` |
| Close with unsaved edits: veto, flush, close | not run | works | `on_close_requested` returns `Prevent`, page saves, calls `native.window.close()`; file changed on disk, window gone |
| Fonts offline | works | works | fonts packed under `/fonts/`, `EXCALIDRAW_ASSET_PATH = "/"`. The bundle still holds CDN fallback URLs; `network.allow` is empty, so they cannot be reached. No request log was captured |
| `oxreact build` | works | works | one ELF + AppImage |
| `oxreact dev` | works without the native module | not run | `oxreact.dev-web.config.ts`; with the native module it compiles a second (dev profile) runtime first, not tried for disk space |
| Unsupported web API errors in the console | none | none | the only console error in all runs came from a corrupt PNG of my own making |

APIs Oxreact leaves undefined that Excalidraw probes: `showOpenFilePicker`,
`showSaveFilePicker`, `OffscreenCanvas`, `getAsFileSystemHandle`. Excalidraw
takes its fallback paths for all of them and the host replaces file access
anyway.

## The clipboard bug (decides nothing today, watch it)

Excalidraw master copies with `clipboardData.setData` under two types:
`application/vnd.excalidraw.clipboard+json` and `text/plain`, both holding the
same JSON. On paste, Oxreact builds the `DataTransfer` in
`packages/@oxreact/dom/src/platform.ts`:

```ts
value: type.startsWith("text/") ? host.utf8Decode(bytes) :
  new File([bytes], type === "image/png" ? "image.png" : "clipboard", { type }),
```

So the custom type arrives as `kind: "file"`. Excalidraw master's
`insertClipboardContent` sees a file, takes the image path, and pastes
nothing (observed: `pasteItemKinds: ["file:application/vnd.excalidraw.clipboard+json", "string:text/plain"]`).
Chromium keeps `setData` strings as strings. 0.18.1 never looked at items, so
it was not affected.

Real use does not hit it: the system clipboard backend (arboard) stores only
text/plain, text/html and image/png, so a desktop round trip drops the custom
type and the paste goes through text/plain. If Oxreact ever keeps custom types
on the system clipboard without fixing the item kind, in-app paste breaks.
Fix upstream (one line: keep string data as strings), and pin Oxreact until
it lands.

## Measurements

Fixture: `bench/fixtures/synthetic-663.excalidraw`. 3 runs each, median.
"Launch to onChange" is spawn to the first Excalidraw `onChange` that carries
the loaded scene, the measure the Tauri host used. RSS is VmRSS summed over
the whole process tree (runtime + crash monitor, 2 processes), sampled 2 s
after load. The real GNOME session was locked after the reboot, and a locked
session withholds frame callbacks, so these runs used a headless nested mutter
(1280x800@60) on the same GPU. Raw numbers: `evidence/*-measurements.txt`.

| | Oxreact, Excalidraw 0.18.0-0d9da45 | Oxreact, Excalidraw 0.18.1 | Tauri 2 (from Apollo) |
| --- | --- | --- | --- |
| Launch to first onChange | **457 ms** (442, 457, 516) | 332 ms (328, 332, 334) | 806 to 886 ms (Wayland), 644 to 661 ms (XWayland) |
| Launch to scene painted (2 frames after load) | 544 ms (538, 544, 624) | 457 ms (451, 457, 1274) | not measured |
| RSS, 1 window | **287 MiB** (286, 287, 299) | 296 MiB (292, 296, 325) | 632 to 692 MiB |
| RSS, 3 windows | **445 MiB** total (441, 445, 451), one process | 438 MiB (432, 438, 444) | not given (per-window trees) |
| Extra window | about 79 MiB | about 71 MiB | about 632 to 692 MiB if each window is its own tree |
| Binary | 105.8 MiB ELF (110,924,544 bytes); AppImage 52.3 MB | 106.9 MiB | 27 MiB |

Notes on the numbers:

- The snapshot is 125 ms slower to first onChange than 0.18.1 with the same
  runtime. That is Excalidraw master, not Oxreact.
- First launch after a build, with a cold NVIDIA shader cache: 2.5 s to an
  empty ready scene (`adapter` 1026 ms, `static-pipelines` 545 ms). Every launch
  after that: 0.5 s. An installed app pays this once per driver update.
- In the real (unlocked) GNOME session before the power loss, 0.18.1 with the
  private 663-element file gave 536 ms to painted scene and 273 MiB RSS, and 3
  windows 423 MiB. Same picture as the nested runs.
- The pack is 20 MiB, of which 14 MiB are Excalidraw fonts (Xiaolai, the CJK
  font, is most of it). Dropping it would cut the binary to about 92 MiB.
- Build cost: the first `oxreact build` with a native module downloads the
  runtime source (1.5 GB extracted in `~/.cache/oxreact`) and compiles the
  engine with LTO: 5 to 6 minutes on 8 jobs, 2.9 GB in `target/`. A change to
  the native crate rebuilds in 1 min 39 s. A JS-only rebuild packs in 2 s.

## Native module API for the real host

One module, `excal`, linked into the app runtime. Commands are plain Rust
functions; argument keys arrive in camelCase. A `Result::Err` rejects the JS
promise with the serialized error, so `CoreError` serialized as
`{ kind, message, disk? }` maps straight onto `HostError`.

```rust
use oxreact_native::{export, handlers, App, CloseRequest, DialogRequest, Module, State, WindowOptions};

#[export] fn open(path: String) -> Result<FileDoc, CoreError>;
#[export] fn save(path: String, contents: String, expected_hash: Option<String>) -> Result<FileDoc, CoreError>;
// Emits "excal:file-changed" { watchId, doc } to the calling window only (app.window().emit).
#[export] fn watch(app: App, watchers: State<Watchers>, path: String) -> Result<String, CoreError>;
#[export] fn unwatch(watchers: State<Watchers>, watch_id: String) -> bool;
// Dialogs block: keep these sync (they run on a blocking thread), never async.
#[export] fn pick_open(app: App) -> Option<String>;
#[export] fn pick_save(app: App, suggested_name: String) -> Option<String>;
// Opens "/?path=<percent-encoded>" or "/?w=1" in a new top-level window of this process.
#[export] async fn open_window(app: App, path: Option<String>) -> Result<String, String>;
#[export] fn scratch_path() -> Result<String, CoreError>; // plain Rust, not exercised in the spike

pub fn modules() -> Vec<Module> {
    vec![Module::new("excal")
        .manage(Watchers::default())
        .on_second_launch(|app, launch| { /* spawn app.create_window(..) per file target */ })
        .on_close_requested(|app| { /* emit "excal:close-requested", close after 3 s */ CloseRequest::Prevent })
        .commands(handlers![open, save, watch, unwatch, pick_open, pick_save, open_window, scratch_path])]
}
```

```ts
const native = (globalThis as any)[Symbol.for("oxreact.native")];

initialPath: async () =>
  new URLSearchParams(location.search).get("path") ??
  (await native.activation.getInitial()).targets.find((t) => t.kind === "file")?.path ?? null,
open: (path) => native.invoke("excal", "open", { path }),
save: (path, contents, expectedHash) => native.invoke("excal", "save", { path, contents, expectedHash }),
watch: async (path, onChange) => {
  const watchId = await native.invoke("excal", "watch", { path });
  const stop = native.listen("excal:file-changed", (e) => e.watchId === watchId && onChange(e.doc));
  return () => { stop(); void native.invoke("excal", "unwatch", { watchId }); };
},
pickOpenPath: () => native.invoke("excal", "pick_open"),
pickSavePath: (suggestedName) => native.invoke("excal", "pick_save", { suggestedName }),
setTitle: (title) => native.window.setTitle(title),
openWindow: (path) => native.invoke("excal", "open_window", { path }).then(() => undefined),
scratchPath: () => native.invoke("excal", "scratch_path"),
onCloseRequested: (handler) =>
  native.listen("excal:close-requested", () => void handler().finally(() => native.window.close())),
```

The working version of each of these is in `hosts/oxreact/spike/native/src/lib.rs`
and `hosts/oxreact/spike/src/`.

## Risks and things the real host must do

- **argv needs single instance.** The page sees argv only when
  `shell.fileAssociations` (or `singleInstance`) is set; otherwise any operand
  aborts with "this app does not handle desktop launches". That makes every
  window live in one process: one crash closes every open drawing. Autosave
  1.5 s after each change keeps the loss small. It also makes extra windows
  cheap (about 79 MiB each).
- **The `--` is mandatory.** Without it the first operand is read as the pack
  to run. The `.desktop` entry must be `Exec=excal -- %F`.
- **Locked screen stalls `requestAnimationFrame`.** Under a locked GNOME
  session the window gets no frame callbacks. Anything timed off rAF
  (autosave must not be) waits until unlock. Benchmarks need an unlocked
  session or a nested compositor.
- **Workspace clash.** The repo root now has a Cargo workspace for `crates/`.
  The native crate must carry its own `[workspace]` table or sit in
  `workspace.exclude`, or plain `cargo check` fails inside it.
- **Toolchain.** Oxreact pins Rust 1.98.1 through rustup. Without rustup the
  system cargo 1.99 builds it fine today; a future pin on a newer feature
  would need rustup or a newer system Rust.
- **Young dependency.** 0.6.1, 17 days old, renamed from Strange Quark on
  2026-12-09. Expect breaking changes between minors. Pin `@oxreact/cli`,
  `@oxreact/vite-plugin` and `oxreact-native` exactly.
- **Excalidraw master API drift** (not Oxreact, but it bit the spike):
  `excalidrawAPI` is now `onExcalidrawAPI`, and `scrollToContent` is gone from
  the imperative API.
- **`frame.waitIdle`** never returns while Excalidraw is on screen; test
  harnesses must wait on `frame.nextPresented`.
- **React Fast Refresh** warns in `oxreact dev` that `@vitejs/plugin-react` is
  missing although it is configured (5.2.0). HMR still reloads.

## Manual checks still open (2 minutes, by hand)

Input injection on the live desktop was ruled out because keys would land in
whatever window has focus. These need a person at an unlocked session:

1. Open a drawing, press Ctrl+S with the real keyboard, see the title lose `● `.
2. Ctrl+C a few shapes in one window, Ctrl+V in a second window.
3. Ctrl+O, pick a file in the GNOME dialog, see a new window open with it.
