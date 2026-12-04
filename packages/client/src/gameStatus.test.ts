import { describe, expect, it } from "vitest";
import type { PlayerToken } from "@laberinto/engine";
import { doorStateAt, victoryMessage } from "./gameStatus.js";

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
