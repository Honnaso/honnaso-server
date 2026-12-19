import type { Ack, ParticipantId, SelfState } from '../contract.js';
import type { Config } from '../config.js';
import type { RoomRegistry } from '../room/registry.js';
import type { Room } from '../room/room.js';
import { ConnectionCounter, RateLimiter, clientIp } from '../safety/rate-limit.js';
import type { TypedServer } from './output.js';
import {
  isHostCommand,
  isJoinRequest,
  isTextPayload,
  isTurnPayload,
  operatorKeyMatches,
  reject,
  roomCodeMatches,
  safeAck,
} from './session.js';

type TypedSocket = Parameters<Parameters<TypedServer['on']>[1]>[0];

/**
 * Socket.IO 연결 처리. 이벤트 이름과 페이로드는 src/contract.ts를 따른다.
 * 입력을 검증한 뒤 room 메서드를 호출한다. 페이로드(채팅, 카드, 운영자 키 등)는 로그에 남기지 않는다.
 */
export function registerSocket(io: TypedServer, rooms: RoomRegistry, config: Config): void {
  const limiter = new RateLimiter(config.limits.eventsPerSecond, config.limits.eventBurst);
  const connections = new ConnectionCounter(config.limits.connectionsPerIp);

  // IP별 동시 연결 제한 (#13)
  io.use((socket, next) => {
    const ip = clientIp(socket.handshake.headers, socket.handshake.address);
    if (!connections.acquire(ip)) return next(new Error('rate_limited'));
    socket.data.ip = ip;
    socket.once('disconnect', () => connections.release(ip));
    next();
  });

  io.on('connection', (socket) => {
    // IP별 호출 제한 (#13). 넘치면 처리하지 않고 rate_limited로 답한다
    socket.use((packet, next) => {
      if (limiter.take(socket.data.ip ?? socket.handshake.address)) return next();
      const ack = packet[packet.length - 1];
      if (typeof ack === 'function') ack(reject('rate_limited'));
    });

    socket.on('room:join', (req, ackRaw) => {
      const ack = safeAck<SelfState>(ackRaw);
      if (!isJoinRequest(req)) return ack(reject('invalid_input'));
      const current = socket.data.session;
      if (current) {
        // 같은 탭(같은 연결)에서 운영자 키로 다시 입장하면 운영자로 인증한다 (#26). 그 밖의 재입장은 duplicate
        if (req.mode !== 'live' || req.operatorKey === undefined) return ack(reject('duplicate'));
        if (!roomCodeMatches(req.roomCode, config.roomCode)) return ack(reject('invalid_code'));
        if (!operatorKeyMatches(req.operatorKey, config.operatorKey)) return ack(reject('not_allowed'));
        if (current.room === rooms.live) return ack(rooms.live.promoteHost(current.participantId));
        // 혼자 체험 중이었으면 체험 방을 닫고 라이브 방에 운영자로 들어간다
        void socket.leave(current.room.channel);
        rooms.closeSolo(socket.id);
        socket.data.session = undefined;
      }

      let isHost = false;
      let room: Room;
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

    onTurn(socket, 'topic:redraw', (room, id, turn) => room.redrawTopic(id, turn));
    onTurn(socket, 'speech:start', (room, id, turn) => room.startSpeech(id, turn));
    onTurn(socket, 'speech:end', (room, id, turn) => room.endSpeech(id, turn));
    onTurn(socket, 'empathy:send', (room, id, turn) => room.sendEmpathy(id, turn));
    onTurn(socket, 'encore:request', (room, id, turn) => room.requestEncore(id, turn));
    onTurn(socket, 'encore:decline', (room, id, turn) => room.declineEncore(id, turn));
    onTurn(socket, 'stop:request', (room, id, turn) => room.requestStop(id, turn));

    socket.on('reaction:send', (req, ackRaw) => {
      if (!isTurnPayload(req) || typeof (req as { emoji?: unknown }).emoji !== 'string') {
        return safeAck(ackRaw)(reject('invalid_input'));
      }
      withSession(socket, ackRaw, (room, id) => room.sendReaction(id, req.turn, req.emoji));
    });


    socket.on('chat:send', (req, ackRaw) => {
      if (!isTextPayload(req)) return safeAck(ackRaw)(reject('invalid_input'));
      withSession(socket, ackRaw, (room, id) => room.chat(id, req.text));
    });

    socket.on('card:submit', (req, ackRaw) => {
      if (!isTextPayload(req)) return safeAck(ackRaw)(reject('invalid_input'));
      withSession(socket, ackRaw, (room, id) => room.submitCard(id, req.text));
    });

    socket.on('host:command', (req, ackRaw) => {
      if (!isHostCommand(req)) return safeAck(ackRaw)(reject('invalid_input'));
      withSession(socket, ackRaw, (room, id) => room.hostCommand(id, req));
    });

    socket.on('disconnect', () => {
      const session = socket.data.session;
      if (session) session.room.disconnect(session.participantId, socket.id);
      rooms.closeSolo(socket.id);
    });
  });
}

/** 입장한 현재 연결에서 온 요청만 방으로 넘긴다 */
export function withSession<T>(
  socket: TypedSocket,
  ackRaw: unknown,
  fn: (room: Room, id: ParticipantId) => Ack<T>,
): void {
  const ack = safeAck<T>(ackRaw);
  const session = socket.data.session;
  if (!session || session.room.disposed || !session.room.isCurrentConnection(session.participantId, socket.id)) {
    return ack(reject('not_joined'));
  }
  ack(fn(session.room, session.participantId));
}

type TurnEvent =
  | 'topic:redraw'
  | 'speech:start'
  | 'speech:end'
  | 'empathy:send'
  | 'encore:request'
  | 'encore:decline'
  | 'stop:request';

/** turn만 싣는 발언 관련 요청 */
function onTurn(socket: TypedSocket, event: TurnEvent, fn: (room: Room, id: ParticipantId, turn: number) => Ack): void {
  socket.on(event, (req: unknown, ackRaw: unknown) => {
    if (!isTurnPayload(req)) return safeAck(ackRaw)(reject('invalid_input'));
    withSession(socket, ackRaw, (room, id) => fn(room, id, req.turn));
  });
}
