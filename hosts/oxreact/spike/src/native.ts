// Thin typed bridge to the Oxreact native API. Absent in a normal browser.

export interface FileDoc {
  path: string;
  contents: string;
  hash: string;
  mtimeMs: number;
}

export interface Activation {
  id: string;
  source: "initial" | "secondLaunch" | "desktop";
  cwd: string | null;
  argv: string[];
  targets: ({ kind: "file"; path: string } | { kind: "url"; url: string })[];
}

interface NativeApi {
  modules: string[];
  invoke<T>(module: string, command: string, args?: Record<string, unknown>): Promise<T>;
  listen<T>(event: string, callback: (payload: T) => void): () => void;
  window: { setTitle(title: string): void; close(): void };
  activation?: { getInitial(): Promise<Activation>; onOpen(cb: (a: Activation) => void): () => void };
  singleInstance?: { onSecondLaunch(cb: (a: Activation) => void): () => void };
}

export const native: NativeApi | undefined = (globalThis as Record<symbol, unknown>)[
  Symbol.for("oxreact.native")
] as NativeApi | undefined;

export function excal<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!native) return Promise.reject(new Error("no oxreact native API"));
  return native.invoke<T>("excal", command, args);
}

export function log(tag: string, data: unknown): void {
  // One line per event, easy to grep from the harness.
  console.log(`EXCAL ${tag} ${JSON.stringify(data)}`);
}
