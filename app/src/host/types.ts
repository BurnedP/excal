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
  watch(path: string, knownHash: string | null, onChange: (doc: FileDoc) => void): Promise<() => void>;
      // knownHash = the hash the app loaded; the watcher reports any disk content that differs
      // from it, including a write that landed between open() and watch().
      // fires after the file content changes on disk (debounced ~150 ms), including atomic
      // replace (write temp + rename), which is how Claude, git and most editors write.
  pickOpenPath(): Promise<string | null>;
  pickSavePath(suggestedName: string): Promise<string | null>;
  setTitle(title: string): void;
  openWindow(path: string | null): Promise<void>;     // new independent window for path (or empty)
  scratchPath(): Promise<string>;
      // a new unique absolute path for an untitled drawing, in the app's data dir
      // (~/.local/share/excal/scratch/untitled-YYYYMMDD-HHMMSS.excalidraw). The file is not created.
  onCloseRequested(
    handler: () => Promise<boolean>,
    onVetoFailed?: (message: string) => void,
  ): () => void;
      // the host calls handler when the user closes the window. true = close now. false = keep
      // the window open (the final save failed; the app shows why and offers Save as / Discard).
      // The host waits up to 10 s; with no answer (hung page) it closes. Returns unsubscribe.
  closeWindow(): Promise<void>;
      // close this window now without asking the app again ("Discard and close").
}
