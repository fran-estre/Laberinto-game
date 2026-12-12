import type { BoardState, PlayerToken } from "./types.js";

/** Objetivos por jugador según cuántos jugadores tiene la partida (RF-09). */
export type ObjectiveRules = Readonly<Record<number, number>>;

/** Menos objetivos con más jugadores para que la duración de la partida se mantenga parecida. */
export const OBJECTIVES_BY_PLAYER_COUNT: ObjectiveRules = { 2: 7, 3: 6, 4: 5 };

export function objectivesPerPlayer(playerCount: number, rules: ObjectiveRules = OBJECTIVES_BY_PLAYER_COUNT): number {
  const count = rules[playerCount];
  if (count === undefined) throw new Error(`Unsupported player count: ${playerCount}`);
  if (!Number.isInteger(count) || count < 1) throw new Error(`Invalid objective count for ${playerCount} players: ${count}`);
  return count;
}

export function totalObjectives(playerCount: number, rules: ObjectiveRules = OBJECTIVES_BY_PLAYER_COUNT): number {
  return playerCount * objectivesPerPlayer(playerCount, rules);
}

export interface ObjectiveProgress { collected: number; total: number }

export function objectiveProgress(player: PlayerToken): ObjectiveProgress {
  return { collected: Math.min(player.objectiveIndex, player.objectives.length), total: player.objectives.length };
}

export function assignObjectives(board: BoardState, playerIds: string[], objectIds: string[], count?: number): BoardState {
  if (playerIds.length === 0) return structuredClone(board);
  count ??= objectivesPerPlayer(playerIds.length);
  if (!Number.isInteger(count) || count < 1) throw new Error("Objective count must be a positive integer");
  if (new Set(playerIds).size !== playerIds.length) throw new Error("Player IDs must be unique");
  if (objectIds.length < playerIds.length * count) throw new Error("Not enough unique objects for all players");
  if (new Set(objectIds).size !== objectIds.length) throw new Error("Objective IDs must be unique");
  const result = structuredClone(board);
  const playersById = new Map(result.players.map((player) => [player.id, player]));
  const assigned = playerIds.map((id) => playersById.get(id));
  if (assigned.some((player) => !player)) throw new Error("Cannot assign objectives to an unknown player");
  let cursor = 0;
  for (let objectiveIndex = 0; objectiveIndex < count; objectiveIndex++) {
    for (const player of assigned as PlayerToken[]) player.objectives.push(objectIds[cursor++]!);
  }
  return result;
}

export function currentObjective(player: PlayerToken): string | undefined {
  return player.objectives[player.objectiveIndex];
}

export function hasCompletedObjectives(player: PlayerToken): boolean {
  return player.objectiveIndex >= player.objectives.length;
}

export function canEscape(board: BoardState, playerId: string): boolean {
  const player = board.players.find((candidate) => candidate.id === playerId);
  if (!player || !hasCompletedObjectives(player)) return false;
  return player.position.row === player.startPosition.row && player.position.col === player.startPosition.col;
}

export interface CollectionResult { board: BoardState; collected: boolean; objectId?: string }

export function collectCurrentObjective(board: BoardState, playerId: string): CollectionResult {
  const result = structuredClone(board);
  const player = result.players.find((candidate) => candidate.id === playerId);
  if (!player) throw new Error(`Player not found: ${playerId}`);
  const tile = result.tiles[player.position.row]?.[player.position.col];
  const target = currentObjective(player);
  if (!tile || !target || tile.objectId !== target) return { board, collected: false };
  const objectId = tile.objectId;
  delete tile.objectId;
  player.objectiveIndex += 1;
  return { board: result, collected: true, objectId };
}
