import { describe, expect, it } from "vitest";
import { addPlayer, assignObjectives, canEscape, collectCurrentObjective, currentObjective, generateBoard, hasCompletedObjectives, objectiveProgress, objectivesPerPlayer, totalObjectives, type BoardState } from "./index.js";

const CORNERS = [{ row: 0, col: 0 }, { row: 0, col: 8 }, { row: 8, col: 8 }, { row: 8, col: 0 }];

function boardWithPlayers(count: number): { board: BoardState; ids: string[] } {
  let board = generateBoard({ seed: 8 });
  const ids = CORNERS.slice(0, count).map((corner, index) => {
    const id = `p${index + 1}`;
    board = addPlayer(board, { id, position: { ...corner }, startPosition: corner, objectives: [], objectiveIndex: 0 });
    return id;
  });
  return { board, ids };
}

const objectIds = (count: number) => Array.from({ length: count }, (_, index) => `object-${index + 1}`);

describe("objetivos", () => {
  it("con dos jugadores reparte exactamente siete objetivos a cada uno, en rondas", () => {
    const { board, ids } = boardWithPlayers(2);
    const assigned = assignObjectives(board, ids, objectIds(14));
    expect(assigned.players[0]!.objectives).toEqual(["object-1", "object-3", "object-5", "object-7", "object-9", "object-11", "object-13"]);
    expect(assigned.players[1]!.objectives).toEqual(["object-2", "object-4", "object-6", "object-8", "object-10", "object-12", "object-14"]);
    expect(currentObjective(assigned.players[0]!)).toBe("object-1");
  });

  it.each([[2, 7], [3, 6], [4, 5]])("con %i jugadores asigna %i objetivos sin repetir entre jugadores", (players, perPlayer) => {
    expect(objectivesPerPlayer(players)).toBe(perPlayer);
    expect(totalObjectives(players)).toBe(players * perPlayer);
    const { board, ids } = boardWithPlayers(players);
    const assigned = assignObjectives(board, ids, objectIds(totalObjectives(players)));
    for (const player of assigned.players) expect(player.objectives).toHaveLength(perPlayer);
    const all = assigned.players.flatMap((player) => player.objectives);
    expect(new Set(all).size).toBe(all.length);
  });

  it("permite configurar la regla y rechaza cantidades de jugadores no soportadas", () => {
    const rules = { 2: 3, 3: 2 };
    expect(objectivesPerPlayer(3, rules)).toBe(2);
    expect(totalObjectives(2, rules)).toBe(6);
    expect(() => objectivesPerPlayer(1)).toThrow("Unsupported player count");
    expect(() => objectivesPerPlayer(5)).toThrow("Unsupported player count");
    expect(() => objectivesPerPlayer(2, { 2: 0 })).toThrow("Invalid objective count");
  });

  it("rechaza asignaciones sin objetos suficientes o con jugadores repetidos", () => {
    const { board, ids } = boardWithPlayers(2);
    expect(() => assignObjectives(board, ids, objectIds(13))).toThrow("Not enough unique objects");
    expect(() => assignObjectives(board, ["p1", "p1"], objectIds(14))).toThrow("Player IDs must be unique");
  });

  it("expone el total asignado y el progreso recogido", () => {
    const { board, ids } = boardWithPlayers(2);
    const player = assignObjectives(board, ids, objectIds(14)).players[0]!;
    expect(objectiveProgress(player)).toEqual({ collected: 0, total: 7 });
    expect(objectiveProgress({ ...player, objectiveIndex: 3 })).toEqual({ collected: 3, total: 7 });
    expect(objectiveProgress({ ...player, objectiveIndex: 7 })).toEqual({ collected: 7, total: 7 });
  });

  it("recoge sólo el objetivo actual y elimina el objeto físico", () => {
    let board = generateBoard({ seed: 9 });
    board = addPlayer(board, { id: "p1", position: { row: 0, col: 0 }, startPosition: { row: 0, col: 0 }, objectives: ["relic", "other"], objectiveIndex: 0 });
    board.tiles[0]![0]!.objectId = "relic";
    const result = collectCurrentObjective(board, "p1");
    expect(result.collected).toBe(true);
    expect(result.objectId).toBe("relic");
    expect(result.board.tiles[0]![0]!.objectId).toBeUndefined();
    expect(result.board.players[0]!.objectiveIndex).toBe(1);
  });

  it("rechaza objetos fuera de orden sin mutar el tablero", () => {
    let board = generateBoard({ seed: 10 });
    board = addPlayer(board, { id: "p1", position: { row: 0, col: 0 }, startPosition: { row: 0, col: 0 }, objectives: ["first"], objectiveIndex: 0 });
    board.tiles[0]![0]!.objectId = "second";
    const result = collectCurrentObjective(board, "p1");
    expect(result.collected).toBe(false);
    expect(board.tiles[0]![0]!.objectId).toBe("second");
    expect(board.players[0]!.objectiveIndex).toBe(0);
  });

  it("sólo permite escapar después de completar objetivos y volver a la esquina", () => {
    let board = generateBoard({ seed: 11 });
    board = addPlayer(board, { id: "p1", position: { row: 0, col: 0 }, startPosition: { row: 0, col: 0 }, objectives: ["first"], objectiveIndex: 0 });
    expect(hasCompletedObjectives(board.players[0]!)).toBe(false);
    expect(canEscape(board, "p1")).toBe(false);
    board.players[0]!.objectiveIndex = 1;
    expect(hasCompletedObjectives(board.players[0]!)).toBe(true);
    expect(canEscape(board, "p1")).toBe(true);
    board.players[0]!.position = { row: 1, col: 0 };
    expect(canEscape(board, "p1")).toBe(false);
  });
});
