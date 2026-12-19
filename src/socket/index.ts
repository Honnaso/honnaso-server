import type { Config } from '../config.js';
import type { RoomRegistry } from '../room/registry.js';
import type { TypedServer } from './output.js';
import { isJoinRequest, operatorKeyMatches, reject, roomCodeMatches, safeAck } from './session.js';

/**
 * Socket.IO 연결 처리. 이벤트 이름과 페이로드는 src/contract.ts를 따른다.
 * 입력을 검증한 뒤 room 메서드를 호출한다. 페이로드(채팅, 카드, 운영자 키 등)는 로그에 남기지 않는다.
 */
export function registerSocket(io: TypedServer, rooms: RoomRegistry, config: Config): void {
  io.on('connection', (socket) => {
    socket.on('room:join', (req, ackRaw) => {
      const ack = safeAck<import('../contract.js').SelfState>(ackRaw);
      if (!isJoinRequest(req)) return ack(reject('invalid_input'));
      if (socket.data.session) return ack(reject('duplicate'));

      let isHost = false;
      let room;
      if (req.mode === 'live') {
        if (!roomCodeMatches(req.roomCode, config.roomCode)) return ack(reject('invalid_code'));
        if (req.operatorKey !== undefined) {
          if (!operatorKeyMatches(req.operatorKey, config.operatorKey)) return ack(reject('not_allowed'));
          isHost = true;
        }
        room = rooms.live;
      } else {
        room = rooms.openSolo(socket.id);
      }

      // 입장 직후 스냅샷을 받도록 채널에 먼저 들어간다
      void socket.join(room.channel);
      const res = room.join({ connectionId: socket.id, sessionToken: req.sessionToken, isHost });
      if (!res.ok) {
        void socket.leave(room.channel);
        if (room.mode === 'solo') rooms.closeSolo(socket.id);
        return ack(res);
      }
      socket.data.session = { room, participantId: res.data.participantId };
      ack(res);
    });

    socket.on('disconnect', () => {
      const session = socket.data.session;
      if (session) session.room.disconnect(session.participantId, socket.id);
      rooms.closeSolo(socket.id);
    });
  });
}
