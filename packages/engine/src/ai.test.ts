import { describe, expect, it } from "vitest";
import {
  AI_DIFFICULTIES, addPlayer, assignObjectives, canEscape, collectCurrentObjective, generateBoard, insert, isAiDifficulty,
  isReverseInsertion, legalInsertions, movePlayer, planAiTurn, reachable, rotateSpare, seededRandom, toroidalDistance
} from "./index.js";
import type { AiDifficulty, AiTurnPlan, BoardState, Insertion, PlayerToken, Position, Tile } from "./index.js";

const CORNERS: Position[] = [{ row: 0, col: 0 }, { row: 0, col: 8 }, { row: 8, col: 0 }, { row: 8, col: 8 }];
const key = (position: Position) => `${position.row},${position.col}`;
const keyOf = (insertion: Insertion) => `${insertion.axis}-${insertion.index}-${insertion.from}`;

function token(id: string, position: Position, objectives: string[] = [], objectiveIndex = 0, startPosition: Position = position): PlayerToken {
  return { id, position: { ...position }, startPosition: { ...startPosition }, objectives, objectiveIndex };
}

/** Tablero 9×9 con todas las piezas iguales (por defecto, rectas verticales N-S). */
function uniformBoard(tile: Pick<Tile, "shape" | "rotation"> = { shape: "I", rotation: 0 }, spare: Pick<Tile, "shape" | "rotation"> = tile): BoardState {
  return {
    tiles: Array.from({ length: 9 }, (_, row) => Array.from({ length: 9 }, (_, col) => ({ ...tile, id: `${row}-${col}`, fixed: row % 2 === 0 && col % 2 === 0 }))),
    spare: { ...spare, id: "spare", fixed: false },
    players: []
  };
}

/** Partida generada con objetivos repartidos entre `count` jugadores en las esquinas. */
function gameBoard(seed: number, count = 2): BoardState {
  const perPlayer = { 1: 7, 2: 7, 3: 6, 4: 5 }[count]!;
  const objectIds = Array.from({ length: count * perPlayer }, (_, index) => `object-${index + 1}`);
  let board = generateBoard({ seed, objectIds, excludedObjectPositions: CORNERS });
  const ids = Array.from({ length: count }, (_, index) => `p${index + 1}`);
  ids.forEach((id, index) => { board = addPlayer(board, token(id, CORNERS[index]!)); });
  return assignObjectives(board, ids, objectIds, perPlayer);
}

/** Aplica el plan como lo haría el servidor y devuelve el tablero tras la inserción. */
function afterInsertion(board: BoardState, plan: AiTurnPlan): BoardState {
  return insert(rotateSpare(board, plan.quarterTurns), plan.insertion);
}

function positionOf(board: BoardState, playerId: string): Position {
  return board.players.find((player) => player.id === playerId)!.position;
}

function objectivePosition(board: BoardState, objectId: string): Position | undefined {
  for (let row = 0; row < 9; row++) for (let col = 0; col < 9; col++) if (board.tiles[row]![col]!.objectId === objectId) return { row, col };
  return undefined;
}

describe("dificultades de la IA", () => {
  it("reconoce solo las tres dificultades conocidas", () => {
    expect(AI_DIFFICULTIES).toEqual(["easy", "normal", "hard"]);
    for (const difficulty of AI_DIFFICULTIES) expect(isAiDifficulty(difficulty)).toBe(true);
    for (const value of ["EASY", "imposible", "", undefined, null, 1, {}]) expect(isAiDifficulty(value)).toBe(false);
  });

  it("rechaza planificar con una dificultad desconocida o un jugador inexistente", () => {
    const board = gameBoard(1);
    expect(() => planAiTurn(board, "p1", { difficulty: "imposible" as AiDifficulty, random: seededRandom(1) })).toThrow("Unknown AI difficulty");
    expect(() => planAiTurn(board, "nadie", { difficulty: "normal", random: seededRandom(1) })).toThrow("Player not found");
  });
});

describe("toroidalDistance", () => {
  it("usa el camino más corto atravesando los bordes", () => {
    expect(toroidalDistance({ row: 4, col: 4 }, { row: 4, col: 4 })).toBe(0);
    expect(toroidalDistance({ row: 0, col: 0 }, { row: 8, col: 8 })).toBe(2);
    expect(toroidalDistance({ row: 0, col: 0 }, { row: 4, col: 4 })).toBe(8);
    expect(toroidalDistance({ row: 1, col: 2 }, { row: 3, col: 7 })).toBe(2 + 4);
    expect(toroidalDistance({ row: 3, col: 7 }, { row: 1, col: 2 })).toBe(toroidalDistance({ row: 1, col: 2 }, { row: 3, col: 7 }));
  });
});

describe("planAiTurn", () => {
  it.each(AI_DIFFICULTIES)("solo propone acciones legales en tableros generados (%s)", (difficulty) => {
    const previousOptions: Array<Insertion | undefined> = [undefined, { axis: "row", index: 3, from: "left" }, { axis: "column", index: 7, from: "bottom" }];
    for (let seed = 1; seed <= 12; seed++) {
      const board = gameBoard(seed);
      for (const lastInsertion of previousOptions) {
        for (const playerId of ["p1", "p2"]) {
          const plan = planAiTurn(board, playerId, { difficulty, lastInsertion, random: seededRandom(seed * 31 + 7) });
          expect([0, 1, 2, 3]).toContain(plan.quarterTurns);
          expect(legalInsertions(lastInsertion).map(keyOf)).toContain(keyOf(plan.insertion));
          expect(isReverseInsertion(lastInsertion, plan.insertion)).toBe(false);
          if (plan.destination) {
            const next = afterInsertion(board, plan);
            expect(reachable(next, positionOf(next, playerId)).map(key)).toContain(key(plan.destination));
            // El servidor podrá aplicar el movimiento sin errores.
            expect(() => movePlayer(next, playerId, plan.destination!)).not.toThrow();
          }
        }
      }
    }
  });

  it.each(AI_DIFFICULTIES)("nunca elige como destino un objetivo amurallado (%s)", (difficulty) => {
    // Todas las piezas son rectas N-S: cada columna es un anillo aislado. La IA está en (0,0), que
    // no se desplaza, y el objetivo en (0,2), que tampoco: ninguna inserción puede conectarlos.
    const board = uniformBoard();
    board.tiles[0]![2]!.objectId = "goal";
    const withPlayers = addPlayer(addPlayer(board, token("ai", { row: 0, col: 0 }, ["goal"])), token("rival", { row: 8, col: 8 }));
    for (let seed = 1; seed <= 20; seed++) {
      const plan = planAiTurn(withPlayers, "ai", { difficulty, random: seededRandom(seed) });
      const next = afterInsertion(withPlayers, plan);
      expect(objectivePosition(next, "goal")).toEqual({ row: 0, col: 2 });
      if (plan.destination) {
        expect(plan.destination).not.toEqual({ row: 0, col: 2 });
        expect(plan.destination.col).toBe(0);
      }
    }
  });

  /**
   * Rectas N-S salvo un cruce en (1,0). El objetivo está en (1,1): solo la inserción por la
   * derecha de la fila 1 lo lleva a la columna 0, donde está la IA.
   */
  function collectableBoard(): BoardState {
    const board = uniformBoard();
    board.tiles[1]![0] = { ...board.tiles[1]![0]!, shape: "CROSS" };
    board.tiles[1]![1]!.objectId = "goal";
    return addPlayer(addPlayer(board, token("ai", { row: 0, col: 0 }, ["goal", "other"])), token("rival", { row: 8, col: 8 }));
  }

  it.each(["normal", "hard"] as const)("elige la inserción que conecta su objetivo y lo recoge (%s)", (difficulty) => {
    const board = collectableBoard();
    for (let seed = 1; seed <= 10; seed++) {
      const plan = planAiTurn(board, "ai", { difficulty, random: seededRandom(seed), opponents: [{ id: "rival", objectivesCompleted: false }] });
      expect(plan.insertion).toEqual({ axis: "row", index: 1, from: "right" });
      expect(plan.destination).toEqual({ row: 1, col: 0 });
      const next = afterInsertion(board, plan);
      expect(objectivePosition(next, "goal")).toEqual({ row: 1, col: 0 });
      const collected = collectCurrentObjective(movePlayer(next, "ai", plan.destination!), "ai");
      expect(collected.collected).toBe(true);
      expect(collected.objectId).toBe("goal");
    }
  });

  it("no puede recoger el objetivo si la única inserción útil es la inversa de la anterior", () => {
    const board = collectableBoard();
    const lastInsertion: Insertion = { axis: "row", index: 1, from: "left" };
    for (const difficulty of AI_DIFFICULTIES) {
      const plan = planAiTurn(board, "ai", { difficulty, lastInsertion, random: seededRandom(3) });
      expect(plan.insertion).not.toEqual({ axis: "row", index: 1, from: "right" });
      const next = afterInsertion(board, plan);
      const goal = objectivePosition(next, "goal");
      if (plan.destination && goal) expect(plan.destination).not.toEqual(goal);
    }
  });

  it("recoge el objetivo cuando alguna acción lo permite en tableros generados (normal)", () => {
    let checked = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const board = gameBoard(seed);
      const target = board.players[0]!.objectives[0]!;
      const reachableByAny = legalInsertions().some((insertion) => [0, 1, 2, 3].some((quarterTurns) => {
        const next = insert(rotateSpare(board, quarterTurns), insertion);
        const goal = objectivePosition(next, target);
        return goal !== undefined && reachable(next, positionOf(next, "p1")).some((cell) => key(cell) === key(goal));
      }));
      const plan = planAiTurn(board, "p1", { difficulty: "normal", random: seededRandom(seed) });
      const next = afterInsertion(board, plan);
      const goal = objectivePosition(next, target);
      const collects = goal !== undefined && plan.destination !== undefined && key(plan.destination) === key(goal);
      expect(collects).toBe(reachableByAny);
      if (reachableByAny) checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it.each(AI_DIFFICULTIES.filter((difficulty) => difficulty !== "easy"))("regresa a su puerta tras completar los objetivos (%s)", (difficulty) => {
    // La columna 0 nunca se desplaza y sigue conectada aunque una inserción rompa una casilla.
    const board = addPlayer(addPlayer(uniformBoard(), token("ai", { row: 4, col: 0 }, ["done"], 1, { row: 0, col: 0 })), token("rival", { row: 8, col: 8 }));
    for (let seed = 1; seed <= 10; seed++) {
      const plan = planAiTurn(board, "ai", { difficulty, random: seededRandom(seed), opponents: [{ id: "rival", objectivesCompleted: false }] });
      expect(plan.destination).toEqual({ row: 0, col: 0 });
      expect(canEscape(movePlayer(afterInsertion(board, plan), "ai", plan.destination!), "ai")).toBe(true);
    }
  });

  it("indica destino aunque ya esté en su puerta con los objetivos completados", () => {
    const board = addPlayer(uniformBoard(), token("ai", { row: 0, col: 0 }, ["done"], 1));
    const plan = planAiTurn(board, "ai", { difficulty: "normal", random: seededRandom(1) });
    expect(plan.destination).toEqual({ row: 0, col: 0 });
  });

  it.each(AI_DIFFICULTIES)("es determinista con la misma semilla (%s)", (difficulty) => {
    for (let seed = 1; seed <= 6; seed++) {
      const board = gameBoard(seed, 3);
      const options = { difficulty, lastInsertion: { axis: "column", index: 5, from: "top" } as Insertion, opponents: [{ id: "p2", objectivesCompleted: true }, { id: "p3", objectivesCompleted: false }] };
      const a = planAiTurn(board, "p1", { ...options, random: seededRandom(seed) });
      const b = planAiTurn(structuredClone(board), "p1", { ...options, random: seededRandom(seed) });
      expect(b).toEqual(a);
    }
  });

  it.each(AI_DIFFICULTIES)("no usa los objetivos de los rivales (%s)", (difficulty) => {
    for (let seed = 1; seed <= 8; seed++) {
      const board = gameBoard(seed, 4);
      const tampered = structuredClone(board);
      for (const player of tampered.players.filter((candidate) => candidate.id !== "p1")) {
        player.objectives = [...player.objectives].reverse();
        player.objectiveIndex = 2;
      }
      const hidden = structuredClone(board);
      for (const player of hidden.players.filter((candidate) => candidate.id !== "p1")) { player.objectives = []; player.objectiveIndex = 0; }
      const options = { difficulty, opponents: [{ id: "p2", objectivesCompleted: false }, { id: "p3", objectivesCompleted: false }, { id: "p4", objectivesCompleted: false }] };
      const plan = planAiTurn(board, "p1", { ...options, random: seededRandom(seed) });
      expect(planAiTurn(tampered, "p1", { ...options, random: seededRandom(seed) })).toEqual(plan);
      expect(planAiTurn(hidden, "p1", { ...options, random: seededRandom(seed) })).toEqual(plan);
    }
  });

  it.each(AI_DIFFICULTIES)("no muta el tablero ni las opciones de entrada (%s)", (difficulty) => {
    const board = gameBoard(9, 2);
    const lastInsertion: Insertion = { axis: "row", index: 5, from: "right" };
    const opponents = [{ id: "p2", objectivesCompleted: true }];
    const before = structuredClone(board);
    const plan = planAiTurn(board, "p1", { difficulty, lastInsertion, random: seededRandom(4), opponents });
    expect(board).toEqual(before);
    expect(lastInsertion).toEqual({ axis: "row", index: 5, from: "right" });
    expect(opponents).toEqual([{ id: "p2", objectivesCompleted: true }]);
    // El plan no comparte referencias con la entrada.
    (plan.insertion as { index: number }).index = 1;
    expect(lastInsertion.index).toBe(5);
  });

  it("hard evita, cuando puede, dejar que un rival con los objetivos completos llegue a su puerta", () => {
    const rivalEscapes = (board: BoardState, previous: Insertion, rivalId: string) => legalInsertions(previous).some((response) => [0, 1, 2, 3].some((quarterTurns) => {
      const after = insert(rotateSpare(board, quarterTurns), response);
      const rival = after.players.find((player) => player.id === rivalId)!;
      return reachable(after, rival.position).some((cell) => key(cell) === key(rival.startPosition));
    }));
    let differs = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const board = gameBoard(seed);
      const rival = board.players.find((player) => player.id === "p2")!;
      rival.objectiveIndex = rival.objectives.length;
      rival.position = { row: 4, col: 4 };
      const opponents = [{ id: "p2", objectivesCompleted: true }];
      const normal = planAiTurn(board, "p1", { difficulty: "normal", random: seededRandom(seed), opponents });
      const hard = planAiTurn(board, "p1", { difficulty: "hard", random: seededRandom(seed), opponents });
      if (keyOf(normal.insertion) === keyOf(hard.insertion) && normal.quarterTurns === hard.quarterTurns) continue;
      differs++;
      // Si hard se aparta del plan voraz es porque el voraz deja escapar al rival y el suyo no.
      expect(rivalEscapes(afterInsertion(board, normal), normal.insertion, "p2")).toBe(true);
      expect(rivalEscapes(afterInsertion(board, hard), hard.insertion, "p2")).toBe(false);
    }
    expect(differs).toBeGreaterThan(0);
  });

  it("hard juega como normal si ningún rival ha completado sus objetivos", () => {
    for (let seed = 1; seed <= 10; seed++) {
      const board = gameBoard(seed);
      const opponents = [{ id: "p2", objectivesCompleted: false }];
      expect(planAiTurn(board, "p1", { difficulty: "hard", random: seededRandom(seed), opponents }))
        .toEqual(planAiTurn(board, "p1", { difficulty: "normal", random: seededRandom(seed), opponents }));
    }
  });

  it("easy no rota la pieza adicional", () => {
    for (let seed = 1; seed <= 20; seed++) expect(planAiTurn(gameBoard(seed), "p1", { difficulty: "easy", random: seededRandom(seed) }).quarterTurns).toBe(0);
  });
});

describe("partida en solitario de la IA", () => {
  const objectIds = Array.from({ length: 7 }, (_, index) => `object-${index + 1}`);
  /**
   * Juega en solitario aplicando solo funciones del motor y devuelve el turno en que la IA puede escapar.
   * Con `withRival`, añade un rival inmóvil con los objetivos completados para que "hard" active su defensa.
   */
  const play = (seed: number, difficulty: AiDifficulty, withRival = false, maxTurns = 200) => {
    let board = addPlayer(generateBoard({ seed, objectIds, excludedObjectPositions: CORNERS }), token("ai", { row: 0, col: 0 }));
    board = assignObjectives(board, ["ai"], objectIds, 7);
    if (withRival) board = addPlayer(board, token("rival", { row: 8, col: 8 }, ["done"], 1));
    const opponents = withRival ? [{ id: "rival", objectivesCompleted: true }] : [];
    const random = seededRandom(seed);
    let lastInsertion: Insertion | undefined;
    for (let turn = 1; turn <= maxTurns; turn++) {
      const plan = planAiTurn(board, "ai", { difficulty, lastInsertion, random, opponents });
      expect(isReverseInsertion(lastInsertion, plan.insertion)).toBe(false);
      board = afterInsertion(board, plan);
      lastInsertion = plan.insertion;
      if (plan.destination) {
        board = movePlayer(board, "ai", plan.destination);
        board = collectCurrentObjective(board, "ai").board;
      }
      if (canEscape(board, "ai")) return turn;
    }
    return undefined;
  };

  it("completa una partida en solitario aplicando solo funciones del motor (normal)", () => {
    for (const seed of [1, 7, 13]) {
      const turns = play(seed, "normal");
      expect(turns).toBeDefined();
      expect(turns!).toBeLessThanOrEqual(40);
      expect(play(seed, "normal")).toBe(turns);
    }
  });

  // Regresión: con estas semillas la IA "normal" en solitario entraba en un ciclo y nunca escapaba.
  // Una propiedad sobre 1..60 tardaba ~31 s, así que se fijan solo las semillas que fallaban.
  it.each([16, 42, 27, 39, 41, 50, 60])("escapa en ≤ 80 turnos sin quedarse en un ciclo con la semilla %i (normal)", (seed) => {
    expect(play(seed, "normal", false, 80)).toBeDefined();
  });

  it.each([16, 42])("escapa en ≤ 80 turnos con la semilla %i aunque un rival haya completado sus objetivos (hard)", (seed) => {
    expect(play(seed, "hard", true, 80)).toBeDefined();
  });
});
