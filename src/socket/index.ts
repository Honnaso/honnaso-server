import type { Server } from 'socket.io';
import type { RoomRegistry } from '../room/registry.js';

/**
 * Socket.IO 연결 처리. 이벤트 이름과 페이로드는 src/contract.ts를 따른다.
 * 서버는 방의 전체 공개 상태 스냅샷을 room.channel로 브로드캐스트한다.
 * 이벤트 페이로드(채팅, 카드 등)는 로그에 남기지 않는다.
 */
export function registerSocket(io: Server, rooms: RoomRegistry): void {
  io.on('connection', (socket) => {
    socket.on('disconnect', () => {
      rooms.closeSolo(socket.id);
    });
  });
}
