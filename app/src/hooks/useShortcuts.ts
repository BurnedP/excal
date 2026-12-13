import { useEffect } from "react";

export interface ShortcutHandlers {
  readonly onSave: () => void;
  readonly onSaveAs: () => void;
  readonly onOpen: () => void;
  readonly onNew: () => void;
}

export function useShortcuts(handlers: ShortcutHandlers): void {
  const { onSave, onSaveAs, onOpen, onNew } = handlers;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = (event.ctrlKey || event.metaKey) && !event.altKey;
      if (!mod) return;

      const key = event.key.toLowerCase();
      if (key === "s") {
        event.preventDefault();
        event.stopPropagation();
        if (event.shiftKey) {
          onSaveAs();
        } else {
          onSave();
        }
      } else if (key === "o" && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        onOpen();
      } else if (key === "n" && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        onNew();
      }
    };

    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
    };
  }, [onSave, onSaveAs, onOpen, onNew]);
}
