import { hasCompletedObjectives, type AiDifficulty, type PlayerToken, type Position } from "@laberinto/engine";

export type DoorState = "open" | "closed";
export interface Victory { winnerId: string; winnerName: string }

/** La puerta se abre al completar los objetivos de su dueño, esté donde esté su ficha. */
export function doorStateAt(players: PlayerToken[], door: Position): DoorState {
  const owner = players.find(({ startPosition }) => startPosition.row === door.row && startPosition.col === door.col);
  return owner && hasCompletedObjectives(owner) ? "open" : "closed";
}

export function victoryMessage(victory: Victory, playerId: string): string {
  return victory.winnerId === playerId
    ? "¡Victoria! Has escapado del laberinto."
    : `${victory.winnerName} ha escapado del laberinto y gana la partida.`;
}

export type GamePhase = "INSERTION" | "MOVEMENT" | "FINISHED";

export const DIFFICULTY_LABELS: Readonly<Record<AiDifficulty, string>> = {
  easy: "Fácil",
  normal: "Normal",
  hard: "Difícil",
};

/** Texto de la insignia de turno: propio, de un rival humano o de la computadora. */
export function turnLabel(
  activePlayer: { id: string; isAi: boolean } | undefined,
  myPlayerId: string | undefined,
  phase: GamePhase,
): string {
  if (phase === "FINISHED") return "PARTIDA TERMINADA";
  if (!activePlayer) return "";
  if (activePlayer.id === myPlayerId) return "TU TURNO";
  return activePlayer.isAi ? "LA COMPUTADORA ESTÁ PENSANDO…" : "TURNO DEL RIVAL";
}
