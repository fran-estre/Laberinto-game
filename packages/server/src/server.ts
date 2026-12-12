import { createServer } from "node:http";
import { Server } from "socket.io";
import { RoomManager } from "./roomManager.js";
import { createAiScheduler, moveAnimationMs } from "./aiScheduler.js";
import type { ClientToServerEvents, PublicGameState, ServerToClientEvents } from "./protocol.js";

const httpServer = createServer();
const io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer, { cors: { origin: true } });
const manager = new RoomManager();
const sessions = new Map<string, { code: string; playerId: string; sessionToken: string }>();

const emitGameState = (code: string, state: PublicGameState) => io.to(code).emit("game:state", state);
const emitPrivateStates = (code: string) => {
  for (const current of io.sockets.sockets.values()) {
    const session = sessions.get(current.id);
    if (session?.code === code) current.emit("game:private-state", manager.getPrivateState(code, session.playerId));
  }
};

const scheduler = createAiScheduler({
  manager,
  // La inserción se anima durante 3 s en el cliente; tras mover, el planificador espera según la ruta (`moveAnimationMs`).
  delays: { baseMs: 700, perStepMs: 500, afterInsertMs: 3300 },
  setTimer: (callback, ms) => setTimeout(callback, ms),
  clearTimer: (timer) => clearTimeout(timer),
  onStep: (code, result) => {
    for (const state of result.states) emitGameState(code, state);
    if (result.kind !== "insert") emitPrivateStates(code);
    if (result.kind === "move" && result.victory) io.to(code).emit("game:victory", result.victory);
  }
});

io.on("connection", (socket) => {
  const fail = (error: unknown) => socket.emit("error", { message: error instanceof Error ? error.message : "Unexpected error" });
  const broadcastRoom = (code: string) => io.to(code).emit("room:state", manager.getRoomState(code));

  socket.on("room:create", ({ name }) => { try { const result = manager.createRoom(name); sessions.set(socket.id, { code: result.room.code, playerId: result.playerId, sessionToken: result.sessionToken }); socket.join(result.room.code); socket.emit("room:created", { code: result.room.code, playerId: result.playerId, sessionToken: result.sessionToken }); broadcastRoom(result.room.code); } catch (error) { fail(error); } });
  socket.on("room:join", ({ code, name, sessionToken }) => { try { const result = manager.joinRoom(code, name, sessionToken); sessions.set(socket.id, { code: result.room.code, playerId: result.playerId, sessionToken: result.sessionToken }); socket.join(result.room.code); socket.emit("room:created", { code: result.room.code, playerId: result.playerId, sessionToken: result.sessionToken }); broadcastRoom(result.room.code); } catch (error) { fail(error); } });
  socket.on("player:piece", (payload) => { try { const session = sessions.get(socket.id); if (!session) throw new Error("Join a room first"); manager.choosePiece(session.code, session.playerId, payload.piece); broadcastRoom(session.code); } catch (error) { fail(error); } });
  socket.on("room:add-ai", (payload) => { try { const session = sessions.get(socket.id); if (!session) throw new Error("Join a room first"); manager.addAi(session.code, session.playerId, payload?.difficulty); broadcastRoom(session.code); } catch (error) { fail(error); } });
  socket.on("room:remove-ai", (payload) => { try { const session = sessions.get(socket.id); if (!session) throw new Error("Join a room first"); manager.removeAi(session.code, session.playerId, String(payload?.playerId)); broadcastRoom(session.code); } catch (error) { fail(error); } });
  socket.on("room:start", () => { try { const session = sessions.get(socket.id); if (!session) throw new Error("Join a room first"); emitGameState(session.code, manager.start(session.code, session.playerId)); emitPrivateStates(session.code); scheduler.schedule(session.code); } catch (error) { fail(error); } });
  socket.on("game:rotate", ({ quarterTurns }) => { try { const session = sessions.get(socket.id); if (!session) throw new Error("Join a room first"); emitGameState(session.code, manager.rotate(session.code, session.playerId, quarterTurns)); } catch (error) { fail(error); } });
  socket.on("game:insert", ({ insertion }) => { try { const session = sessions.get(socket.id); if (!session) throw new Error("Join a room first"); emitGameState(session.code, manager.doInsert(session.code, session.playerId, insertion)); scheduler.schedule(session.code); } catch (error) { fail(error); } });
  socket.on("game:move", ({ destination }) => { try { const session = sessions.get(socket.id); if (!session) throw new Error("Join a room first"); const result = manager.move(session.code, session.playerId, destination); emitGameState(session.code, result.state); socket.emit("game:private-state", result.privateState); if (result.collected && !result.victory) emitPrivateStates(session.code); if (result.victory) io.to(session.code).emit("game:victory", result.victory); scheduler.schedule(session.code, moveAnimationMs(result.route)); } catch (error) { fail(error); } });
  socket.on("turn:end", () => { try { const session = sessions.get(socket.id); if (!session) throw new Error("Join a room first"); emitGameState(session.code, manager.endTurn(session.code, session.playerId)); emitPrivateStates(session.code); scheduler.schedule(session.code); } catch (error) { fail(error); } });
});

const port = Number(process.env.PORT ?? 3001);
httpServer.listen(port, () => console.log(`Laberinto server listening on http://localhost:${port}`));
