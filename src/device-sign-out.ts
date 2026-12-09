export async function signOutOfDevice(
  disconnectReminders: (signal: AbortSignal) => Promise<void>,
  endSession: () => Promise<void>,
  cleanupTimeoutMs = 1500,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cleanupTimeoutMs);
  const deadline = new Promise<void>((resolve) => {
    controller.signal.addEventListener('abort', () => resolve(), { once: true });
  });
  try {
    await Promise.race([disconnectReminders(controller.signal), deadline]);
  } catch {
    // Device cleanup can be retried the next time the member signs in.
  } finally {
    clearTimeout(timer);
  }
  await endSession();
}
