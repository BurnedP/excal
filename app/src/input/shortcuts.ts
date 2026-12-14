export interface NavigatorPlatformLike {
  readonly userAgentData?: { readonly platform?: string };
  readonly platform?: string;
  readonly userAgent?: string;
}

export interface ShortcutSpec {
  readonly key: string;
  readonly shift?: boolean;
}

export interface FileShortcutLabels {
  readonly newBoard: string;
  readonly open: string;
  readonly save: string;
  readonly saveAs: string;
}

const MAC_PLATFORM_RE = /mac/i;
const MAC_UA_RE = /macintosh|mac os x/i;

function defaultNavigator(): NavigatorPlatformLike | null {
  return (
    (globalThis as { navigator?: NavigatorPlatformLike }).navigator ?? null
  );
}

export function isMacPlatform(
  nav: NavigatorPlatformLike | null = defaultNavigator(),
): boolean {
  if (!nav) {
    return false;
  }

  const uadPlatform = nav.userAgentData?.platform;
  if (uadPlatform) {
    return MAC_PLATFORM_RE.test(uadPlatform);
  }

  if (nav.platform) {
    return MAC_PLATFORM_RE.test(nav.platform);
  }

  if (nav.userAgent) {
    return MAC_UA_RE.test(nav.userAgent);
  }

  return false;
}

export function formatShortcut(spec: ShortcutSpec, isMac: boolean): string {
  const key = spec.key.toUpperCase();
  if (isMac) {
    return spec.shift ? `⇧⌘${key}` : `⌘${key}`;
  }
  return spec.shift ? `Ctrl+Shift+${key}` : `Ctrl+${key}`;
}

export function getFileShortcutLabels(
  isMac: boolean = isMacPlatform(),
): FileShortcutLabels {
  return {
    newBoard: formatShortcut({ key: "n" }, isMac),
    open: formatShortcut({ key: "o" }, isMac),
    save: formatShortcut({ key: "s" }, isMac),
    saveAs: formatShortcut({ key: "s", shift: true }, isMac),
  };
}
