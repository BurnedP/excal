# Draft: comment on rust-windowing/winit#2222

Target: https://github.com/rust-windowing/winit/issues/2222 ("expose sctk `Frame` in a WindowBuilder extension trait", open).
Why a comment and not a new issue: #1967 ("Window decorations on Gnome/Wayland") closed in 2022 without libdecor, `libdecor-rs` stalled, and in #2222 a maintainer pointed at `wayland-csd-frame` as the extension point. This adds a concrete use case and a concrete ask to that thread.

Status: NOT POSTED. Agustin decides.

---

**Use case: follow the user's own theme on GNOME Wayland (libdecor-backed frame)**

We ship a desktop app on a runtime that creates its windows with winit 0.30.13. On GNOME Wayland (mutter 51.1, no server-side decorations), every window gets the `sctk-adwaita` fallback frame. It reads the button layout from the settings portal (our buttons land on the left, as configured), but it draws fixed Adwaita-style buttons and ignores the user's GTK theme. Next to GTK apps on the same desktop, the window looks foreign.

We don't want to draw our own title bar: that would push one look on every user. What we want is the frame the user already chose, which is what libdecor's GTK plugin gives SDL (since 2.0.16) and GLFW (since 3.4) apps today. libdecor 0.2.5 is already installed on this machine as a dependency.

Two ways this could land, either one is enough for us:

1. A libdecor-backed implementation of the `wayland-csd-frame` `DecorationsFrame` trait that winit can use instead of `sctk-adwaita` when libdecor is present at runtime (dlopen, so no hard dependency), falling back to `sctk-adwaita` otherwise.
2. The extension point this issue asks for (pass a custom `DecorationsFrame` at window creation), so a downstream crate can provide the libdecor frame without winit carrying it.

If (2) is the preferred direction, we're glad to test a branch on GNOME 51 / NVIDIA 615 and on Intel Iris Xe.

Environment: Arch Linux, kernel 7.2.11, GNOME Shell 51.1 (Wayland), mutter 51.1, NVIDIA RTX 3070 driver 615.78.08 and Intel Iris Xe, winit 0.30.13 with default features (`wayland-csd-adwaita`).
