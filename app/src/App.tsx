import { Excalidraw } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { StatusBar } from "./components/StatusBar";
import { useExcalDoc } from "./hooks/useExcalDoc";
import { useShortcuts } from "./hooks/useShortcuts";
import "./App.css";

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
    handleOpenWindow,
    handleNewWindow,
    handleLoadFromDisk,
    handleKeepMine,
    handleRetry,
  } = useExcalDoc();

  useShortcuts({
    onSave: () => void handleSave(),
    onSaveAs: () => void handleSaveAs(),
    onOpen: () => void handleOpenWindow(),
    onNew: () => void handleNewWindow(),
  });

  return (
    <div className="excal-shell">
      <StatusBar
        status={docState.status}
        error={activeError}
        onLoadFromDisk={handleLoadFromDisk}
        onKeepMine={handleKeepMine}
        onRetry={handleRetry}
      />
      <div className="excal-canvas">
        {booted && initialData !== null && (
          <Excalidraw
            initialData={initialData}
            onExcalidrawAPI={setApi}
            onChange={handleExcalidrawChange}
            handleKeyboardGlobally
            autoFocus
          />
        )}
      </div>
    </div>
  );
}

export default App;
