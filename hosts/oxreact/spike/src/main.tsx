import "./asset-path";
import "@excalidraw/excalidraw/index.css";
import { createRoot } from "react-dom/client";
import { App } from "./App";

// No StrictMode: the spike measures one mount, and double effects would
// register the file watcher twice.
createRoot(document.getElementById("root")!).render(<App />);
