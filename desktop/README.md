# Desktop integration

User-level XDG desktop integration for `excal` on Linux (EndeavourOS / Arch with GNOME 51). Everything installs under `$HOME` (`$XDG_DATA_HOME`, `$XDG_CONFIG_HOME`, and `~/.local/bin`). It needs no root privileges or `sudo`.

## Install

Build the Oxreact host binary first (`hosts/oxreact/dist/excal`), or pass an explicit path with `--binary`:

```sh
./desktop/install.sh
./desktop/install.sh --binary /path/to/excal
```

Preview every action without touching the filesystem:

```sh
./desktop/install.sh --dry-run
./desktop/install.sh --dry-run --binary /path/to/excal
```

`install.sh` is idempotent. Running it again updates the installed files and keeps the original default handler recorded in the manifest.

## What gets installed

Assuming default XDG directories (`XDG_DATA_HOME=~/.local/share`, `XDG_CONFIG_HOME=~/.config`):

- `~/.local/bin/excal` - executable binary (`Exec=excal -- %F`; the Oxreact runtime requires the `--` separator)
- `~/.local/share/applications/dev.excal.app.desktop` - application launcher and file association entry
- `~/.local/share/mime/packages/excal-mime.xml` - shared-mime-info definition for `application/vnd.excalidraw+json` (`*.excalidraw`, weight 60, subclass of `application/json`)
- `~/.local/share/icons/hicolor/scalable/apps/excal.svg` - scalable app icon
- `~/.local/share/icons/hicolor/{48x48,128x128,256x256,512x512}/apps/excal.png` - raster icon renders
- `~/.local/share/excal/install-manifest.txt` - record of installed paths and the previous default handler for `application/vnd.excalidraw+json`

After copying files, `install.sh` refreshes the user desktop, MIME, and hicolor icon caches (`update-desktop-database`, `update-mime-database`, and `gtk-update-icon-cache` if present) and sets `dev.excal.app.desktop` as the default handler via `xdg-mime default`.

Make sure `~/.local/bin` is on your session `PATH` so desktop launches resolve `excal`.

## Uninstall

```sh
./desktop/install.sh --uninstall
```

Preview what uninstall will remove:

```sh
./desktop/install.sh --uninstall --dry-run
```

`--uninstall` reads `~/.local/share/excal/install-manifest.txt`, deletes every file it installed, uninstalls the user MIME package, restores the previous default handler for `application/vnd.excalidraw+json` (or removes the entry from `~/.config/mimeapps.list` if none existed), refreshes the desktop caches, and deletes the manifest.

## Notes

- The desktop file is named after the window's Wayland `app_id` (`dev.excal.app`, the `identifier` in `hosts/oxreact/oxreact.config.ts`). GNOME pairs windows with launchers by that name. If you change the identifier, rename this file to match, or the dock shows a generic icon.
- `excal-mime.xml` defines `application/vnd.excalidraw+json` locally because `shared-mime-info` ships no system MIME type for `*.excalidraw`.
