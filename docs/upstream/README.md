# Upstream reports (drafts)

Nothing here is filed. Agustin decides what gets posted and where.

| Draft | Target | Why |
|---|---|---|
| `oxreact-clipboard-custom-types.md` | project-oxreact/oxreact (new issue) | Non-`text/` clipboard types become File items; breaks Excalidraw master custom paste in test-control mode |
| `oxreact-xwayland-nvidia-invisible.md` | project-oxreact/oxreact (new issue) | Under XWayland on NVIDIA the window never appears (Vulkan) or cannot present (GLES) |
| `winit-2222-libdecor-comment.md` | rust-windowing/winit#2222 (comment) | Ask for a libdecor-backed frame so the title bar follows each user's own theme on GNOME Wayland |
| `oxreact-wheel-line-deltas.md` | project-oxreact/oxreact (new issue) | A mouse notch arrives as deltaMode=1 deltaY=1; apps that read deltaY as pixels (Excalidraw) scroll 1 px per notch |
| `oxreact-hairline-blank-canvas.md` | project-oxreact/oxreact (new issue) | After a 1 px canvas stroke, later `drawImage` of other canvases draws nothing; selecting anything in Excalidraw blanks the drawing on the next pan (worked around in `app/`) |
| `oxreact-canvas-vram-oom.md` | project-oxreact/oxreact (new issue) | Canvas textures are never evicted and a wgpu out-of-memory panics the process; zooming out on a 5,000-element drawing crashes excal |
| `oxreact-canvas-frame-pacing.md` | project-oxreact/oxreact (new issue) | 11 to 14 ms render-thread cost per canvas frame caps pans at 30 Hz; late commits starve frame adoption (171 to 559 ms freezes) |
| `oxreact-computed-style-forced-layout.md` | project-oxreact/oxreact (new issue) | `getComputedStyle` custom-property reads force a full layout, 3.7 ms per Excalidraw redraw |
| `oxreact-scaled-clear-atlas.md` | project-oxreact/oxreact (new issue) | At display scale 2, scaled `clearRect` and background fills push a window-sized image into Vello's atlas per canvas per frame; the atlas fills, element bitmaps draw nothing (shape outlines vanish) and frames cost 3x (worked around in `app/`) |
| `vello-atlas-silent-drop.md` | linebender/vello (new issue) | A full image atlas evicts once per resolve, then skips images silently; one large image can starve every later image in the scene |
