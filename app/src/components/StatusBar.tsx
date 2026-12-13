import type { DocErrorKind, DocStatus } from "../state/doc";

export interface StatusBarProps {
  readonly status: DocStatus;
  readonly error: string | null;
  readonly errorKind: DocErrorKind | null;
  readonly onLoadFromDisk: () => void;
  readonly onKeepMine: () => void;
  readonly onRetry: () => void;
  readonly onSaveHereAgain: () => void;
  readonly onSaveAs: () => void;
  readonly onDiscardAndClose: () => void;
}

export function StatusBar({
  status,
  error,
  errorKind,
  onLoadFromDisk,
  onKeepMine,
  onRetry,
  onSaveHereAgain,
  onSaveAs,
  onDiscardAndClose,
}: StatusBarProps) {
  if (errorKind === "CloseFailed" && error !== null) {
    return (
      <div className="excal-bar excal-bar--error" role="alert">
        <span className="excal-bar__message">{error}</span>
        <div className="excal-bar__actions">
          <button
            type="button"
            className="excal-bar__button excal-bar__button--primary"
            onClick={onSaveAs}
          >
            Save as…
          </button>
          <button
            type="button"
            className="excal-bar__button"
            onClick={onDiscardAndClose}
          >
            Discard and close
          </button>
        </div>
      </div>
    );
  }

  if (status === "conflict") {
    return (
      <div className="excal-bar excal-bar--conflict" role="alert">
        <span className="excal-bar__message">
          {error ?? "This file changed on disk."}
        </span>
        <div className="excal-bar__actions">
          <button
            type="button"
            className="excal-bar__button excal-bar__button--primary"
            onClick={onLoadFromDisk}
          >
            Load from disk
          </button>
          <button
            type="button"
            className="excal-bar__button"
            onClick={onKeepMine}
          >
            Keep mine
          </button>
        </div>
      </div>
    );
  }

  if (errorKind === "NotFound") {
    return (
      <div className="excal-bar excal-bar--error" role="alert">
        <span className="excal-bar__message">
          {error ?? "This file was moved or deleted."}
        </span>
        <div className="excal-bar__actions">
          <button
            type="button"
            className="excal-bar__button excal-bar__button--primary"
            onClick={onSaveHereAgain}
          >
            Save here again
          </button>
          <button
            type="button"
            className="excal-bar__button"
            onClick={onSaveAs}
          >
            Save as…
          </button>
        </div>
      </div>
    );
  }

  if (error !== null) {
    return (
      <div className="excal-bar excal-bar--error" role="alert">
        <span className="excal-bar__message">{error}</span>
        <div className="excal-bar__actions">
          <button
            type="button"
            className="excal-bar__button excal-bar__button--primary"
            onClick={onRetry}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return null;
}
