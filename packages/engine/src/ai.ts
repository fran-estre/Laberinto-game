import { insert, legalInsertions, rotateSpare, shiftPosition } from "./board.js";
import { reachable } from "./movement.js";
import { BOARD_SIZE, type BoardState, type Insertion, type PlayerToken, type Position, type TileShape } from "./types.js";

export type AiDifficulty = "easy" | "normal" | "hard";
export const AI_DIFFICULTIES: readonly AiDifficulty[] = Object.freeze(["easy", "normal", "hard"] as const);

export function isAiDifficulty(value: unknown): value is AiDifficulty {
  return AI_DIFFICULTIES.some((difficulty) => difficulty === value);
}

/** Turno completo de la IA. Sin `destination`, la IA termina el turno sin mover su ficha. */
export interface AiTurnPlan { quarterTurns: 0 | 1 | 2 | 3; insertion: Insertion; destination?: Position }

export interface AiOpponentInfo { id: string; objectivesCompleted: boolean }

export interface AiPlanOptions {
  difficulty: AiDifficulty;
  lastInsertion?: Insertion;
  /** Fuente de aleatoriedad en [0, 1); inyectada para que el resultado sea reproducible. */
  random: () => number;
  /** Información pública de los rivales. Nunca se leen los objetivos de otros jugadores. */
  opponents?: ReadonlyArray<AiOpponentInfo>;
}

type QuarterTurns = AiTurnPlan["quarterTurns"];

interface Candidate {
  quarterTurns: QuarterTurns;
  insertion: Insertion;
  board: BoardState;
  destination: Position;
  /** Destino distinto de la casilla actual, o casilla actual con objetivo que recoger. */
  mustMove: boolean;
  escapes: boolean;
  score: number;
  /** Casillas alcanzables tras la inserción (orden BFS desde la posición de la IA). */
  zone: Position[];
  reachSize: number;
  tieBreak: number;
}

const ESCAPE_SCORE = 1_000_000;
const COLLECT_SCORE = 100_000;
/** Peor que cualquier distancia toroidal posible (máximo 8 en un tablero 9×9). */
const SPARE_PENALTY = BOARD_SIZE;
const EASY_RANDOM_PROBABILITY = 0.35;
const EASY_TOP = 3;
const HARD_TOP = 8;
/**
 * Presupuesto de evaluaciones (inserción + BFS) para el análisis de amenazas de "hard".
 * Se acota por número de evaluaciones y no por reloj para mantener el determinismo.
 * Peor caso: 8 candidatos × 3 rivales × 60 respuestas (15 inserciones legales × hasta 4
 * rotaciones) = 1440; el tope lo deja por debajo.
 */
const HARD_EVALUATION_BUDGET = 1_200;
/** Acciones (de las mejores según la capa 1) que se miran un turno más cuando ninguna recoge. */
const LOOKAHEAD_ACTIONS = 3;
/**
 * Presupuesto de inserciones simuladas (inserción + BFS) de esa segunda capa: cubre
 * LOOKAHEAD_ACTIONS acciones × 15 inserciones × hasta 4 rotaciones.
 */
const LOOKAHEAD_BUDGET = LOOKAHEAD_ACTIONS * 60;
/** Margen de puntuación para desempatar al azar si la segunda capa no encuentra nada (rompe ciclos). */
const FALLBACK_SCORE_MARGIN = 1;

const samePosition = (a: Position, b: Position) => a.row === b.row && a.col === b.col;
const cellKey = (position: Position) => position.row * BOARD_SIZE + position.col;

/**
 * Distancia toroidal ignorando paredes (mínimo de |d| y 9 − |d| por eje).
 * Se ignoran las paredes porque el tablero cambia en cada inserción: como estimación a
 * medio plazo es tan útil como un BFS con paredes y mucho más barata.
 */
export function toroidalDistance(a: Position, b: Position): number {
  const axis = (from: number, to: number) => { const delta = Math.abs(from - to); return Math.min(delta, BOARD_SIZE - delta); };
  return axis(a.row, b.row) + axis(a.col, b.col);
}

function rotationsFor(shape: TileShape): QuarterTurns[] {
  if (shape === "I") return [0, 1];
  if (shape === "CROSS") return [0];
  return [0, 1, 2, 3];
}

function findObjective(board: BoardState, objectId: string): Position | undefined {
  for (let row = 0; row < board.tiles.length; row++) {
    const line = board.tiles[row]!;
    for (let col = 0; col < line.length; col++) if (line[col]!.objectId === objectId) return { row, col };
  }
  return undefined;
}

function tokenOf(board: BoardState, playerId: string): PlayerToken {
  const player = board.players.find((candidate) => candidate.id === playerId);
  if (!player) throw new Error(`Player not found: ${playerId}`);
  return player;
}

/** Evalúa una acción (rotación + inserción) y elige su mejor destino. */
function evaluate(rotated: BoardState, playerId: string, quarterTurns: QuarterTurns, insertion: Insertion, random: () => number): Candidate {
  const next = insert(rotated, insertion);
  const me = tokenOf(next, playerId);
  const target = me.objectives[me.objectiveIndex];
  const completed = target === undefined;
  const goal = completed ? me.startPosition : findObjective(next, target);
  const zone = reachable(next, me.position);
  let best: { destination: Position; score: number; escapes: boolean; collects: boolean } | undefined;
  // `reachable` devuelve las casillas en orden BFS: ante empate se queda el destino más cercano.
  for (const destination of zone) {
    let score: number;
    let escapes = false;
    let collects = false;
    if (goal && samePosition(destination, goal)) {
      escapes = completed; collects = !completed;
      score = completed ? ESCAPE_SCORE : COLLECT_SCORE;
    } else score = goal ? -toroidalDistance(destination, goal) : -SPARE_PENALTY;
    if (!best || score > best.score) best = { destination, score, escapes, collects };
  }
  const chosen = best!;
  return {
    quarterTurns, insertion, board: next,
    destination: chosen.destination,
    mustMove: chosen.collects || chosen.escapes || !samePosition(chosen.destination, me.position),
    escapes: chosen.escapes,
    score: chosen.score,
    zone,
    reachSize: zone.length,
    tieBreak: random()
  };
}

const compareCandidates = (a: Candidate, b: Candidate) => b.score - a.score || b.reachSize - a.reachSize || a.tieBreak - b.tieBreak;

/** Meta actual de la IA: su objetivo (si está en el tablero) o su puerta si ya los completó todos. */
function goalOf(board: BoardState, playerId: string): Position | undefined {
  const me = tokenOf(board, playerId);
  const target = me.objectives[me.objectiveIndex];
  return target === undefined ? me.startPosition : findObjective(board, target);
}

interface Lookahead { source: Candidate; candidate: Candidate; wins: number; distance: number }

/**
 * Segunda capa propia: para cada destino de la zona de `candidate`, cuenta cuántas acciones del
 * turno siguiente (rotación + inserción legal tras la nuestra) conectarían ese destino con la meta.
 * Supone que nadie mueve el tablero entre medias (exacto en solitario; estimación con rivales).
 * El tablero tras cada respuesta no depende del destino elegido (mover la ficha no cambia piezas),
 * así que basta un BFS desde la meta por respuesta y desplazar cada destino con `shiftPosition`.
 * Devuelve `undefined` si no cabe en el presupuesto.
 */
function lookahead(candidate: Candidate, playerId: string, budget: { remaining: number }): Lookahead | undefined {
  const board = candidate.board;
  const me = tokenOf(board, playerId);
  const target = me.objectives[me.objectiveIndex];
  const rotations = rotationsFor(board.spare.shape);
  const responses = legalInsertions(candidate.insertion);
  if (budget.remaining < rotations.length * responses.length) return undefined;
  budget.remaining -= rotations.length * responses.length;
  const wins = new Array<number>(candidate.zone.length).fill(0);
  for (const quarterTurns of rotations) {
    const rotated = rotateSpare(board, quarterTurns);
    for (const response of responses) {
      const after = insert(rotated, response);
      const goal = target === undefined ? me.startPosition : findObjective(after, target);
      if (!goal) continue;
      const connected = new Set(reachable(after, goal).map(cellKey));
      candidate.zone.forEach((cell, index) => { if (connected.has(cellKey(shiftPosition(cell, response)))) wins[index]! += 1; });
    }
  }
  const goalNow = goalOf(board, playerId);
  const distanceOf = (cell: Position) => (goalNow ? toroidalDistance(cell, goalNow) : SPARE_PENALTY);
  let best = 0;
  // Más respuestas ganadoras; a igualdad, más cerca de la meta; después, el orden BFS (más cercano).
  for (let index = 1; index < wins.length; index++) {
    const cell = candidate.zone[index]!;
    if (wins[index]! > wins[best]! || (wins[index] === wins[best] && distanceOf(cell) < distanceOf(candidate.zone[best]!))) best = index;
  }
  const destination = candidate.zone[best]!;
  return {
    source: candidate,
    candidate: { ...candidate, destination, mustMove: !samePosition(destination, me.position) },
    wins: wins[best]!,
    distance: distanceOf(destination)
  };
}

/**
 * Orden de preferencia de las acciones cuando ninguna recoge ni escapa: primero la que deja más
 * respuestas ganadoras para el turno siguiente. Si ninguna deja alguna, elige al azar entre las
 * de puntuación cercana a la mejor para no repetir indefinidamente la misma jugada.
 */
function rankWithoutCollecting(candidates: Candidate[], playerId: string, random: () => number): Candidate[] {
  const budget = { remaining: LOOKAHEAD_BUDGET };
  const looked: Lookahead[] = [];
  for (const candidate of candidates.slice(0, LOOKAHEAD_ACTIONS)) {
    const result = lookahead(candidate, playerId, budget);
    if (result) looked.push(result);
  }
  looked.sort((a, b) => b.wins - a.wins || a.distance - b.distance || compareCandidates(a.candidate, b.candidate));
  const first = looked[0];
  if (first && first.wins > 0) return [first.candidate, ...candidates.filter((candidate) => candidate !== first.source)];
  const close = candidates.filter((candidate) => candidate.score >= candidates[0]!.score - FALLBACK_SCORE_MARGIN);
  const pick = close[Math.floor(random() * close.length)]!;
  return [pick, ...candidates.filter((candidate) => candidate !== pick)];
}

function toPlan(candidate: Candidate): AiTurnPlan {
  return {
    quarterTurns: candidate.quarterTurns,
    insertion: { ...candidate.insertion },
    ...(candidate.mustMove ? { destination: { ...candidate.destination } } : {})
  };
}

/**
 * ¿Puede algún rival que ya completó sus objetivos llegar a su puerta con alguna respuesta?
 * Simplificación: se supone que el rival responde justo después (prohibida solo la inversa de
 * nuestra inserción). Devuelve `undefined` si el presupuesto se agota antes de verificarla entera.
 */
function threatens(board: BoardState, myInsertion: Insertion, rivals: ReadonlyArray<PlayerToken>, budget: { remaining: number }): boolean | undefined {
  const responses = legalInsertions(myInsertion);
  const rotations = rotationsFor(board.spare.shape);
  for (const rival of rivals) {
    for (const quarterTurns of rotations) {
      const rotated = rotateSpare(board, quarterTurns);
      for (const response of responses) {
        if (budget.remaining <= 0) return undefined;
        budget.remaining -= 1;
        const after = insert(rotated, response);
        const token = tokenOf(after, rival.id);
        if (reachable(after, token.position).some((cell) => samePosition(cell, token.startPosition))) return true;
      }
    }
  }
  return false;
}

/**
 * Planifica un turno completo de la IA con una búsqueda voraz de una capa.
 * Función pura: no muta `board` y solo depende de sus argumentos (incluido `random`).
 */
export function planAiTurn(board: BoardState, playerId: string, options: AiPlanOptions): AiTurnPlan {
  const { difficulty, lastInsertion, random } = options;
  if (!isAiDifficulty(difficulty)) throw new Error(`Unknown AI difficulty: ${String(difficulty)}`);
  const me = tokenOf(board, playerId);
  const insertions = legalInsertions(lastInsertion);
  const rotations = difficulty === "easy" ? [0 as const] : rotationsFor(board.spare.shape);

  if (difficulty === "easy" && random() < EASY_RANDOM_PROBABILITY) {
    // Acción legal al azar: inserción y destino alcanzable aleatorios, sin rotar.
    const insertion = insertions[Math.floor(random() * insertions.length)]!;
    const next = insert(board, insertion);
    const moved = tokenOf(next, playerId);
    const zone = reachable(next, moved.position);
    const destination = zone[Math.floor(random() * zone.length)]!;
    const target = moved.objectives[moved.objectiveIndex];
    const scores = target === undefined
      ? samePosition(destination, me.startPosition)
      : next.tiles[destination.row]![destination.col]!.objectId === target;
    const stays = samePosition(destination, moved.position) && !scores;
    return { quarterTurns: 0, insertion: { ...insertion }, ...(stays ? {} : { destination: { ...destination } }) };
  }

  const candidates: Candidate[] = [];
  for (const quarterTurns of rotations) {
    const rotated = rotateSpare(board, quarterTurns);
    for (const insertion of insertions) candidates.push(evaluate(rotated, playerId, quarterTurns, insertion, random));
  }
  candidates.sort(compareCandidates);

  if (difficulty === "easy") return toPlan(candidates[Math.floor(random() * Math.min(EASY_TOP, candidates.length))]!);
  // Ninguna acción recoge ni escapa: la capa voraz se estanca (p. ej. a distancia 1 tras una pared),
  // así que se reordena mirando el turno siguiente.
  const ranked = candidates[0]!.score >= COLLECT_SCORE ? candidates : rankWithoutCollecting(candidates, playerId, random);
  if (difficulty === "normal" || ranked[0]!.escapes) return toPlan(ranked[0]!);

  // "hard": entre las mejores, penaliza las que dejan escapar a un rival en la siguiente respuesta.
  const completedIds = new Set((options.opponents ?? []).filter((opponent) => opponent.objectivesCompleted && opponent.id !== playerId).map((opponent) => opponent.id));
  if (completedIds.size === 0) return toPlan(ranked[0]!);
  const budget = { remaining: HARD_EVALUATION_BUDGET };
  // Los candidatos van ordenados: el primero verificado por completo como seguro es el mejor seguro.
  // Si el presupuesto se agota a mitad de uno, no se da por seguro y se cae en `ranked[0]`.
  for (const candidate of ranked.slice(0, HARD_TOP)) {
    const rivals = candidate.board.players.filter((player) => completedIds.has(player.id));
    const threat = threatens(candidate.board, candidate.insertion, rivals, budget);
    if (threat === undefined) break;
    if (!threat) return toPlan(candidate);
  }
  return toPlan(ranked[0]!);
}
