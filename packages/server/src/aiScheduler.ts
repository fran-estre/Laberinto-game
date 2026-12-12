import type { Position } from "@laberinto/engine";
import type { AiStepResult, RoomManager } from "./roomManager.js";

export interface AiSchedulerDelays {
  /** Pausa base antes de cada paso de la IA. */
  baseMs: number;
  /** Respaldo: pausa extra por casilla tras un movimiento cuando el resultado no trae la ruta. */
  perStepMs: number;
  /** Pausa tras una inserción, para dejar terminar su animación en el cliente. Por defecto, `baseMs`. */
  afterInsertMs?: number;
}

/**
 * Tiempos de la animación de ficha del cliente. Deben coincidir con `TOKEN_STEP_GAP` (50 ms) y
 * `TOKEN_STEP_DURATION` (500 ms) de packages/client/src/App.tsx: un paso normal dura
 * hueco + duración; uno que da la vuelta por el borde sale del tablero, se reubica (+40 ms)
 * y vuelve a entrar (otra duración), es decir, 540 ms más.
 */
export interface MoveAnimationTiming {
  stepMs: number;
  wrapExtraMs: number;
  marginMs: number;
}

export const DEFAULT_MOVE_ANIMATION_TIMING: MoveAnimationTiming = { stepMs: 550, wrapExtraMs: 540, marginMs: 300 };

/** Duración estimada de la animación del cliente para `route` (origen incluido), con margen. */
export function moveAnimationMs(route: readonly Position[], timing: MoveAnimationTiming = DEFAULT_MOVE_ANIMATION_TIMING): number {
  let total = timing.marginMs;
  for (let index = 1; index < route.length; index++) {
    const from = route[index - 1]!;
    const to = route[index]!;
    // Entre casillas vecinas |Δ| ≤ 1; un salto mayor solo ocurre al cruzar el borde (tablero toroidal).
    const wraps = Math.abs(from.row - to.row) > 1 || Math.abs(from.col - to.col) > 1;
    total += timing.stepMs + (wraps ? timing.wrapExtraMs : 0);
  }
  return total;
}

/** Reintentos consecutivos por sala cuando fallan `aiStep` y `aiFallback`; se reinicia tras un paso con éxito. */
export const MAX_AI_FAILURE_RETRIES = 3;

export interface AiSchedulerOptions<Timer> {
  manager: Pick<RoomManager, "activeAiId" | "aiStep" | "aiFallback">;
  onStep: (code: string, result: AiStepResult) => void;
  delays: AiSchedulerDelays;
  setTimer: (callback: () => void, ms: number) => Timer;
  clearTimer: (timer: Timer) => void;
}

export interface AiScheduler {
  /**
   * Programa el siguiente paso de la IA si le toca jugar; no duplica temporizadores pendientes.
   * `initialDelayMs` (por defecto `delays.baseMs`) permite esperar, p. ej., a la animación de un humano.
   */
  schedule(code: string, initialDelayMs?: number): void;
  cancel(code: string): void;
}

export function createAiScheduler<Timer>({ manager, onStep, delays, setTimer, clearTimer }: AiSchedulerOptions<Timer>): AiScheduler {
  const timers = new Map<string, Timer>();
  const failures = new Map<string, number>();

  const delayAfter = (result: AiStepResult | undefined) => {
    if (result?.kind === "move") return result.route ? moveAnimationMs(result.route) : delays.baseMs + delays.perStepMs * result.routeLength;
    if (result?.kind === "insert") return delays.afterInsertMs ?? delays.baseMs;
    return delays.baseMs;
  };

  const activeAi = (code: string) => { try { return manager.activeAiId(code); } catch { return undefined; } };

  const queue = (code: string, ms: number) => {
    if (timers.has(code) || !activeAi(code)) return;
    timers.set(code, setTimer(() => { timers.delete(code); run(code); }, ms));
  };

  const run = (code: string) => {
    if (!activeAi(code)) return;
    let result: AiStepResult | undefined;
    try {
      result = manager.aiStep(code);
    } catch (error) {
      console.error(`AI step failed in room ${code}`, error);
      try {
        result = manager.aiFallback(code);
      } catch (fallbackError) {
        console.error(`AI fallback failed in room ${code}`, fallbackError);
        const attempts = (failures.get(code) ?? 0) + 1;
        if (attempts > MAX_AI_FAILURE_RETRIES) {
          failures.delete(code);
          console.error(`AI gave up in room ${code} after ${MAX_AI_FAILURE_RETRIES} retries`);
          return;
        }
        failures.set(code, attempts);
        queue(code, delays.baseMs);
        return;
      }
    }
    failures.delete(code);
    if (result) { try { onStep(code, result); } catch (error) { console.error(`AI step notification failed in room ${code}`, error); } }
    queue(code, delayAfter(result));
  };

  return {
    schedule: (code, initialDelayMs) => queue(code, initialDelayMs ?? delays.baseMs),
    cancel: (code) => { const timer = timers.get(code); if (timer !== undefined) clearTimer(timer); timers.delete(code); failures.delete(code); }
  };
}
