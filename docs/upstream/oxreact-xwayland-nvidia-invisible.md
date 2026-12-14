# Draft: Oxreact issue, window invisible under XWayland on NVIDIA

Target: https://github.com/project-oxreact/oxreact/issues (no existing issue on X11, XWayland, NVIDIA or decorations as of 2026-12-13).

Status: NOT FILED. Agustin decides.

Caveat for the filer: reproduced with our app (Oxreact 0.6.1, upstream Excalidraw), not yet with a bare Oxreact template. If the maintainers ask for a minimal repro, build their template app and launch it the same way.

---

**Title:** Linux: window is invisible under XWayland on NVIDIA (Vulkan presents, nothing shows; GLES cannot present)

**What happens**

Forcing X11 on a GNOME Wayland session (`env -u WAYLAND_DISPLAY <app>`) maps a window that never appears. The X11 window exists (it has a title, `WM_CLASS`, and Motif hints asking for server-side decorations), and the runtime logs `presented its first frame`, but nothing shows on screen, not even the title bar. In the GNOME overview it shows as a translucent rectangle with nothing drawn.

The same binary on native Wayland renders correctly.

**Backends tried**

- Default (Vulkan): `oxreact-gpu: selected Vulkan adapter "NVIDIA GeForce RTX 3070" (DiscreteGpu) [NVIDIA (615.78.08)]`, then `presented its first frame`. Nothing visible.
- `OXREACT_GPU_BACKEND=gles`:
  ```
  Selection: adapter=Auto, backend=Only(Gles)
  1. OpenGL / GLES (hardware) [NVIDIA GeForce RTX 3070/PCIe/SSE2, Other] failed at window surface creation: adapter cannot present to the window surface (driver: 3.3.0 NVIDIA 615.78.08)
  2. OpenGL / GLES (software) failed at adapter enumeration: no software adapter found
  ```

**Guess (unverified)**

The Vulkan case looks like a surface composited with zero alpha: the window maps, frames are presented, and the compositor shows it as fully transparent. If the swapchain picks a premultiplied or post-multiplied `CompositeAlphaMode` on a 32-bit ARGB visual, an opaque app would need `Opaque` (or a 24-bit visual) on X11. We could not confirm the visual depth from here.

**Why it matters**

On GNOME Wayland, mutter draws no server-side decorations for Wayland clients, so winit falls back to the `sctk-adwaita` frame, which ignores the user's theme. Running under XWayland is the usual workaround to get the system-drawn, themed title bar. On NVIDIA that path is closed today.

**Environment**

- Oxreact CLI/runtime 0.6.1, winit 0.30.13
- Arch Linux, kernel 7.2.11-arch1-1
- GNOME Shell 51.1, mutter 51.1 (Wayland session), xorg-xwayland 24.1.14
- NVIDIA GeForce RTX 3070, nvidia-utils 615.78.08, vulkan-icd-loader 1.4.363.0
- Two monitors, both at scale 1.0

**Steps**

1. Build any Oxreact app with `oxreact build`.
2. On a GNOME Wayland session with the NVIDIA proprietary driver: `env -u WAYLAND_DISPLAY OXREACT_GPU_LOG=1 ./dist/<app>`.
3. Nothing appears on screen, title bar included. In the GNOME overview the window shows as a translucent rectangle with nothing drawn.
4. Repeat with `OXREACT_GPU_BACKEND=gles` and see the surface-creation error above.
