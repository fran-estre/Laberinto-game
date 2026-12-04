export const TOKEN_PIECES = ["king", "queen", "rook", "bishop", "knight", "pawn"] as const;
export type TokenPiece = (typeof TOKEN_PIECES)[number];
export const DEFAULT_TOKEN_PIECE: TokenPiece = "knight";

export function isTokenPiece(value: unknown): value is TokenPiece {
  return TOKEN_PIECES.some((piece) => piece === value);
}
