// Bench-only stand-in for "@excalidraw/excalidraw" (see vite.bench.config.ts).
// Re-exports the real package and wraps <Excalidraw> to
//  - print "EXCAL onchange-scene {ms, elements}" on the first onChange that
//    carries elements (the startup measure the spike and Tauri used), and
//  - expose the imperative API as window.__excalBench for test-control.
// Prints counts and timings only, never file contents.
import { Excalidraw as RealExcalidraw } from "@excalidraw/excalidraw";
import type { ComponentProps } from "react";

export * from "@excalidraw/excalidraw";

type Props = ComponentProps<typeof RealExcalidraw>;

interface BenchHandle {
  api: unknown;
  changes: number;
}

const START = performance.now();
let reported = false;

function handle(): BenchHandle {
  const w = window as unknown as { __excalBench?: BenchHandle };
  w.__excalBench ??= { api: null, changes: 0 };
  return w.__excalBench;
}

export function Excalidraw(props: Props) {
  const onChange: Props["onChange"] = (elements, appState, files) => {
    handle().changes += 1;
    if (!reported && elements.length > 0) {
      reported = true;
      console.log(`EXCAL onchange-scene ${JSON.stringify({ ms: Math.round(performance.now() - START), elements: elements.length })}`);
    }
    props.onChange?.(elements, appState, files);
  };
  const onExcalidrawAPI: Props["onExcalidrawAPI"] = (api) => {
    handle().api = api;
    props.onExcalidrawAPI?.(api);
  };
  return <RealExcalidraw {...props} onChange={onChange} onExcalidrawAPI={onExcalidrawAPI} />;
}
