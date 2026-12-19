import type { Server } from 'socket.io';
import type { ClientToServerEvents, ServerToClientEvents } from '../contract.js';
import type { RoomOutput } from '../room/room.js';
import type { SocketData } from './session.js';

export type TypedServer = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

type AnyEmit = (event: string, ...args: unknown[]) => boolean;

/** 방 출력을 Socket.IO로 보낸다. 참가자 연결 id는 socket id이고, 봇은 연결이 없어 아무 데도 가지 않는다. */
export function socketOutput(io: TypedServer): RoomOutput {
  return {
    changed(room) {
      io.to(room.channel).emit('room:state', room.snapshot());
      for (const m of room.members()) {
        const self = room.selfState(m.id);
        if (m.connectionId && self) io.to(m.connectionId).emit('self:state', self);
      }
    },
    send(room, to, event, ...args) {
      const connectionId = room.member(to)?.connectionId;
      if (!connectionId) return;
      (io.to(connectionId).emit as unknown as AnyEmit)(event, ...args);
    },
    broadcast(room, event, ...args) {
      (io.to(room.channel).emit as unknown as AnyEmit)(event, ...args);
    },
  };
}
