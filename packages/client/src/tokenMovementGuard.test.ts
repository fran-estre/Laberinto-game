import { afterEach, describe, expect, it, vi } from "vitest";
import { createTokenMovementGuard } from "./tokenMovementGuard.js";

afterEach(() => vi.useRealTimers());

describe("bloqueo del tablero durante el movimiento de fichas", () => {
  it("impide un segundo clic antes de la respuesta y desbloquea sólo después del último paso", () => {
    vi.useFakeTimers();
    const notify = vi.fn();
    const guard = createTokenMovementGuard(notify);
    expect(guard.request("p1")).toBe(true);
    expect(guard.request("p1")).toBe(false);
    vi.advanceTimersByTime(250);
    expect(guard.isBlocked()).toBe(true);
    guard.start("p1", 1650); // Tres pasos de 50 ms de espera + 500 ms de transición.
    vi.advanceTimersByTime(550);
    expect(guard.request("p1")).toBe(false);
    vi.advanceTimersByTime(1099);
    expect(guard.isBlocked()).toBe(true);
    expect(notify.mock.calls.every(([blocked]) => blocked === true)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(guard.isBlocked()).toBe(false);
    expect(guard.request("p1")).toBe(true);
  });

  it("no libera una animación nueva cuando vence el temporizador reemplazado", () => {
    vi.useFakeTimers();
    const guard = createTokenMovementGuard(() => undefined);
    guard.start("p1", 550);
    vi.advanceTimersByTime(300);
    guard.start("p1", 1090); // Cruce completo del borde, incluida la entrada opuesta.
    vi.advanceTimersByTime(1089);
    expect(guard.isBlocked()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(guard.isBlocked()).toBe(false);
  });

  it("mantiene el bloqueo mientras otra ficha continúa su recorrido", () => {
    vi.useFakeTimers();
    const guard = createTokenMovementGuard(() => undefined);
    guard.start("p1", 550);
    guard.start("p2", 1100);
    vi.advanceTimersByTime(550);
    expect(guard.isAnimating("p1")).toBe(false);
    expect(guard.isAnimating("p2")).toBe(true);
    expect(guard.isBlocked()).toBe(true);
    vi.advanceTimersByTime(550);
    expect(guard.isBlocked()).toBe(false);
  });

  it("libera solicitudes rechazadas sin interrumpir animaciones en curso", () => {
    vi.useFakeTimers();
    const guard = createTokenMovementGuard(() => undefined);
    guard.request("p1");
    guard.rejectRequest();
    expect(guard.isBlocked()).toBe(false);
    guard.start("p2", 550);
    guard.rejectRequest();
    expect(guard.isAnimating("p2")).toBe(true);
    expect(guard.isBlocked()).toBe(true);
  });

  it("limpia solicitudes y temporizadores al desconectar o reemplazar el tablero", () => {
    vi.useFakeTimers();
    const notify = vi.fn();
    const guard = createTokenMovementGuard(notify);
    guard.start("p1", 550);
    guard.reset();
    expect(guard.isBlocked()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    guard.request("p1");
    vi.advanceTimersByTime(1000);
    expect(guard.isBlocked()).toBe(true);
    guard.reset();
    expect(guard.isBlocked()).toBe(false);
  });
});
