import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import { Server } from 'socket.io';
import type { Config } from './config.js';
import { content } from './content/index.js';
import { registerHealth } from './http/health.js';
import { RoomRegistry } from './room/registry.js';
import { registerSocket } from './socket/index.js';
import { socketOutput, type TypedServer } from './socket/output.js';

export interface App {
  http: FastifyInstance;
  io: TypedServer;
  rooms: RoomRegistry;
}

export async function buildApp(config: Config): Promise<App> {
  // 요청 본문은 로그에 남기지 않는다 (fastify 기본 로거는 method/url/status만 기록).
  const http = Fastify({ logger: { level: config.logLevel } });

  await http.register(cors, { origin: config.clientOrigins });
  registerHealth(http);

  const io: TypedServer = new Server(http.server, {
    cors: { origin: config.clientOrigins },
  });
  const rooms = new RoomRegistry({
    content,
    roomCode: config.roomCode,
    output: socketOutput(io),
    liveSettings: { speechMs: config.speechSeconds * 1000 },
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
