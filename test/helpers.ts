import { buildApp, type App, type BuildOptions } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    ...loadConfig({}),
    logLevel: 'silent',
    port: 0,
    host: '127.0.0.1',
    roomCode: 'XMAS',
    operatorKey: 'santa-key',
    ...overrides,
  };
}

export async function startApp(
  overrides: Partial<Config> = {},
  options: BuildOptions = {},
): Promise<App & { url: string }> {
  const app = await buildApp(testConfig(overrides), options);
  const url = await app.http.listen({ port: 0, host: '127.0.0.1' });
  return { ...app, url };
}

import { io as connect, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, PublicState, ServerToClientEvents } from '../src/contract.js';
import { content } from '../src/content/index.js';
import { Room, type RoomOutput, type RoomSettings } from '../src/room/room.js';

export type Client = Socket<ServerToClientEvents, ClientToServerEvents>;

export function connectClient(url: string): Promise<Client> {
  const client: Client = connect(url, { transports: ['websocket'], reconnection: false, forceNew: true });
  return new Promise((resolve) => client.once('connect', () => resolve(client)));
}

/** 다음 room:state 중 조건에 맞는 것을 기다린다 */
export function nextState(client: Client, match: (s: PublicState) => boolean = () => true): Promise<PublicState> {
  return new Promise((resolve) => {
    const on = (s: PublicState) => {
      if (!match(s)) return;
      client.off('room:state', on);
      resolve(s);
    };
    client.on('room:state', on);
  });
}

/** 테스트용 출력: 보낸 이벤트를 기록한다 */
export function recordingOutput() {
  const sent: { to: string; event: string; args: unknown[] }[] = [];
  const broadcasts: { event: string; args: unknown[] }[] = [];
  let changes = 0;
  const output: RoomOutput = {
    changed() {
      changes += 1;
    },
    send(_room, to, event, ...args) {
      sent.push({ to, event, args });
    },
    broadcast(_room, event, ...args) {
      broadcasts.push({ event, args });
    },
  };
  return { output, sent, broadcasts, changes: () => changes };
}

/** 0, 1, 2, ... 순서로 고르는 결정적 random */
export function sequenceRandom(values: number[] = [0]): () => number {
  let i = 0;
  return () => values[i++ % values.length]!;
}

export function makeRoom(opts: { mode?: 'live' | 'solo'; settings?: Partial<RoomSettings>; output?: RoomOutput; random?: () => number } = {}) {
  return new Room({
    id: 'test',
    mode: opts.mode ?? 'live',
    roomCode: opts.mode === 'solo' ? null : 'XMAS',
    content,
    settings: opts.settings,
    output: opts.output,
    random: opts.random,
  });
}

/** n명을 입장시키고 참가자 id를 돌려준다 */
export function joinMany(room: Room, n: number, prefix = 'c'): string[] {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const res = room.join({ connectionId: `${prefix}${i}` });
    if (!res.ok) throw new Error(res.error);
    ids.push(res.data.participantId);
  }
  return ids;
}
