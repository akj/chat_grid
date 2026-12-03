type MicrophoneCaptureDeps = {
  isRunning: () => boolean;
  isVoiceConfigured: () => boolean;
  isVoiceSendAllowed: () => boolean;
  hasCapture: () => boolean;
  preferredInputDeviceId: () => string;
  checkPermission: () => Promise<boolean>;
  startCapture: (deviceId: string) => Promise<void>;
  stopCapture: () => void;
  onPermissionRequired: () => void;
  onFailure: (error: unknown) => void;
};

/** Coordinates automatic voice capture with explicit local microphone tools. */
export function createMicrophoneCapture(deps: MicrophoneCaptureDeps) {
  let generation = 0;
  let pending: { generation: number; promise: Promise<boolean> } | null = null;

  function canCapture(explicit = false): boolean {
    return deps.isRunning() ? deps.isVoiceSendAllowed() : explicit;
  }

  async function ensureCapture(explicit = false, deviceId = deps.preferredInputDeviceId()): Promise<boolean> {
    if (!canCapture(explicit)) return false;
    if (deps.hasCapture()) return true;
    const current = generation;
    if (pending) {
      if (pending.generation === current) return pending.promise;
      await pending.promise;
      return current === generation && ensureCapture(explicit, deviceId);
    }

    const promise = (async () => {
      const permitted = await deps.checkPermission();
      if (current !== generation || !canCapture(explicit)) return false;
      if (!permitted) {
        deps.onPermissionRequired();
        return false;
      }
      try {
        await deps.startCapture(deviceId);
      } catch (error) {
        if (current === generation && canCapture(explicit)) deps.onFailure(error);
        return false;
      }
      if (current !== generation || !canCapture(explicit)) {
        deps.stopCapture();
        return false;
      }
      return deps.hasCapture();
    })();
    pending = { generation: current, promise };
    try {
      return await promise;
    } finally {
      if (pending?.promise === promise) pending = null;
    }
  }

  function stop(): void {
    generation += 1;
    deps.stopCapture();
  }

  return {
    /** Start capture only for an authorized sender on a grid with voice enabled. */
    onWelcome(): Promise<boolean> {
      if (deps.isRunning() && deps.isVoiceConfigured() && deps.isVoiceSendAllowed()) return ensureCapture();
      if (pending || deps.hasCapture()) stop();
      return Promise.resolve(false);
    },
    /** Start or stop capture when the current voice.send grant changes. */
    onVoicePermissionChange(wasAllowed: boolean, isAllowed: boolean): void {
      if (wasAllowed && !isAllowed) {
        stop();
      } else if (!wasAllowed && isAllowed && deps.isVoiceConfigured()) {
        void ensureCapture();
      }
    },
    /** Explicit calibration, gain preview, or loopback may capture without LiveKit. */
    ensureForLocalUse(): Promise<boolean> {
      return ensureCapture(true);
    },
    /** Explicit input-device selection replaces capture after any prior request settles. */
    async selectInputDevice(deviceId: string): Promise<boolean> {
      if (!canCapture(true)) return false;
      stop();
      return ensureCapture(true, deviceId);
    },
    stop,
  };
}
