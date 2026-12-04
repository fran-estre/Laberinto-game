import { hasCompletedObjectives, type PlayerToken, type Position } from "@laberinto/engine";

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
