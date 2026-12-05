/** Announce a request only when the user is still waiting after half a second. */
export function createPendingAnnouncement(status: (message: string) => void) {
  let timeout: ReturnType<typeof setTimeout> | undefined;

  function cancel(): void {
    clearTimeout(timeout);
    timeout = undefined;
  }

  function start(message: string, stillPending: () => boolean): void {
    cancel();
    timeout = setTimeout(() => {
      timeout = undefined;
      if (stillPending()) status(message);
    }, 500);
  }

  return { start, cancel };
}
