import type { TokenPiece } from "@laberinto/engine";

/** U+FE0E fuerza la presentación como texto: sin él, el peón puede mostrarse como emoji. */
export const PIECE_LOOKS: Record<TokenPiece, { symbol: string; label: string }> = {
  king: { symbol: "♚︎", label: "Rey" },
  queen: { symbol: "♛︎", label: "Reina" },
  rook: { symbol: "♜︎", label: "Torre" },
  bishop: { symbol: "♝︎", label: "Alfil" },
  knight: { symbol: "♞︎", label: "Caballo" },
  pawn: { symbol: "♟︎", label: "Peón" }
};
