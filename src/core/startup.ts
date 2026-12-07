/**
 * Runs the startup `work`, then `ready` — also when the work fails, which is logged.
 * The desktop host keeps the window hidden, and holds files opened from the OS, until
 * the renderer says it is ready; a failed startup step must not leave it hidden.
 */
export async function readyAfter(work: () => Promise<void>, ready: () => void): Promise<void> {
  try {
    await work();
  } catch (error) {
    console.error("Startup failed", error);
  } finally {
    ready();
  }
}
