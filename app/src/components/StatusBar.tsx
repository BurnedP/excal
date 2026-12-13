import type { DocStatus } from "../state/doc";

export interface StatusBarProps {
  readonly status: DocStatus;
  readonly error: string | null;
  readonly onLoadFromDisk: () => void;
  readonly onKeepMine: () => void;
  readonly onRetry: () => void;
}

export function StatusBar({
  status,
  error,
  onLoadFromDisk,
  onKeepMine,
  onRetry,
}: StatusBarProps) {
  if (status === "conflict") {
    return (
      <div className="excal-bar excal-bar--conflict" role="alert">
        <span className="excal-bar__message">This file changed on disk.</span>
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
