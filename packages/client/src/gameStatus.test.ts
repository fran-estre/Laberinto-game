import { describe, expect, it } from "vitest";
import { AI_DIFFICULTIES, type PlayerToken } from "@laberinto/engine";
import { DIFFICULTY_LABELS, doorStateAt, turnLabel, victoryMessage } from "./gameStatus.js";

const door = { row: 0, col: 0 };
const player = (objectiveIndex: number): PlayerToken => ({
  id: "p1", position: { row: 4, col: 4 }, startPosition: door, objectives: ["a", "b"], objectiveIndex
});

describe("estado de la partida", () => {
  it("abre la puerta al completar los objetivos aunque la ficha esté lejos", () => {
    expect(doorStateAt([player(1)], door)).toBe("closed");
    expect(doorStateAt([player(2)], door)).toBe("open");
  });

  it("mantiene cerradas las puertas sin dueño", () => {
    expect(doorStateAt([player(2)], { row: 8, col: 8 })).toBe("closed");
  });

  it("sólo felicita al ganador y comunica su nombre a los demás", () => {
    const victory = { winnerId: "p1", winnerName: "Ana" };
    expect(victoryMessage(victory, "p1")).toContain("¡Victoria!");
    expect(victoryMessage(victory, "p2")).toContain("Ana");
    expect(victoryMessage(victory, "p2")).not.toContain("¡Victoria!");
  });
});

describe("insignia de turno", () => {
  const me = { id: "p1", isAi: false };
  const rival = { id: "p2", isAi: false };
  const computer = { id: "ai-1", isAi: true };

  it("distingue mi turno, el de un rival humano y el de la computadora", () => {
    for (const phase of ["INSERTION", "MOVEMENT"] as const) {
      expect(turnLabel(me, "p1", phase)).toBe("TU TURNO");
      expect(turnLabel(rival, "p1", phase)).toBe("TURNO DEL RIVAL");
      expect(turnLabel(computer, "p1", phase)).toBe("LA COMPUTADORA ESTÁ PENSANDO…");
    }
  });

  it("da prioridad a la partida terminada sobre cualquier turno", () => {
    for (const active of [me, rival, computer, undefined]) expect(turnLabel(active, "p1", "FINISHED")).toBe("PARTIDA TERMINADA");
  });

  it("no muestra nada sin jugador activo", () => {
    expect(turnLabel(undefined, "p1", "INSERTION")).toBe("");
    expect(turnLabel(undefined, undefined, "MOVEMENT")).toBe("");
  });

  it("sin identificador propio, un humano activo se muestra como rival", () => {
    expect(turnLabel(rival, undefined, "INSERTION")).toBe("TURNO DEL RIVAL");
    expect(turnLabel(computer, undefined, "INSERTION")).toBe("LA COMPUTADORA ESTÁ PENSANDO…");
  });

  it("etiqueta en español cada dificultad de la IA", () => {
    expect(DIFFICULTY_LABELS).toEqual({ easy: "Fácil", normal: "Normal", hard: "Difícil" });
    expect(Object.keys(DIFFICULTY_LABELS).sort()).toEqual([...AI_DIFFICULTIES].sort());
  });
});
