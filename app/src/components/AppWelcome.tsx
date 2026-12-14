import { useI18n, WelcomeScreen } from "@excalidraw/excalidraw";
import { getFileShortcutLabels } from "../input/shortcuts";
import { newBoardIcon, openIcon } from "./menuIcons";

export interface AppWelcomeProps {
  readonly onNew: () => void;
  readonly onOpen: () => void;
  readonly isMac?: boolean;
}

export function AppWelcome({ onNew, onOpen, isMac }: AppWelcomeProps) {
  const { t } = useI18n();
  const shortcuts = getFileShortcutLabels(isMac);

  return (
    <WelcomeScreen>
      <WelcomeScreen.Hints.MenuHint />
      <WelcomeScreen.Hints.ToolbarHint />
      <WelcomeScreen.Hints.HelpHint />
      <WelcomeScreen.Center>
        <WelcomeScreen.Center.Logo />
        <WelcomeScreen.Center.Heading>
          {t("welcomeScreen.defaults.center_heading")}
        </WelcomeScreen.Center.Heading>
        <WelcomeScreen.Center.Menu>
          <WelcomeScreen.Center.MenuItem
            icon={newBoardIcon}
            shortcut={shortcuts.newBoard}
            onSelect={onNew}
            data-testid="excal-welcome-new"
          >
            New board
          </WelcomeScreen.Center.MenuItem>
          <WelcomeScreen.Center.MenuItem
            icon={openIcon}
            shortcut={shortcuts.open}
            onSelect={onOpen}
            data-testid="excal-welcome-open"
          >
            Open…
          </WelcomeScreen.Center.MenuItem>
          <WelcomeScreen.Center.MenuItemHelp />
        </WelcomeScreen.Center.Menu>
      </WelcomeScreen.Center>
    </WelcomeScreen>
  );
}
