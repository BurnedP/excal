Title: Linux: window renders invisible under XWayland on NVIDIA (Vulkan presents nothing; GLES fails surface creation)

### What happened?

Forcing X11 on a GNOME Wayland session (`env -u WAYLAND_DISPLAY ./dist/<app>`) with an NVIDIA GPU maps a window that never appears on screen. The X11 window exists (it has a title, `WM_CLASS`, and Motif hints requesting server-side decorations), and the runtime logs `presented its first frame`, yet nothing shows on screen, not even the title bar. In the GNOME overview, the window shows as a translucent rectangle with nothing drawn inside.

The same binary renders normally on native Wayland.

Backends tested:

- Default (Vulkan): the runtime selects the NVIDIA GeForce RTX 3070 Vulkan adapter and logs `presented its first frame`. Nothing appears on screen.
- `OXREACT_GPU_BACKEND=gles`: surface creation fails with `adapter cannot present to the window surface`, and no software GLES adapter exists.

Unverified hypothesis. The Vulkan case looks like a surface compositing with zero alpha. The window maps, frames present, and mutter shows it as fully transparent. If the swapchain picks a premultiplied or post-multiplied `CompositeAlphaMode` on a 32-bit ARGB visual, an opaque window needs `Opaque` (or a 24-bit visual) on X11. We did not confirm the visual depth.

On GNOME Wayland, mutter draws no server-side decorations for Wayland clients, so winit falls back to the `sctk-adwaita` frame, which ignores the user's desktop theme. Launching under XWayland is the standard workaround to get a system-drawn, themed title bar. On NVIDIA that path fails today.

We reproduced this with an Excalidraw-based desktop app built on Oxreact 0.6.1, not yet with a bare Oxreact template.

### Steps to reproduce

1. Build an Oxreact 0.6.1 app with `npx oxreact build` (we reproduced this with an Excalidraw-based React 19 app; not yet checked with a bare template).
2. On a GNOME Wayland session with the NVIDIA proprietary driver (615.78.08), force XWayland:
   `env -u WAYLAND_DISPLAY OXREACT_GPU_LOG=1 ./dist/<app>`
3. Observe that the runtime logs `presented its first frame`, yet nothing appears on screen, title bar included. Open the GNOME overview and observe a translucent empty rectangle.
4. Repeat with `env -u WAYLAND_DISPLAY OXREACT_GPU_BACKEND=gles OXREACT_GPU_LOG=1 ./dist/<app>` and observe the surface-creation error.

### Oxreact version

0.6.1 (`@oxreact/cli` 0.6.1, winit 0.30.13)

### Operating system

Linux (Wayland)

### GPU, Node.js, and React versions

NVIDIA GeForce RTX 3070 (nvidia-utils 615.78.08, vulkan-icd-loader 1.4.363.0), Arch Linux (kernel 7.2.11-arch1-1, GNOME Shell 51.1, mutter 51.1, xorg-xwayland 24.1.14, two monitors at scale 1.0), Node 25.x, React 19, @excalidraw/excalidraw 0.18.0-0d9da45

### Console output or screenshots

```
# Default (Vulkan):
oxreact-gpu: selected Vulkan adapter "NVIDIA GeForce RTX 3070" (DiscreteGpu) [NVIDIA (615.78.08)]
... presented its first frame

# OXREACT_GPU_BACKEND=gles:
Selection: adapter=Auto, backend=Only(Gles)
1. OpenGL / GLES (hardware) [NVIDIA GeForce RTX 3070/PCIe/SSE2, Other] failed at window surface creation: adapter cannot present to the window surface (driver: 3.3.0 NVIDIA 615.78.08)
2. OpenGL / GLES (software) failed at adapter enumeration: no software adapter found
```
