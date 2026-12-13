// Load and save one .excalidraw file through the native module.
import { loadFromBlob, serializeAsJSON } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { excal, native, type FileDoc } from "./native";

export type Scene = Awaited<ReturnType<typeof loadFromBlob>>;

export async function initialPath(): Promise<string | null> {
  const fromUrl = new URLSearchParams(location.search).get("path");
  if (fromUrl) return fromUrl;
  const launch = await native?.activation?.getInitial();
  const file = launch?.targets.find((t) => t.kind === "file");
  return file && file.kind === "file" ? file.path : null;
}

export async function parseScene(contents: string): Promise<Scene> {
  const blob = new Blob([contents], { type: "application/json" });
  return loadFromBlob(blob, null, null);
}

export async function openDoc(path: string): Promise<{ doc: FileDoc; scene: Scene }> {
  const doc = await excal<FileDoc>("open", { path });
  return { doc, scene: await parseScene(doc.contents) };
}

export function serialize(api: ExcalidrawImperativeAPI): string {
  return serializeAsJSON(api.getSceneElements(), api.getAppState(), api.getFiles(), "local");
}

export function saveDoc(path: string, contents: string, expectedHash: string | null): Promise<FileDoc> {
  return excal<FileDoc>("save", { path, contents, expectedHash });
}

export function baseName(path: string | null): string {
  return path ? path.split("/").pop() ?? path : "Untitled";
}
