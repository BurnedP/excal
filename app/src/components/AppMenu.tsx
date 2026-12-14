import { MainMenu } from "@excalidraw/excalidraw";
import type { ShortcutHandlers } from "../hooks/useShortcuts";
import { getFileShortcutLabels } from "../input/shortcuts";
import { newBoardIcon, openIcon, saveAsIcon, saveIcon } from "./menuIcons";

export interface AppMenuProps {
  readonly actions: ShortcutHandlers;
  readonly isMac?: boolean;
}

export function AppMenu({ actions, isMac }: AppMenuProps) {
  const shortcuts = getFileShortcutLabels(isMac);

  return (
    <MainMenu>
      <MainMenu.Item
        icon={newBoardIcon}
        shortcut={shortcuts.newBoard}
        onSelect={actions.onNew}
        data-testid="excal-menu-new"
      >
        New board
      </MainMenu.Item>
      <MainMenu.Item
        icon={openIcon}
        shortcut={shortcuts.open}
        onSelect={actions.onOpen}
        data-testid="excal-menu-open"
      >
        Open…
      </MainMenu.Item>
      <MainMenu.Item
        icon={saveIcon}
        shortcut={shortcuts.save}
        onSelect={actions.onSave}
        data-testid="excal-menu-save"
      >
        Save
      </MainMenu.Item>
      <MainMenu.Item
        icon={saveAsIcon}
        shortcut={shortcuts.saveAs}
        onSelect={actions.onSaveAs}
        data-testid="excal-menu-save-as"
      >
        Save as…
      </MainMenu.Item>
      <MainMenu.Separator />
      <MainMenu.DefaultItems.SaveAsImage />
      <MainMenu.DefaultItems.SearchMenu />
      <MainMenu.DefaultItems.Help />
      <MainMenu.DefaultItems.ClearCanvas />
      <MainMenu.Separator />
      <MainMenu.DefaultItems.ToggleTheme allowSystemTheme={false} />
      <MainMenu.DefaultItems.ChangeCanvasBackground />
    </MainMenu>
  );
}
