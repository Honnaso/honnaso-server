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
import { LiveKitVoice, type LiveKitApi } from './voice/livekit.js';

export interface App {
  http: FastifyInstance;
  io: TypedServer;
  rooms: RoomRegistry;
}

export interface BuildOptions {
  /** 테스트에서 로그를 받아 보기 위한 출력 */
  logStream?: { write(line: string): void };
  /** 테스트에서 LiveKit 서버 API를 가짜로 바꾼다 */
  livekitApi?: LiveKitApi;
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
  const output = socketOutput(io);
  // LiveKit 키가 모두 있을 때만 라이브 방에 송출 권한을 붙인다. 없으면 송출 없이 진행 (noVoice)
  let rooms: RoomRegistry | undefined;
  const voice = config.livekit
    ? new LiveKitVoice({
        config: config.livekit,
        api: options.livekitApi,
        send: (id, token) => {
          if (rooms) output.send(rooms.live, id, 'voice:token', token);
        },
        log: (message) => http.log.warn(message),
      })
    : undefined;
  http.log.info(config.livekit ? 'LiveKit: 켜짐' : 'LiveKit: 꺼짐');

  rooms = new RoomRegistry({
    content,
    roomCode: config.roomCode,
    output,
    voice,
    liveSettings: { speechMs: config.speechSeconds * 1000, ...SANTA_TIMING, examplesFirst: config.demoBots > 0 },
    soloSettings: { ...SANTA_TIMING, ...SOLO_SETTINGS },
    soloDriver: (room) => new SoloDirector(room),
    liveDriver: config.demoBots > 0 ? (room) => new SoloDirector(room, { bots: config.demoBots }) : undefined,
  });
  if (config.demoBots > 0) http.log.info(`시연 모드: 라이브 방 예시 참가자 ${config.demoBots}명`);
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
