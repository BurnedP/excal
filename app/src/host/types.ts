export interface FileDoc {
  path: string;      // absolute path
  contents: string;  // raw file text
  hash: string;      // lowercase hex sha256 of contents (UTF-8 bytes)
  mtimeMs: number;
}

export type HostErrorKind = "NotFound" | "Invalid" | "Conflict" | "Io";
export class HostError extends Error {
  kind: HostErrorKind;
  disk?: FileDoc;    // set when kind === "Conflict": what is on disk now

  constructor(kind: HostErrorKind, message: string, disk?: FileDoc) {
    super(message);
    this.name = "HostError";
    this.kind = kind;
    if (disk !== undefined) {
      this.disk = disk;
    }
    Object.setPrototypeOf(this, HostError.prototype);
  }
}

export interface Host {
  readonly name: "oxreact" | "tauri" | "web";
  initialPath(): Promise<string | null>;              // file given on the command line, absolute
  open(path: string): Promise<FileDoc>;               // throws HostError
  save(path: string, contents: string, expectedHash: string | null): Promise<FileDoc>;
      // expectedHash = hash we last loaded/saved. If disk hash differs -> HostError Conflict (with disk).
      // null = no check (new file / save as / user chose "keep mine").
  watch(path: string, onChange: (doc: FileDoc) => void): Promise<() => void>;
      // fires after the file content changes on disk (debounced ~150 ms), including atomic
      // replace (write temp + rename), which is how Claude, git and most editors write.
  pickOpenPath(): Promise<string | null>;
  pickSavePath(suggestedName: string): Promise<string | null>;
  setTitle(title: string): void;
  openWindow(path: string | null): Promise<void>;     // new independent window for path (or empty)
  scratchPath(): Promise<string>;
      // a new unique absolute path for an untitled drawing, in the app's data dir
      // (~/.local/share/excal/scratch/untitled-YYYYMMDD-HHMMSS.excalidraw). The file is not created.
  onCloseRequested(handler: () => Promise<void>): () => void;
      // the host calls handler when the user closes the window and waits for it (at most 3 s)
      // before closing. The app flushes any pending save there. Returns an unsubscribe function.
}
