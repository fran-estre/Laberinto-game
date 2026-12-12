import { describe, expect, it } from "vitest";
import { isReverseInsertion, legalInsertions, planAiTurn, reachable, seededRandom, type AiDifficulty, type BoardState, type Insertion } from "@laberinto/engine";
import { RoomManager } from "./roomManager.js";
import type { PublicGameState } from "./protocol.js";

describe("RoomManager", () => {
  it("crea salas, admite hasta cuatro jugadores y conserva sesiones", () => {
    const manager = new RoomManager();
    const created = manager.createRoom("Ana");
    const joined = manager.joinRoom(created.room.code, "Luis");
    const reconnected = manager.joinRoom(created.room.code, "Otro nombre", joined.sessionToken);
    expect(created.room.players).toHaveLength(1);
    expect(manager.getRoomState(created.room.code).players).toHaveLength(2);
    expect(reconnected.playerId).toBe(joined.playerId);
    expect(reconnected.sessionToken).toBe(joined.sessionToken);
  });

  it("inicia una partida y mantiene los objetivos fuera del estado público", () => {
    const manager = new RoomManager();
    const created = manager.createRoom("Ana");
    manager.joinRoom(created.room.code, "Luis");
    const state = manager.start(created.room.code, created.playerId);
    const privateState = manager.getPrivateState(created.room.code, created.playerId);
    expect(state.phase).toBe("INSERTION");
    expect(state.activePlayerId).toBe(created.playerId);
    expect(state.players[0]!).not.toHaveProperty("objectives");
    expect(privateState.currentObjective).toBeDefined();
    expect(privateState.objectiveTotal).toBe(7);
    expect(state.players.map((player) => player.objectivesTotal)).toEqual([7, 7]);
    expect(state.players.map((player) => player.objectivesCollected)).toEqual([0, 0]);
  });

  it("no asigna los objetivos en el orden predecible de sus identificadores", () => {
    const manager = new RoomManager(() => 0);
    const created = manager.createRoom("Ana");
    const second = manager.joinRoom(created.room.code, "Luis");
    manager.start(created.room.code, created.playerId);
    expect(manager.getPrivateState(created.room.code, created.playerId).currentObjective).not.toBe("object-1");
    expect(manager.getPrivateState(created.room.code, second.playerId).currentObjective).not.toBe("object-2");
  });

  it("permite elegir una pieza válida sólo antes de iniciar", () => {
    const manager = new RoomManager();
    const created = manager.createRoom("Ana");
    manager.joinRoom(created.room.code, "Luis");
    expect(created.room.players[0]!.piece).toBe("knight");
    expect(() => manager.choosePiece(created.room.code, created.playerId, "dragon")).toThrow("Unknown piece");
    manager.choosePiece(created.room.code, created.playerId, "queen");
    expect(manager.getRoomState(created.room.code).players.map((player) => player.piece)).toEqual(["queen", "knight"]);
    const state = manager.start(created.room.code, created.playerId);
    expect(state.players.map((player) => player.piece)).toEqual(["queen", "knight"]);
    expect(() => manager.choosePiece(created.room.code, created.playerId, "rook")).toThrow("after the game starts");
  });

  it("asigna colores al azar sin repetirlos en la sala", () => {
    const colors = (random: () => number) => {
      const manager = new RoomManager(random);
      const { room } = manager.createRoom("Ana");
      for (const name of ["Luis", "Eva", "Leo"]) manager.joinRoom(room.code, name);
      return manager.getRoomState(room.code).players.map((player) => player.color);
    };
    expect(colors(() => 0)).toEqual([0, 1, 2, 3]);
    expect(colors(() => 0.99)).toEqual([3, 2, 1, 0]);
  });

  it.each([[3, 6], [4, 5]])("juega una partida de %i jugadores con %i objetivos cada uno", (count, perPlayer) => {
    const manager = new RoomManager();
    const created = manager.createRoom("J1");
    const ids = [created.playerId];
    for (let index = 2; index <= count; index++) ids.push(manager.joinRoom(created.room.code, `J${index}`).playerId);
    if (count === 4) expect(() => manager.joinRoom(created.room.code, "J5")).toThrow("Room is not available");

    const state = manager.start(created.room.code, created.playerId);
    expect(state.players).toHaveLength(count);
    expect(new Set(state.players.map((player) => player.color)).size).toBe(count);
    expect(new Set(state.players.map((player) => `${player.position.row},${player.position.col}`)).size).toBe(count);
    expect(state.players.every((player) => player.objectivesTotal === perPlayer && player.objectivesCollected === 0)).toBe(true);
    expect((state.board as BoardState["tiles"]).flat().filter((tile) => tile.objectId)).toHaveLength(count * perPlayer);
    const current = ids.map((id) => manager.getPrivateState(created.room.code, id).currentObjective);
    expect(new Set(current).size).toBe(count);

    // Dos rondas completas: el turno pasa por todos los jugadores en orden.
    const turns: string[] = [];
    let activeId = state.activePlayerId;
    for (let turn = 0; turn < 2 * count; turn++) {
      turns.push(activeId);
      const other = ids.find((id) => id !== activeId)!;
      expect(() => manager.doInsert(created.room.code, other, { axis: "row", index: 3, from: "left" })).toThrow("not your turn");
      manager.doInsert(created.room.code, activeId, turn % 2 === 0 ? { axis: "row", index: 3, from: "left" } : { axis: "column", index: 5, from: "top" });
      activeId = manager.endTurn(created.room.code, activeId).activePlayerId;
    }
    expect(turns).toEqual([...ids, ...ids]);
  });

  it("rechaza iniciar con menos de dos jugadores y acciones fuera de turno", () => {
    const manager = new RoomManager();
    const created = manager.createRoom("Ana");
    expect(() => manager.start(created.room.code, created.playerId)).toThrow("At least two");
    manager.joinRoom(created.room.code, "Luis");
    manager.start(created.room.code, created.playerId);
    expect(() => manager.rotate(created.room.code, "not-the-active-player")).toThrow("not your turn");
  });

  it("termina automáticamente el turno al recoger un objetivo", () => {
    const manager = new RoomManager(() => 0.5);
    const created = manager.createRoom("Ana");
    const second = manager.joinRoom(created.room.code, "Luis");
    manager.start(created.room.code, created.playerId);
    let state: ReturnType<RoomManager["move"]> | undefined;
    let collectedPlayerId: string | undefined;
    const insertions = [
      { axis: "row" as const, index: 1 as const, from: "left" as const },
      { axis: "row" as const, index: 3 as const, from: "left" as const },
      { axis: "row" as const, index: 5 as const, from: "left" as const },
      { axis: "row" as const, index: 7 as const, from: "left" as const },
      { axis: "column" as const, index: 1 as const, from: "top" as const },
      { axis: "column" as const, index: 3 as const, from: "top" as const },
      { axis: "column" as const, index: 5 as const, from: "top" as const },
      { axis: "column" as const, index: 7 as const, from: "top" as const }
    ];
    for (let turn = 0; turn < 100 && !state; turn++) {
      const activeId = turn % 2 === 0 ? created.playerId : second.playerId;
      const inserted = manager.doInsert(created.room.code, activeId, insertions[turn % insertions.length]!);
      const board = { tiles: inserted.board as BoardState["tiles"], spare: inserted.spare as BoardState["spare"], players: [] } satisfies BoardState;
      const activePosition = inserted.players.find((player) => player.id === activeId)!.position;
      const objective = manager.getPrivateState(created.room.code, activeId).currentObjective;
      const target = reachable(board, activePosition).find((position) => board.tiles[position.row]![position.col]!.objectId === objective);
      if (target) {
        state = manager.move(created.room.code, activeId, target);
        collectedPlayerId = activeId;
      }
      else manager.endTurn(created.room.code, activeId);
    }
    expect(state).toBeDefined();
    const collectedState = state!;
    expect(collectedState.collected).toBe(true);
    expect(collectedState.state.phase).toBe("INSERTION");
    expect(collectedState.state.activePlayerId).toBe(collectedPlayerId === created.playerId ? second.playerId : created.playerId);
  });
});

/** Sala con un anfitrión humano y las IA indicadas, sin iniciar. */
function roomWithAi(difficulties: AiDifficulty[], random: () => number = seededRandom(1)) {
  const manager = new RoomManager(random);
  const host = manager.createRoom("Ana");
  const code = host.room.code;
  const aiIds = difficulties.map((difficulty) => manager.addAi(code, host.playerId, difficulty).playerId);
  return { manager, code, hostId: host.playerId, aiIds };
}

const expectNoObjectives = (state: unknown) => expect(JSON.stringify(state)).not.toMatch(/"objectives"|"objectiveIndex"|"sessionToken"/);

interface GameResult { winnerIndex: number; aiSteps: number; humanTurns: number }

/**
 * Juega hasta FINISHED. El anfitrión (índice 0) es pasivo: inserción legal y fin de turno; si se
 * indica `hostStrategy`, decide su turno con `planAiTurn` usando solo su estado público y privado.
 */
function playGame(seed: number, difficulties: AiDifficulty[], hostStrategy?: AiDifficulty, maxSteps = 600): GameResult {
  const { manager, code, hostId } = roomWithAi(difficulties, seededRandom(seed));
  let state: PublicGameState = manager.start(code, hostId);
  const order = state.players.map((player) => player.id);
  const hostRandom = seededRandom(seed + 1000);
  let aiSteps = 0;
  let humanTurns = 0;
  let winnerId: string | undefined;
  const check = (next: PublicGameState, previous: Insertion | undefined) => {
    expectNoObjectives(next);
    if (next.lastInsertion && next.lastInsertion !== previous) expect(isReverseInsertion(previous, next.lastInsertion)).toBe(false);
  };
  for (let step = 0; step < maxSteps && state.phase !== "FINISHED"; step++) {
    const previous = state.lastInsertion;
    if (state.activePlayerId === hostId) {
      humanTurns++;
      expect(manager.aiStep(code)).toBeUndefined();
      if (!hostStrategy) {
        state = manager.doInsert(code, hostId, legalInsertions(state.lastInsertion)[0]!);
        state = manager.endTurn(code, hostId);
        continue;
      }
      const privateState = manager.getPrivateState(code, hostId);
      const me = state.players.find((player) => player.id === hostId)!;
      const board: BoardState = {
        tiles: state.board as BoardState["tiles"], spare: state.spare as BoardState["spare"],
        players: [{ id: hostId, position: me.position, startPosition: { row: 0, col: 0 }, objectives: privateState.currentObjective ? [privateState.currentObjective] : ["done"], objectiveIndex: privateState.currentObjective ? 0 : 1 }]
      };
      const plan = planAiTurn(board, hostId, { difficulty: hostStrategy, lastInsertion: state.lastInsertion, random: hostRandom });
      if (plan.quarterTurns) manager.rotate(code, hostId, plan.quarterTurns);
      state = manager.doInsert(code, hostId, plan.insertion);
      if (plan.destination) {
        const result = manager.move(code, hostId, plan.destination);
        state = result.state;
        if (result.victory) winnerId = result.victory.winnerId;
        else if (!result.collected) state = manager.endTurn(code, hostId);
      } else state = manager.endTurn(code, hostId);
      continue;
    }
    const activeId = state.activePlayerId;
    expect(manager.activeAiId(code)).toBe(activeId);
    // Un humano no puede actuar durante el turno de la IA.
    if (state.phase === "INSERTION") expect(() => manager.doInsert(code, hostId, legalInsertions(state.lastInsertion)[0]!)).toThrow("not your turn");
    else expect(() => manager.endTurn(code, hostId)).toThrow("not your turn");
    const result = manager.aiStep(code)!;
    aiSteps++;
    expect(result.playerId).toBe(activeId);
    expect(result.states.length).toBeGreaterThan(0);
    for (const next of result.states) check(next, previous);
    state = result.states.at(-1)!;
    if (result.kind === "insert") expect(state.phase).toBe("MOVEMENT");
    if (result.kind === "move" && result.victory) {
      winnerId = result.victory.winnerId;
      expect(result.victory.winnerName).toMatch(/^Computadora \d$/);
    }
    if (result.kind === "move" && !result.victory && !result.collected) expect(state.activePlayerId).not.toBe(activeId);
  }
  expect(state.phase).toBe("FINISHED");
  expect(winnerId).toBeDefined();
  expect(manager.activeAiId(code)).toBeUndefined();
  expect(manager.aiStep(code)).toBeUndefined();
  expect(manager.aiFallback(code)).toBeUndefined();
  const winner = state.players.find((player) => player.id === winnerId)!;
  expect(winner.objectivesCollected).toBe(winner.objectivesTotal);
  return { winnerIndex: order.indexOf(winnerId!), aiSteps, humanTurns };
}

describe("RoomManager con jugadores computadora", () => {
  it("permite al anfitrión añadir IA con nombres y dificultad públicos", () => {
    const { manager, code, hostId, aiIds } = roomWithAi(["easy", "normal", "hard"]);
    const players = manager.getRoomState(code).players;
    expect(players.map((player) => player.name)).toEqual(["Ana", "Computadora 1", "Computadora 2", "Computadora 3"]);
    expect(players.map((player) => player.isAi)).toEqual([false, true, true, true]);
    expect(players.map((player) => player.difficulty)).toEqual([undefined, "easy", "normal", "hard"]);
    expect(players[0]!).not.toHaveProperty("difficulty");
    expect(players.slice(1).map((player) => player.id)).toEqual(aiIds);
    expect(new Set(players.map((player) => player.color)).size).toBe(4);
    expect(new Set(players.map((player) => `${player.position.row},${player.position.col}`)).size).toBe(4);
    expect(() => manager.addAi(code, hostId, "easy")).toThrow("Room is full");
    expect(() => manager.joinRoom(code, "Luis")).toThrow("Room is not available");
    expectNoObjectives(manager.getRoomState(code));
  });

  it("rechaza añadir o quitar IA a quien no es anfitrión, con dificultad inválida o tras iniciar", () => {
    const { manager, code, hostId } = roomWithAi([]);
    const guest = manager.joinRoom(code, "Luis");
    expect(() => manager.addAi(code, guest.playerId, "easy")).toThrow("Only the host");
    for (const difficulty of ["imposible", "", undefined, null, 3, "EASY"]) expect(() => manager.addAi(code, hostId, difficulty)).toThrow("Unknown AI difficulty");
    expect(manager.getRoomState(code).players).toHaveLength(2);
    const ai = manager.addAi(code, hostId, "normal").playerId;
    expect(() => manager.removeAi(code, guest.playerId, ai)).toThrow("Only the host");
    expect(() => manager.removeAi(code, hostId, guest.playerId)).toThrow("Computer player not found");
    expect(() => manager.removeAi(code, hostId, hostId)).toThrow("Computer player not found");
    expect(() => manager.removeAi(code, hostId, "desconocido")).toThrow("Computer player not found");
    expect(() => manager.addAi("NOEXISTE", hostId, "easy")).toThrow("Room not found");
    manager.start(code, hostId);
    expect(() => manager.addAi(code, hostId, "easy")).toThrow("after the game starts");
    expect(() => manager.removeAi(code, hostId, ai)).toThrow("after the game starts");
  });

  it("al quitar una IA intermedia reasigna esquinas y reutiliza su nombre sin repetir colores", () => {
    const { manager, code, hostId, aiIds } = roomWithAi(["easy", "normal"]);
    const removed = manager.removeAi(code, hostId, aiIds[0]!);
    expect(removed.players.map((player) => player.name)).toEqual(["Ana", "Computadora 2"]);
    expect(removed.players.map((player) => player.position)).toEqual([{ row: 0, col: 0 }, { row: 0, col: 8 }]);
    manager.joinRoom(code, "Luis");
    manager.addAi(code, hostId, "hard");
    const players = manager.getRoomState(code).players;
    expect(players.map((player) => player.name)).toEqual(["Ana", "Computadora 2", "Luis", "Computadora 1"]);
    expect(players.map((player) => player.position)).toEqual([{ row: 0, col: 0 }, { row: 0, col: 8 }, { row: 8, col: 0 }, { row: 8, col: 8 }]);
    expect(new Set(players.map((player) => player.color)).size).toBe(4);
    const state = manager.start(code, hostId);
    expect(new Set(state.players.map((player) => `${player.position.row},${player.position.col}`)).size).toBe(4);
    expect(new Set(state.players.map((player) => player.color)).size).toBe(4);
  });

  it("no repite el nombre de un humano llamado como una computadora", () => {
    const { manager, code, hostId } = roomWithAi([]);
    manager.joinRoom(code, "Computadora 1");
    manager.addAi(code, hostId, "easy");
    expect(manager.getRoomState(code).players.map((player) => player.name)).toEqual(["Ana", "Computadora 1", "Computadora 2"]);
  });

  it("move devuelve la ruta recorrida, con origen y destino", () => {
    const { manager, code, hostId } = roomWithAi(["easy"]);
    manager.start(code, hostId);
    const inserted = manager.doInsert(code, hostId, { axis: "row", index: 3, from: "left" });
    const board = { tiles: inserted.board as BoardState["tiles"], spare: inserted.spare as BoardState["spare"], players: [] } satisfies BoardState;
    const origin = inserted.players[0]!.position;
    const destination = reachable(board, origin).at(-1)!;
    const result = manager.move(code, hostId, destination);
    expect(result.route[0]).toEqual(origin);
    expect(result.route.at(-1)).toEqual(destination);
  });

  it("la IA cuenta para el mínimo de dos jugadores", () => {
    const { manager, code, hostId, aiIds } = roomWithAi(["easy"]);
    manager.removeAi(code, hostId, aiIds[0]!);
    expect(() => manager.start(code, hostId)).toThrow("At least two");
    manager.addAi(code, hostId, "easy");
    expect(manager.start(code, hostId).players).toHaveLength(2);
  });

  it.each([[1, 7], [2, 6], [3, 5]])("con 1 humano y %i IA reparte %i objetivos a cada uno sin exponerlos", (count, perPlayer) => {
    const difficulties = (["easy", "normal", "hard"] as const).slice(0, count);
    const { manager, code, hostId, aiIds } = roomWithAi([...difficulties]);
    const state = manager.start(code, hostId);
    expect(state.players.map((player) => player.objectivesTotal)).toEqual(Array(count + 1).fill(perPlayer));
    expect(state.players.map((player) => player.isAi)).toEqual([false, ...Array(count).fill(true)]);
    expect((state.board as BoardState["tiles"]).flat().filter((tile) => tile.objectId)).toHaveLength((count + 1) * perPlayer);
    for (const id of [hostId, ...aiIds]) expect(manager.getPrivateState(code, id).objectiveTotal).toBe(perPlayer);
    expectNoObjectives(state);
    expectNoObjectives(manager.getRoomState(code));
  });

  it("aiStep no actúa en turno humano, antes de iniciar ni tras terminar", () => {
    const { manager, code, hostId, aiIds } = roomWithAi(["normal"]);
    expect(manager.activeAiId(code)).toBeUndefined();
    expect(manager.aiStep(code)).toBeUndefined();
    const state = manager.start(code, hostId);
    expect(state.activePlayerId).toBe(hostId);
    expect(manager.activeAiId(code)).toBeUndefined();
    expect(manager.aiStep(code)).toBeUndefined();
    expect(manager.aiFallback(code)).toBeUndefined();
    manager.doInsert(code, hostId, { axis: "row", index: 3, from: "left" });
    expect(manager.aiStep(code)).toBeUndefined();
    manager.endTurn(code, hostId);
    expect(manager.activeAiId(code)).toBe(aiIds[0]);
    expect(() => manager.rotate(code, hostId)).toThrow("not your turn");
    expect(() => manager.doInsert(code, hostId, { axis: "row", index: 5, from: "left" })).toThrow("not your turn");
  });

  it("la IA juega su turno en pasos: inserta legalmente y luego mueve o termina", () => {
    const { manager, code, hostId, aiIds } = roomWithAi(["hard"], seededRandom(5));
    manager.start(code, hostId);
    const humanInsertion: Insertion = { axis: "column", index: 3, from: "top" };
    manager.doInsert(code, hostId, humanInsertion);
    manager.endTurn(code, hostId);
    const inserted = manager.aiStep(code)!;
    expect(inserted.kind).toBe("insert");
    expect(inserted.playerId).toBe(aiIds[0]);
    const afterInsert = inserted.states.at(-1)!;
    expect(afterInsert.phase).toBe("MOVEMENT");
    expect(afterInsert.activePlayerId).toBe(aiIds[0]);
    expect(isReverseInsertion(humanInsertion, afterInsert.lastInsertion!)).toBe(false);
    const second = manager.aiStep(code)!;
    expect(["move", "end"]).toContain(second.kind);
    const afterMove = second.states.at(-1)!;
    if (second.kind === "move") {
      expect(second.routeLength).toBeGreaterThanOrEqual(0);
      if (second.route) {
        expect(second.route).toHaveLength(second.routeLength + 1);
        expect(second.route.at(-1)).toEqual(manager.getRoomState(code).players[1]!.position);
      }
      if (!second.collected) expect(second.states.map((state) => state.phase)).toEqual(["MOVEMENT", "INSERTION"]);
      expect(afterMove.phase === "INSERTION" ? afterMove.activePlayerId : hostId).toBe(hostId);
    } else expect(afterMove.activePlayerId).toBe(hostId);
  });

  it("aiFallback inserta una pieza legal si hace falta y cede el turno", () => {
    const { manager, code, hostId, aiIds } = roomWithAi(["normal"]);
    manager.start(code, hostId);
    manager.doInsert(code, hostId, { axis: "row", index: 1, from: "right" });
    manager.endTurn(code, hostId);
    const fallback = manager.aiFallback(code)!;
    expect(fallback.kind).toBe("end");
    expect(fallback.playerId).toBe(aiIds[0]);
    expect(fallback.states.map((state) => state.phase)).toEqual(["MOVEMENT", "INSERTION"]);
    expect(fallback.states[0]!.lastInsertion).not.toEqual({ axis: "row", index: 1, from: "left" });
    expect(fallback.states.at(-1)!.activePlayerId).toBe(hostId);

    // En fase de movimiento solo termina el turno, y descarta el plan pendiente.
    manager.doInsert(code, hostId, { axis: "row", index: 3, from: "right" });
    manager.endTurn(code, hostId);
    expect(manager.aiStep(code)!.kind).toBe("insert");
    const movementFallback = manager.aiFallback(code)!;
    expect(movementFallback.states.map((state) => state.phase)).toEqual(["INSERTION"]);
    expect(movementFallback.states[0]!.activePlayerId).toBe(hostId);
  });

  it.each([2, 7])("la IA gana a un humano pasivo y la partida es reproducible (semilla %i)", (seed) => {
    const first = playGame(seed, ["normal"]);
    expect(first.winnerIndex).toBe(1);
    expect(first.aiSteps).toBeLessThanOrEqual(200);
    expect(playGame(seed, ["normal"])).toEqual(first);
  });

  it("un humano que juega bien puede ganar a la IA fácil", () => {
    const result = playGame(2, ["easy"], "normal");
    expect(result.winnerIndex).toBe(0);
    expect(playGame(2, ["easy"], "normal")).toEqual(result);
  });

  it("dos IA contra un anfitrión pasivo terminan con un ganador", () => {
    const result = playGame(3, ["easy", "hard"]);
    expect([1, 2]).toContain(result.winnerIndex);
    expect(result.aiSteps).toBeLessThanOrEqual(300);
  });

  it("no permite reconectar con un token inventado ocupando el puesto de una IA", () => {
    const { manager, code, hostId, aiIds } = roomWithAi(["easy"]);
    const joined = manager.joinRoom(code, "Luis", "token-falso");
    expect(joined.playerId).not.toBe(aiIds[0]);
    expect(joined.playerId).not.toBe(hostId);
    expect(manager.getRoomState(code).players.map((player) => player.isAi)).toEqual([false, true, false]);
  });
});

