import { addPlayer, assignObjectives, canEscape, collectCurrentObjective, DEFAULT_TOKEN_PIECE, findRoute, generateBoard, hasCompletedObjectives, insert, isAiDifficulty, isReverseInsertion, isTokenPiece, legalInsertions, movePlayer, objectiveProgress, planAiTurn, rotateSpare, shuffle, totalObjectives, type AiDifficulty, type AiTurnPlan, type BoardState, type Insertion, type PlayerToken, type Position, type TokenPiece } from "@laberinto/engine";
import type { PrivateGameState, PublicGameState, PublicPlayerState, PublicRoomState } from "./protocol.js";

type Phase = "INSERTION" | "MOVEMENT" | "FINISHED";
interface ServerPlayer extends PlayerToken { name: string; piece: TokenPiece; color: number; sessionToken: string; connected: boolean; ai?: { difficulty: AiDifficulty } }
interface Room { code: string; hostId: string; players: ServerPlayer[]; board?: BoardState; phase: Phase; activePlayerIndex: number; lastInsertion?: Insertion; aiPlan?: { playerId: string; plan: AiTurnPlan } }

/**
 * Resultado de un paso de la IA. `states` se emiten en orden como `game:state`, igual que tras
 * las acciones equivalentes de un humano. `routeLength` es el número de casillas recorridas y
 * `route`, la ruta completa (origen incluido) que anima el cliente.
 */
export type AiStepResult =
  | { kind: "insert"; playerId: string; states: PublicGameState[] }
  | { kind: "move"; playerId: string; states: PublicGameState[]; collected: boolean; victory?: { winnerId: string; winnerName: string }; routeLength: number; route?: Position[] }
  | { kind: "end"; playerId: string; states: PublicGameState[] };

const STARTS: Position[] = [{ row: 0, col: 0 }, { row: 0, col: 8 }, { row: 8, col: 0 }, { row: 8, col: 8 }];
const makeCode = () => Math.random().toString(36).slice(2, 7).toUpperCase();
const makeToken = () => crypto.randomUUID();

export class RoomManager {
  private readonly rooms = new Map<string, Room>();

  constructor(private readonly random: () => number = Math.random) {}

  createRoom(name: string) {
    const player = this.newPlayer(name, []);
    let code = makeCode(); while (this.rooms.has(code)) code = makeCode();
    const room: Room = { code, hostId: player.id, players: [player], phase: "INSERTION", activePlayerIndex: 0 };
    this.rooms.set(code, room);
    return { room: this.publicRoom(room), playerId: player.id, sessionToken: player.sessionToken };
  }

  joinRoom(code: string, name: string, sessionToken?: string) {
    const room = this.getRoom(code);
    const reconnect = sessionToken ? room.players.find((player) => !player.ai && player.sessionToken === sessionToken) : undefined;
    if (reconnect) { reconnect.connected = true; return { room: this.publicRoom(room), playerId: reconnect.id, sessionToken: reconnect.sessionToken }; }
    if (room.board || room.players.length >= 4) throw new Error("Room is not available");
    const player = this.newPlayer(name, room.players); room.players.push(player);
    return { room: this.publicRoom(room), playerId: player.id, sessionToken: player.sessionToken };
  }

  addAi(code: string, requesterId: string, difficulty: unknown) {
    const room = this.lobbyRoom(code, requesterId);
    if (!isAiDifficulty(difficulty)) throw new Error("Unknown AI difficulty");
    if (room.players.length >= 4) throw new Error("Room is full");
    // "Computadora N": el menor número libre entre los nombres de todos los jugadores de la sala.
    const used = new Set(room.players.map((player) => player.name));
    let number = 1; while (used.has(`Computadora ${number}`)) number++;
    const player: ServerPlayer = { ...this.newPlayer(`Computadora ${number}`, room.players), ai: { difficulty } };
    room.players.push(player);
    return { room: this.publicRoom(room), playerId: player.id };
  }

  removeAi(code: string, requesterId: string, aiId: string) {
    const room = this.lobbyRoom(code, requesterId);
    const index = room.players.findIndex((player) => player.id === aiId);
    if (index === -1 || !room.players[index]!.ai) throw new Error("Computer player not found");
    room.players.splice(index, 1);
    // Las esquinas dependen del orden de entrada: se recalculan para que sigan siendo únicas
    // y para que el siguiente en unirse (índice = número de jugadores) reciba la esquina libre.
    room.players.forEach((player, playerIndex) => { player.startPosition = { ...STARTS[playerIndex]! }; player.position = { ...STARTS[playerIndex]! }; });
    return this.publicRoom(room);
  }

  choosePiece(code: string, playerId: string, piece: unknown) {
    const room = this.getRoom(code);
    if (room.board) throw new Error("The piece cannot be changed after the game starts");
    if (!isTokenPiece(piece)) throw new Error("Unknown piece");
    const player = room.players.find((candidate) => candidate.id === playerId);
    if (!player) throw new Error("Player not found");
    player.piece = piece;
  }

  start(code: string, requesterId: string) {
    const room = this.getRoom(code);
    if (room.hostId !== requesterId) throw new Error("Only the host can start the game");
    if (room.players.length < 2) throw new Error("At least two players are required");
    const objectIds = Array.from({ length: totalObjectives(room.players.length) }, (_, index) => `object-${index + 1}`);
    let board = generateBoard({ seed: Math.floor(this.random() * 0x100000000), objectIds, excludedObjectPositions: STARTS });
    for (const player of room.players) board = addPlayer(board, player);
    // Los identificadores son visibles en el tablero: barajarlos impide deducir los objetivos rivales.
    const assignmentOrder = [...objectIds];
    shuffle(assignmentOrder, this.random);
    board = assignObjectives(board, room.players.map((player) => player.id), assignmentOrder);
    room.players = room.players.map((player) => ({ ...player, ...board.players.find((candidate) => candidate.id === player.id)! }));
    room.board = board; room.phase = "INSERTION"; room.activePlayerIndex = 0; room.lastInsertion = undefined;
    return this.gameState(room);
  }

  rotate(code: string, playerId: string, quarterTurns = 1) { const room = this.activeRoom(code, playerId, "INSERTION"); room.board = rotateSpare(room.board!, quarterTurns); return this.gameState(room); }

  doInsert(code: string, playerId: string, insertion: Insertion) {
    const room = this.activeRoom(code, playerId, "INSERTION");
    if (isReverseInsertion(room.lastInsertion, insertion)) throw new Error("The reverse insertion is forbidden");
    room.board = insert(room.board!, insertion); room.lastInsertion = insertion; room.phase = "MOVEMENT";
    this.syncPlayerPositions(room);
    return this.gameState(room);
  }

  move(code: string, playerId: string, destination: Position) {
    const room = this.activeRoom(code, playerId, "MOVEMENT");
    this.syncBoardPositions(room);
    // Ruta previa al movimiento (origen incluido): el servidor la usa para esperar a la animación del cliente.
    const origin = room.board!.players.find((candidate) => candidate.id === playerId)?.position;
    const route = (origin && findRoute(room.board!, origin, destination)) ?? [];
    room.board = movePlayer(room.board!, playerId, destination);
    const collection = collectCurrentObjective(room.board, playerId); room.board = collection.board;
    const player = room.players.find((candidate) => candidate.id === playerId)!;
    Object.assign(player, room.board.players.find((candidate) => candidate.id === playerId)!);
    if (canEscape(room.board, playerId)) room.phase = "FINISHED";
    else if (collection.collected) {
      room.phase = "INSERTION";
      room.activePlayerIndex = (room.activePlayerIndex + 1) % room.players.length;
    } else room.phase = "MOVEMENT";
    return { state: this.gameState(room), privateState: this.privateStateFor(code, playerId), victory: room.phase === "FINISHED" ? { winnerId: playerId, winnerName: player.name } : undefined, collected: collection.collected, route };
  }

  endTurn(code: string, playerId: string) {
    const room = this.activeRoom(code, playerId, "MOVEMENT");
    room.phase = "INSERTION";
    room.activePlayerIndex = (room.activePlayerIndex + 1) % room.players.length;
    return this.gameState(room);
  }

  /** Id de la IA a la que le toca jugar, o `undefined` si no hay partida en curso o el turno es humano. */
  activeAiId(code: string): string | undefined {
    const room = this.getRoom(code);
    if (!room.board || room.phase === "FINISHED") return undefined;
    const active = room.players[room.activePlayerIndex];
    return active?.ai ? active.id : undefined;
  }

  /**
   * Ejecuta un paso de la IA en turno usando las mismas acciones validadas que un humano.
   * INSERTION: planifica el turno, rota e inserta. MOVEMENT: mueve según el plan y, si no recogió
   * ni escapó, termina el turno. Devuelve `undefined` si no es turno de una IA.
   */
  aiStep(code: string): AiStepResult | undefined {
    const playerId = this.activeAiId(code);
    if (!playerId) return undefined;
    const room = this.getRoom(code);
    const ai = room.players.find((player) => player.id === playerId)!;
    if (room.phase === "INSERTION") {
      // Solo información pública de los rivales: se ocultan sus objetivos al planificador.
      const board: BoardState = { ...room.board!, players: room.board!.players.map((player) => player.id === playerId ? player : { ...player, objectives: [], objectiveIndex: 0 }) };
      const opponents = room.players.filter((player) => player.id !== playerId).map((player) => ({ id: player.id, objectivesCompleted: hasCompletedObjectives(player) }));
      const plan = planAiTurn(board, playerId, { difficulty: ai.ai!.difficulty, lastInsertion: room.lastInsertion, random: this.random, opponents });
      room.aiPlan = { playerId, plan };
      const states: PublicGameState[] = [];
      if (plan.quarterTurns !== 0) states.push(this.rotate(code, playerId, plan.quarterTurns));
      states.push(this.doInsert(code, playerId, plan.insertion));
      return { kind: "insert", playerId, states };
    }
    const plan = room.aiPlan?.playerId === playerId ? room.aiPlan.plan : undefined;
    room.aiPlan = undefined;
    if (!plan?.destination) return { kind: "end", playerId, states: [this.endTurn(code, playerId)] };
    const route = findRoute(room.board!, ai.position, plan.destination);
    const result = this.move(code, playerId, plan.destination);
    const states = [result.state];
    if (!result.collected && !result.victory) states.push(this.endTurn(code, playerId));
    return { kind: "move", playerId, states, collected: result.collected, victory: result.victory, routeLength: route ? route.length - 1 : 0, ...(route ? { route } : {}) };
  }

  /** Recuperación tras un error de la IA: inserta si hace falta y termina el turno para no bloquear la partida. */
  aiFallback(code: string): AiStepResult | undefined {
    const playerId = this.activeAiId(code);
    if (!playerId) return undefined;
    const room = this.getRoom(code);
    room.aiPlan = undefined;
    const states: PublicGameState[] = [];
    if (room.phase === "INSERTION") states.push(this.doInsert(code, playerId, legalInsertions(room.lastInsertion)[0]!));
    states.push(this.endTurn(code, playerId));
    return { kind: "end", playerId, states };
  }

  getRoomState(code: string) { return this.publicRoom(this.getRoom(code)); }
  getPrivateState(code: string, playerId: string) { return this.privateStateFor(code, playerId); }
  getPlayerIds(code: string) { return this.getRoom(code).players.map((player) => player.id); }

  private privateStateFor(code: string, playerId: string): PrivateGameState { const player = this.getRoom(code).players.find((candidate) => candidate.id === playerId); if (!player) throw new Error("Player not found"); const progress = objectiveProgress(player); return { currentObjective: player.objectives[player.objectiveIndex], objectiveIndex: progress.collected, objectiveTotal: progress.total }; }
  private syncPlayerPositions(room: Room) { for (const player of room.players) { const boardPlayer = room.board?.players.find((candidate) => candidate.id === player.id); if (boardPlayer) player.position = { ...boardPlayer.position }; } }
  private syncBoardPositions(room: Room) { for (const player of room.players) { const boardPlayer = room.board?.players.find((candidate) => candidate.id === player.id); if (boardPlayer) boardPlayer.position = { ...player.position }; } }
  private activeRoom(code: string, playerId: string, phase: Phase) { const room = this.getRoom(code); if (!room.board || room.phase !== phase) throw new Error(`Action is not valid during ${room.phase}`); if (room.players[room.activePlayerIndex]!.id !== playerId) throw new Error("It is not your turn"); return room; }
  private lobbyRoom(code: string, requesterId: string) {
    const room = this.getRoom(code);
    if (room.hostId !== requesterId) throw new Error("Only the host can manage computer players");
    if (room.board) throw new Error("Computer players cannot be changed after the game starts");
    return room;
  }
  private getRoom(code: string) { const room = this.rooms.get(code.toUpperCase()); if (!room) throw new Error("Room not found"); return room; }
  private newPlayer(name: string, others: ServerPlayer[]): ServerPlayer {
    const index = others.length;
    const startPosition = STARTS[index]!;
    // Hay un color por cada posición inicial; se elige al azar entre los que nadie usa en la sala.
    const freeColors = STARTS.map((_, color) => color).filter((color) => !others.some((player) => player.color === color));
    const color = freeColors[Math.floor(this.random() * freeColors.length)]!;
    return { id: crypto.randomUUID(), name: name.trim() || `Player ${index + 1}`, piece: DEFAULT_TOKEN_PIECE, color, position: { ...startPosition }, startPosition, objectives: [], objectiveIndex: 0, sessionToken: makeToken(), connected: true };
  }
  private publicPlayer(player: ServerPlayer): PublicPlayerState { const progress = objectiveProgress(player); return { id: player.id, name: player.name, piece: player.piece, color: player.color, position: player.position, connected: player.connected, objectivesCollected: progress.collected, objectivesTotal: progress.total, isAi: Boolean(player.ai), ...(player.ai ? { difficulty: player.ai.difficulty } : {}) }; }
  private publicRoom(room: Room): PublicRoomState { return { code: room.code, hostId: room.hostId, started: Boolean(room.board), players: room.players.map((player) => this.publicPlayer(player)) }; }
  private gameState(room: Room): PublicGameState { return { code: room.code, phase: room.phase, activePlayerId: room.players[room.activePlayerIndex]!.id, lastInsertion: room.lastInsertion, players: room.players.map((player) => this.publicPlayer(player)), board: room.board!.tiles, spare: room.board!.spare }; }
}
