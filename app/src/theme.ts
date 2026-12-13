export type ThemeMode = "light" | "dark";

const THEME_STORAGE_KEY = "excal:theme";

export function loadSavedTheme(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark") {
      return stored;
    }
  } catch {
    // Ignore storage access errors and fall back to dark theme.
  }
  return "dark";
}

export function saveTheme(theme: ThemeMode): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage quota / private browsing errors.
  }
}
