/** Bloqueo inmediato de la solicitud y de todas las animaciones de fichas en curso. */
export function createTokenMovementGuard(onChange: (blocked: boolean) => void) {
  let pendingPlayer: string | undefined;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const isBlocked = () => pendingPlayer !== undefined || timers.size > 0;
  const notify = () => onChange(isBlocked());

  const finish = (playerId: string) => {
    const timer = timers.get(playerId);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(playerId);
    if (pendingPlayer === playerId) pendingPlayer = undefined;
    notify();
  };

  return {
    isBlocked,
    isAnimating: (playerId: string) => timers.has(playerId),
    request(playerId: string): boolean {
      if (isBlocked()) return false;
      pendingPlayer = playerId;
      notify();
      return true;
    },
    start(playerId: string, duration: number) {
      const previousTimer = timers.get(playerId);
      if (previousTimer !== undefined) clearTimeout(previousTimer);
      if (pendingPlayer === playerId) pendingPlayer = undefined;
      timers.set(playerId, setTimeout(() => finish(playerId), duration));
      notify();
    },
    finish,
    rejectRequest() {
      pendingPlayer = undefined;
      notify();
    },
    reset() {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      pendingPlayer = undefined;
      notify();
    },
  };
}
