import { afterEach, describe, expect, it, vi } from "vitest";
import { seededRandom } from "@laberinto/engine";
import { createAiScheduler, DEFAULT_MOVE_ANIMATION_TIMING, MAX_AI_FAILURE_RETRIES, moveAnimationMs } from "./aiScheduler.js";
import { RoomManager, type AiStepResult } from "./roomManager.js";

interface FakeTimer { id: number; callback: () => void; ms: number; cleared: boolean }

/** Temporizadores manuales: nada se ejecuta hasta llamar a `runNext`. */
function fakeTimers() {
  const timers: FakeTimer[] = [];
  let nextId = 1;
  const pending = () => timers.filter((timer) => !timer.cleared);
  return {
    timers,
    pending,
    setTimer: (callback: () => void, ms: number) => { const timer = { id: nextId++, callback, ms, cleared: false }; timers.push(timer); return timer; },
    clearTimer: (timer: FakeTimer) => { timer.cleared = true; },
    runNext() {
      const timer = pending()[0];
      if (!timer) return undefined;
      timer.cleared = true;
      timer.callback();
      return timer;
    }
  };
}

const DELAYS = { baseMs: 100, perStepMs: 10, afterInsertMs: 300 };

/** Gestor falso: responde con los resultados indicados mientras la IA siga activa. */
function scriptedManager(results: Array<AiStepResult | Error>, options: { fallback?: AiStepResult | Error } = {}) {
  let active = true;
  const manager = {
    activeAiId: vi.fn((_code: string) => active ? "ai" : undefined),
    aiStep: vi.fn((_code: string): AiStepResult | undefined => {
      const next = results.shift();
      if (next instanceof Error) throw next;
      if (!next) active = false;
      return next;
    }),
    aiFallback: vi.fn((_code: string): AiStepResult | undefined => {
      if (options.fallback instanceof Error) throw options.fallback;
      return options.fallback;
    })
  };
  return { manager, stop: () => { active = false; } };
}

const insertResult: AiStepResult = { kind: "insert", playerId: "ai", states: [] };
const endResult: AiStepResult = { kind: "end", playerId: "ai", states: [] };
const moveResult = (routeLength: number): Extract<AiStepResult, { kind: "move" }> => ({ kind: "move", playerId: "ai", states: [], collected: false, routeLength });

afterEach(() => { vi.restoreAllMocks(); });

describe("createAiScheduler", () => {
  it("solo programa en turno de la IA y no duplica temporizadores", () => {
    const manager = new RoomManager(seededRandom(1));
    const host = manager.createRoom("Ana");
    const code = host.room.code;
    manager.addAi(code, host.playerId, "normal");
    const clock = fakeTimers();
    const onStep = vi.fn();
    const scheduler = createAiScheduler({ manager, onStep, delays: DELAYS, ...clock });

    scheduler.schedule(code); // Antes de iniciar.
    manager.start(code, host.playerId);
    scheduler.schedule(code); // Turno humano.
    scheduler.schedule("NOEXISTE"); // Sala inexistente: no lanza.
    expect(clock.timers).toHaveLength(0);

    manager.doInsert(code, host.playerId, { axis: "row", index: 3, from: "left" });
    manager.endTurn(code, host.playerId);
    scheduler.schedule(code);
    scheduler.schedule(code);
    expect(clock.pending()).toHaveLength(1);
    expect(clock.pending()[0]!.ms).toBe(DELAYS.baseMs);
    expect(onStep).not.toHaveBeenCalled();
  });

  it("encadena los pasos de la IA hasta que vuelve el turno humano", () => {
    const manager = new RoomManager(seededRandom(2));
    const host = manager.createRoom("Ana");
    const code = host.room.code;
    manager.addAi(code, host.playerId, "normal");
    manager.start(code, host.playerId);
    manager.doInsert(code, host.playerId, { axis: "column", index: 5, from: "top" });
    manager.endTurn(code, host.playerId);
    const clock = fakeTimers();
    const steps: AiStepResult[] = [];
    const scheduler = createAiScheduler({ manager, onStep: (stepCode, result) => { expect(stepCode).toBe(code); steps.push(result); }, delays: DELAYS, ...clock });

    scheduler.schedule(code);
    expect(clock.runNext()!.ms).toBe(DELAYS.baseMs);
    expect(steps.map((step) => step.kind)).toEqual(["insert"]);
    // Tras la inserción se espera su animación.
    expect(clock.pending()).toHaveLength(1);
    expect(clock.pending()[0]!.ms).toBe(DELAYS.afterInsertMs);
    clock.runNext();
    expect(steps).toHaveLength(2);
    expect(["move", "end"]).toContain(steps[1]!.kind);
    // La IA no recogió nada salvo que lo indique; en cualquier caso, si el turno es humano no se programa más.
    while (manager.activeAiId(code)) clock.runNext();
    expect(clock.pending()).toHaveLength(0);
    expect(manager.getRoomState(code).players[0]!.id).toBe(host.playerId);
    expect(manager.aiStep(code)).toBeUndefined();
  });

  it("usa afterInsertMs tras insertar y baseMs si no se indica", () => {
    for (const [delays, expected] of [[DELAYS, 300], [{ baseMs: 100, perStepMs: 10 }, 100]] as const) {
      const { manager } = scriptedManager([insertResult, endResult]);
      const clock = fakeTimers();
      const scheduler = createAiScheduler({ manager, onStep: () => {}, delays, ...clock });
      scheduler.schedule("ROOM");
      clock.runNext();
      expect(clock.pending().map((timer) => timer.ms)).toEqual([expected]);
    }
  });

  it("tras un movimiento espera más cuanto más larga es la ruta", () => {
    const delayAfterMove = (routeLength: number) => {
      const { manager } = scriptedManager([moveResult(routeLength), endResult]);
      const clock = fakeTimers();
      createAiScheduler({ manager, onStep: () => {}, delays: DELAYS, ...clock }).schedule("ROOM");
      clock.runNext();
      return clock.pending()[0]!.ms;
    };
    expect(delayAfterMove(0)).toBeGreaterThanOrEqual(DELAYS.baseMs);
    expect(delayAfterMove(3)).toBeGreaterThan(delayAfterMove(0));
    expect(delayAfterMove(6)).toBeGreaterThan(delayAfterMove(3));
  });

  it("se detiene cuando la IA deja de estar activa (fin de partida)", () => {
    const scripted = scriptedManager([insertResult, { kind: "move", playerId: "ai", states: [], collected: true, victory: { winnerId: "ai", winnerName: "Computadora 1" }, routeLength: 2 }]);
    const clock = fakeTimers();
    const onStep = vi.fn((_code: string, result: AiStepResult) => { if (result.kind === "move" && result.victory) scripted.stop(); });
    const scheduler = createAiScheduler({ manager: scripted.manager, onStep, delays: DELAYS, ...clock });
    scheduler.schedule("ROOM");
    clock.runNext();
    clock.runNext();
    expect(onStep).toHaveBeenCalledTimes(2);
    expect(clock.pending()).toHaveLength(0);
    scheduler.schedule("ROOM");
    expect(clock.pending()).toHaveLength(0);
  });

  it("no ejecuta el paso si la IA dejó de estar activa antes de que venza el temporizador", () => {
    const scripted = scriptedManager([insertResult]);
    const clock = fakeTimers();
    createAiScheduler({ manager: scripted.manager, onStep: () => {}, delays: DELAYS, ...clock }).schedule("ROOM");
    scripted.stop();
    clock.runNext();
    expect(scripted.manager.aiStep).not.toHaveBeenCalled();
  });

  it("cancel anula el temporizador pendiente y permite volver a programar", () => {
    const { manager } = scriptedManager([insertResult]);
    const clock = fakeTimers();
    const scheduler = createAiScheduler({ manager, onStep: () => {}, delays: DELAYS, ...clock });
    scheduler.schedule("ROOM");
    scheduler.cancel("ROOM");
    expect(clock.pending()).toHaveLength(0);
    expect(clock.timers[0]!.cleared).toBe(true);
    scheduler.cancel("OTRA");
    scheduler.schedule("ROOM");
    expect(clock.pending()).toHaveLength(1);
    expect(manager.aiStep).not.toHaveBeenCalled();
  });

  it("si aiStep lanza, recurre a aiFallback y sigue notificando", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const scripted = scriptedManager([new Error("boom")], { fallback: endResult });
    const clock = fakeTimers();
    const onStep = vi.fn();
    createAiScheduler({ manager: scripted.manager, onStep, delays: DELAYS, ...clock }).schedule("ROOM");
    clock.runNext();
    expect(scripted.manager.aiFallback).toHaveBeenCalledWith("ROOM");
    expect(onStep).toHaveBeenCalledWith("ROOM", endResult);
  });

  it("no lanza si fallan aiStep, aiFallback u onStep", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const scripted = scriptedManager([new Error("boom")], { fallback: new Error("fallback") });
    const clock = fakeTimers();
    createAiScheduler({ manager: scripted.manager, onStep: () => {}, delays: DELAYS, ...clock }).schedule("ROOM");
    expect(() => clock.runNext()).not.toThrow();

    const failingNotify = scriptedManager([insertResult, endResult]);
    const clock2 = fakeTimers();
    createAiScheduler({ manager: failingNotify.manager, onStep: () => { throw new Error("socket"); }, delays: DELAYS, ...clock2 }).schedule("ROOM");
    expect(() => clock2.runNext()).not.toThrow();
    // Aunque falle la notificación, el siguiente paso se programa.
    expect(clock2.pending()).toHaveLength(1);
  });

  it("mantiene temporizadores independientes por sala", () => {
    const { manager } = scriptedManager([insertResult, insertResult]);
    const clock = fakeTimers();
    const scheduler = createAiScheduler({ manager, onStep: () => {}, delays: DELAYS, ...clock });
    scheduler.schedule("A");
    scheduler.schedule("B");
    expect(clock.pending()).toHaveLength(2);
    scheduler.cancel("A");
    expect(clock.pending()).toHaveLength(1);
  });

  it("tras un movimiento con ruta espera lo que dura su animación", () => {
    const route = [{ row: 0, col: 1 }, { row: 0, col: 0 }, { row: 0, col: 8 }, { row: 1, col: 8 }];
    const { manager } = scriptedManager([{ ...moveResult(3), route }, endResult]);
    const clock = fakeTimers();
    createAiScheduler({ manager, onStep: () => {}, delays: DELAYS, ...clock }).schedule("ROOM");
    clock.runNext();
    expect(clock.pending().map((timer) => timer.ms)).toEqual([moveAnimationMs(route)]);
  });

  it("acepta un retardo inicial al programar", () => {
    const { manager } = scriptedManager([insertResult]);
    const clock = fakeTimers();
    createAiScheduler({ manager, onStep: () => {}, delays: DELAYS, ...clock }).schedule("ROOM", 2500);
    expect(clock.pending().map((timer) => timer.ms)).toEqual([2500]);
  });

  it("reintenta un número acotado de veces si fallan aiStep y aiFallback", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const scripted = scriptedManager(Array.from({ length: 10 }, () => new Error("boom")), { fallback: new Error("fallback") });
    const clock = fakeTimers();
    createAiScheduler({ manager: scripted.manager, onStep: () => {}, delays: DELAYS, ...clock }).schedule("ROOM");
    let runs = 0;
    while (clock.runNext()) runs++;
    expect(runs).toBe(MAX_AI_FAILURE_RETRIES + 1);
    expect(scripted.manager.aiStep).toHaveBeenCalledTimes(MAX_AI_FAILURE_RETRIES + 1);
    expect(clock.timers.slice(1).every((timer) => timer.ms === DELAYS.baseMs)).toBe(true);
  });

  it("reinicia el contador de fallos tras un paso con éxito", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failures = (count: number) => Array.from({ length: count }, () => new Error("boom"));
    const script = [...failures(MAX_AI_FAILURE_RETRIES), insertResult, ...failures(MAX_AI_FAILURE_RETRIES), endResult];
    const scripted = scriptedManager(script, { fallback: new Error("fallback") });
    const clock = fakeTimers();
    const onStep = vi.fn();
    createAiScheduler({ manager: scripted.manager, onStep, delays: DELAYS, ...clock }).schedule("ROOM");
    while (clock.runNext()) { /* agota la cola */ }
    expect(onStep.mock.calls.map(([, result]) => result.kind)).toEqual(["insert", "end"]);
  });
});

describe("moveAnimationMs", () => {
  const { stepMs, wrapExtraMs, marginMs } = DEFAULT_MOVE_ANIMATION_TIMING;

  it("solo suma el margen si no hay desplazamiento", () => {
    expect(moveAnimationMs([])).toBe(marginMs);
    expect(moveAnimationMs([{ row: 4, col: 4 }])).toBe(marginMs);
  });

  it("suma un paso por casilla y un extra al cruzar el borde", () => {
    expect(moveAnimationMs([{ row: 4, col: 4 }, { row: 4, col: 5 }, { row: 5, col: 5 }])).toBe(marginMs + 2 * stepMs);
    expect(moveAnimationMs([{ row: 0, col: 4 }, { row: 8, col: 4 }])).toBe(marginMs + stepMs + wrapExtraMs);
    expect(moveAnimationMs([{ row: 3, col: 0 }, { row: 3, col: 8 }, { row: 3, col: 7 }])).toBe(marginMs + 2 * stepMs + wrapExtraMs);
  });

  it("admite tiempos personalizados", () => {
    expect(moveAnimationMs([{ row: 0, col: 0 }, { row: 0, col: 8 }], { stepMs: 10, wrapExtraMs: 5, marginMs: 1 })).toBe(16);
  });
});
