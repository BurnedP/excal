import { useMemo } from "react";
import { Excalidraw } from "@excalidraw/excalidraw";
import type { UIOptions } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import { AppMenu } from "./components/AppMenu";
import { AppWelcome } from "./components/AppWelcome";
import { StatusBar } from "./components/StatusBar";
import { useExcalDoc } from "./hooks/useExcalDoc";
import { useShortcuts, type ShortcutHandlers } from "./hooks/useShortcuts";
import "./App.css";

export const EXCALIDRAW_UI_OPTIONS: Partial<UIOptions> = {
  canvasActions: {
    loadScene: false,
    saveToActiveFile: false,
    export: { saveFileToDisk: false },
    saveAsImage: true,
    toggleTheme: true,
    changeViewBackgroundColor: true,
    clearCanvas: true,
  },
};

export function App() {
  const {
    booted,
    initialData,
    docState,
    activeError,
    setApi,
    handleExcalidrawChange,
    handleSave,
    handleSaveAs,
    handleSaveHereAgain,
    handleOpenWindow,
    handleNewWindow,
    handleLoadFromDisk,
    handleKeepMine,
    handleRetry,
    handleDiscardAndClose,
  } = useExcalDoc();

  const fileActions = useMemo<ShortcutHandlers>(
    () => ({
      onSave: () => void handleSave(),
      onSaveAs: () => void handleSaveAs(),
      onOpen: () => void handleOpenWindow(),
      onNew: () => void handleNewWindow(),
    }),
    [handleSave, handleSaveAs, handleOpenWindow, handleNewWindow],
  );

  useShortcuts(fileActions);

  return (
    <div className="excal-shell">
      <StatusBar
        status={docState.status}
        error={activeError}
        errorKind={docState.errorKind}
        onLoadFromDisk={handleLoadFromDisk}
        onKeepMine={handleKeepMine}
        onRetry={handleRetry}
        onSaveHereAgain={() => void handleSaveHereAgain()}
        onSaveAs={fileActions.onSaveAs}
        onDiscardAndClose={handleDiscardAndClose}
      />
      <div className="excal-canvas">
        {booted && initialData !== null && (
          <Excalidraw
            initialData={initialData}
            onExcalidrawAPI={setApi}
            onChange={handleExcalidrawChange}
            UIOptions={EXCALIDRAW_UI_OPTIONS}
            handleKeyboardGlobally
            autoFocus
          >
            <AppMenu actions={fileActions} />
            <AppWelcome
              onNew={fileActions.onNew}
              onOpen={fileActions.onOpen}
            />
          </Excalidraw>
        )}
      </div>
    </div>
  );
}

export default App;
