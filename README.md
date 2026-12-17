<p align="center">
  <img src="desktop/icons/excal-128.png" width="96" height="96" alt="excal icon">
</p>

<h1 align="center">excal</h1>

<p align="center">
  Native desktop windows for <code>.excalidraw</code> files.<br>
  Double-click a drawing, edit it exactly as on excalidraw.com, and it saves back to the same file.
</p>

<p align="center">
  <a href="https://gipapartners.com/?utm_source=github&utm_medium=readme&utm_campaign=excal">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/gipa-logo-dark.svg">
      <img src="docs/assets/gipa-logo-light.svg" height="28" alt="GIPA">
    </picture>
  </a>
  <br>
  <sub>Built and maintained by <a href="https://gipapartners.com/?utm_source=github&utm_medium=readme&utm_campaign=excal">GIPA</a></sub>
</p>

<p align="center">
  <img alt="Status: alpha" src="https://img.shields.io/badge/status-alpha-orange">
  <img alt="Linux" src="https://img.shields.io/badge/Linux-daily%20use-2ea44f">
  <img alt="macOS" src="https://img.shields.io/badge/macOS-CI%20built-blue">
  <img alt="Windows" src="https://img.shields.io/badge/Windows-CI%20built-blue">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-black">
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshot-dark.png">
    <img src="docs/assets/screenshot-light.png" width="860" alt="excal showing a diagram in a native window">
  </picture>
</p>

## Download

Get the latest build from the [Releases page](https://github.com/BurnedP/excal/releases). Builds are alpha and unsigned. Pick one file:

| System | File | First launch |
|---|---|---|
| Linux x86_64 | `excal-<version>-linux-x86_64.AppImage` | `chmod +x` it, then run it. The `.tar.gz` holds the bare binary. |
| macOS, Apple Silicon | `excal-<version>-macos-arm64.dmg` | Drag excal to Applications. macOS blocks it once: **System Settings > Privacy & Security > Open Anyway**. |
| Windows x64 | `excal-<version>-windows-x64-setup.exe` | SmartScreen warns: **More info > Run anyway**. The `.zip` holds a portable `excal.exe`. |

`SHA256SUMS.txt` lists the checksum of every file: `sha256sum --check --ignore-missing SHA256SUMS.txt`.

## What it is

excal opens each `.excalidraw` file in its own native window. The editor is upstream [Excalidraw](https://github.com/excalidraw/excalidraw), unmodified, pinned to the same snapshot excalidraw.com runs, so every shape, binding and elbow arrow behaves the same, and opening then saving a file keeps every element field.

It runs on [Oxreact](https://github.com/project-oxreact/oxreact): V8 plus a wgpu/Vello renderer, no WebView and no browser. One process holds every window, at about 290 MiB for the first.

- **Saves to the file you opened.** Autosave runs 1.5 s after the last edit. A save writes a temp file, fsyncs it, re-checks the file's hash, renames it into place and fsyncs the directory. A crash mid-save leaves either the old file or the new one, never half of each.
- **Live reload.** When another program rewrites the file (git, an editor, an AI agent), the canvas reloads and keeps your scroll and zoom. If you also have unsaved edits, a bar asks whether to load from disk or keep yours. Neither side is lost: in a conflict, your version goes next to the file as `name.conflict-<time>.excalidraw`.
- **Nothing is lost on close.** Untitled drawings autosave to a scratch folder from the first stroke. Closing a window saves first. If that save fails, the window stays open and tells you why.
- **Offline.** Fonts and assets ship inside the binary. excal makes no network requests.

| Shortcut | Action |
|---|---|
| `Ctrl+S` | Save now |
| `Ctrl+Shift+S` | Save as |
| `Ctrl+O` | Open a file in a new window |
| `Ctrl+N` | New empty board in a new window |

On macOS, use `Cmd` instead of `Ctrl`.

## Platforms

| Platform | State |
|---|---|
| **Linux** (x86_64, Wayland and X11) | Used daily on GNOME 51, NVIDIA and Intel. Desktop integration and file association included. |
| **macOS** (Apple Silicon) | Built and tested in CI. The app is ad-hoc signed, not notarized. |
| **Windows** (x64) | Built and tested in CI, with an NSIS installer. Not yet run by a person. |

## Build from source

Every platform needs **Node 25**, **Rust stable** via [rustup](https://rustup.rs), **Git**, and about **4 GB** of free disk for the runtime build. The first build compiles Oxreact's runtime with LTO and takes about 5 minutes. Later builds reuse it and take seconds to a minute.

The app and the host have separate `package.json` files: install both.

### Linux

Also needs `clang`, `pkg-config`, fontconfig headers and a Vulkan driver.

```sh
# Arch / EndeavourOS
sudo pacman -S --needed base-devel clang pkgconf fontconfig vulkan-icd-loader
# Debian / Ubuntu
sudo apt install build-essential clang pkg-config libfontconfig-dev libvulkan1

git clone https://github.com/BurnedP/excal.git && cd excal
(cd app && npm ci)
cd hosts/oxreact && npm ci && npm run build
./dist/excal -- /path/to/drawing.excalidraw
```

Output: `hosts/oxreact/dist/excal` (one binary, about 106 MiB) and an AppImage in `hosts/oxreact/dist/installers/`.

To install it for your user, with a launcher, an icon and the `.excalidraw` file association (no root needed):

```sh
./desktop/install.sh            # from the repo root; --dry-run previews, --uninstall reverts
```

The `--` before the file path is required: without it, Oxreact reads the first argument as an app pack.

### macOS

Also needs the Xcode Command Line Tools (`xcode-select --install`).

```sh
git clone https://github.com/BurnedP/excal.git && cd excal
(cd app && npm ci)
cd hosts/oxreact && npm ci && npm run build
open dist/excal.app --args -- /path/to/drawing.excalidraw
```

Output: `hosts/oxreact/dist/excal.app` and a `.dmg` in `hosts/oxreact/dist/installers/`. Drag `excal.app` to `/Applications`.

The app is not notarized, so on first launch macOS blocks it. Open **System Settings > Privacy & Security**, scroll down and choose **Open Anyway**. Or run:

```sh
xattr -dr com.apple.quarantine /Applications/excal.app
```

To make it the default for drawings: right-click any `.excalidraw` file > **Get Info** > **Open with: excal** > **Change All**.

No Mac at hand? The [macOS workflow](.github/workflows/macos.yml) builds the app and the `.dmg` as an artifact: `gh workflow run macos.yml`.

### Windows

Also needs:
- **Visual Studio 2022 Build Tools**, with the "Desktop development with C++" workload
- Rust's `x86_64-pc-windows-msvc` toolchain (the rustup default)
- **NSIS 3.11** for the installer

If the runtime build stops with an error about libclang or nasm, run `winget install LLVM.LLVM NASM.NASM`.

```powershell
choco install nsis --version=3.11.0 -y      # then add NSIS to PATH
git clone https://github.com/BurnedP/excal.git
cd excal\app; npm ci
cd ..\hosts\oxreact; npm ci
npx oxreact build                           # not `npm run build`: it ends with the Unix `sync`
.\dist\excal.exe -- C:\path\to\drawing.excalidraw
```

Output: `hosts\oxreact\dist\excal.exe` (one executable, about 109 MB) and an installer, `dist\installers\excal-0.1.0-alpha.1-x86_64-setup.exe`. The installer registers the `.excalidraw` extension. Pass `--no-installer` to skip it if you don't have NSIS. The first build takes 16 to 20 minutes on a CI runner.

The build is unsigned, so SmartScreen warns on first launch: choose **More info**, then **Run anyway**. Untitled drawings autosave to `%LOCALAPPDATA%\excal\scratch`.

The [Windows workflow](.github/workflows/windows.yml) builds and tests every piece (`gh workflow run windows.yml`). Nobody has run the app on a Windows desktop yet, so dialogs, the file association and GPU rendering on real hardware are still unchecked. [hosts/oxreact/README.md](hosts/oxreact/README.md#windows) explains how saving differs on Windows: a file held open by another program, no directory fsync, and case-insensitive names.

## How it works

```
app/                 React + Vite frontend: upstream Excalidraw and excal's shell. Shared by every host.
  src/host/types.ts  The host contract. Every runtime implements it.
crates/excal-core/   Rust: open, atomic save, conflict check, file watch. No GUI dependencies.
hosts/oxreact/       The primary runtime: Oxreact (V8 + wgpu/Vello) with a native Rust module.
hosts/tauri/         Fallback runtime on Tauri 2 (system WebView). Kept building.
desktop/             Linux .desktop entry, MIME type, icons, install script.
bench/               Fixture generator and validator for the benchmarks.
docs/                Design notes, measurements and upstream reports.
```

The frontend only talks to the outside world through a small host contract (`open`, `save`, `watch`, `scratchPath`, `onCloseRequested`, `closeWindow`). The same `app/` therefore runs on Oxreact, on Tauri and in a plain browser for tests. All the file logic lives in `excal-core` in Rust, with tests for the cases that lose data elsewhere: atomic renames that replace the watched inode, saves racing an external write, a file moved or deleted while open.

### Rendering

Oxreact is weeks old, and excal found and fixed several of its rendering bugs on the way. The fixes live in a fork of the runtime. The numbers below are from a real 663-element diagram on an RTX 3070, at scale 1:

| | Oxreact 0.6.1 | With the fork's fixes |
|---|---|---|
| Render thread per frame | 13 to 19 ms | 2 to 6 ms |
| Pan and zoom | 30 fps | 60 fps |
| Scroll to screen | 41 ms | 8 to 19 ms |
| Pause after a zoom settles | 522 ms | 121 ms |

[docs/perf-render-thread.md](docs/perf-render-thread.md) has the method, the per-stage split and every change. Two of the bugs were in Vello itself: its image atlas was rebuilt every frame, and its stroker spiked on nearly straight curves.

## Development

```sh
cd app && npm test                          # frontend state machine, host contract, fidelity fixtures
cargo test -p excal-core                    # save, conflict, watch
cd hosts/oxreact && npm test                # native module
```

`npm run dev` in `app/` runs the editor in a browser against a web host, which is the fastest loop for UI work. [AGENTS.md](AGENTS.md) holds the contracts, the pinned versions and the engineering rules. Read it before you change anything in `crates/` or `app/src/host/`.

## Docs

| | |
|---|---|
| [perf-render-thread.md](docs/perf-render-thread.md) | Where a frame's time goes, and how it went from 30 to 60 fps |
| [perf-pan-zoom.md](docs/perf-pan-zoom.md) | The first pan and zoom measurements against Chromium |
| [canvas-corner-stubs.md](docs/canvas-corner-stubs.md) | The Vello stroke-spike bug: cause, repro, fix |
| [oxreact-findings.md](docs/oxreact-findings.md) | What the Oxreact feasibility spike found |
| [review-2026-12-13.md](docs/review-2026-12-13.md) | Data-safety review: 18 findings and their fixes |
| [zenbook-intel.md](docs/zenbook-intel.md), [zenbook-tauri.md](docs/zenbook-tauri.md) | Intel Iris Xe at scale 2, Oxreact and Tauri |
| [diagrams/](docs/diagrams/) | The optimization map, as an `.excalidraw` file |

## Who builds this

excal is built and maintained by [GIPA](https://gipapartners.com/?utm_source=github&utm_medium=readme&utm_campaign=excal). We design, build and run software for companies, and we help teams put Claude to work in their day-to-day.

excal is also how we work. A team of AI agents wrote most of it: Claude orchestrated, routine pieces went to one model and risky ones to another, and every result was reviewed and measured before it merged. The data-safety review, the render-thread split and the two Vello fixes in [docs/](docs/) all came out of that loop. If you want software built this way, or your own team working this way, [talk to us](https://gipapartners.com/?utm_source=github&utm_medium=readme&utm_campaign=excal).

## License

[MIT](LICENSE), © 2026 GIPA Partners. Excalidraw is MIT, © Excalidraw. Oxreact and Vello keep their own licenses.
