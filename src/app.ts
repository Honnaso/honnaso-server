import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import { Server } from 'socket.io';
import type { Config } from './config.js';
import { content } from './content/index.js';
import { registerHealth } from './http/health.js';
import { RoomRegistry } from './room/registry.js';
import { SANTA_TIMING } from './room/room.js';
import { SoloDirector, SOLO_SETTINGS } from './solo/director.js';
import { registerSocket } from './socket/index.js';
import { socketOutput, type TypedServer } from './socket/output.js';

export interface App {
  http: FastifyInstance;
  io: TypedServer;
  rooms: RoomRegistry;
}

export interface BuildOptions {
  /** 테스트에서 로그를 받아 보기 위한 출력 */
  logStream?: { write(line: string): void };
}

export async function buildApp(config: Config, options: BuildOptions = {}): Promise<App> {
  // 요청 본문은 로그에 남기지 않는다 (fastify 기본 로거는 method/url/status만 기록).
  // 소켓 이벤트 페이로드(채팅, 카드, 운영자 키)는 어디에도 로그로 남기지 않는다 (#13).
  const http = Fastify({
    logger: options.logStream
      ? { level: config.logLevel, stream: options.logStream }
      : { level: config.logLevel },
  });

  await http.register(cors, { origin: config.clientOrigins });
  registerHealth(http);

  const io: TypedServer = new Server(http.server, {
    cors: { origin: config.clientOrigins },
    maxHttpBufferSize: config.limits.maxMessageBytes,
  });
  const rooms = new RoomRegistry({
    content,
    roomCode: config.roomCode,
    output: socketOutput(io),
    liveSettings: { speechMs: config.speechSeconds * 1000, ...SANTA_TIMING },
    soloSettings: { ...SANTA_TIMING, ...SOLO_SETTINGS },
    soloDriver: (room) => new SoloDirector(room),
  });
  registerSocket(io, rooms, config);

  http.addHook('preClose', async () => {
    io.disconnectSockets(true);
    io.engine.close();
  });
  http.addHook('onClose', async () => {
    rooms.dispose();
  });

  return { http, io, rooms };
}
