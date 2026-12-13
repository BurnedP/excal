export const CLOSE_VETO_RETRY_MS = 100;
export const CLOSE_VETO_FAILED_MESSAGE =
  "Window may close in 10 s: could not cancel the close";

export async function sendCloseVetoWithRetry(
  invokeVeto: () => Promise<unknown>,
  onFailure: (message: string, error: unknown) => void,
): Promise<void> {
  try {
    await invokeVeto();
    return;
  } catch {
    // Retry once after CLOSE_VETO_RETRY_MS.
  }

  await new Promise<void>((resolve) => {
    setTimeout(resolve, CLOSE_VETO_RETRY_MS);
  });

  try {
    await invokeVeto();
  } catch (err) {
    console.error(CLOSE_VETO_FAILED_MESSAGE, err);
    onFailure(CLOSE_VETO_FAILED_MESSAGE, err);
  }
}
