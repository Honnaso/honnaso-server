import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { io as connect, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import {
  SANTA_INTENTS,
  type ClientToServerEvents,
  type JoinRequest,
  type PublicParticipant,
  type PublicState,
  type RoundResult,
  type SelfState,
  type ServerToClientEvents,
  type Stage,
  type VoiceToken,
} from '../src/contract.js';

describe('SANTA_INTENTS', () => {
  it('SPEC 5-5 표의 intent 17개를 중복 없이 담는다', () => {
    expect(SANTA_INTENTS).toHaveLength(17);
    expect(new Set(SANTA_INTENTS).size).toBe(17);
  });
});

describe('공개 상태에 공감 수를 싣지 않는다 (4-3)', () => {
  it('Stage, RoundResult, PublicState에 공감 수 필드가 없다', () => {
    type Keys = keyof Stage | keyof RoundResult | keyof PublicState;
    expectTypeOf<Extract<Keys, `${string}${'count' | 'Count'}${string}`>>().toEqualTypeOf<
      'encoreCount' | 'cardCount'
    >();
  });
});

describe('운영자 키 (D-14)', () => {
  it('라이브 입장에만 operatorKey가 있고, 응답·상태 타입에는 키가 없다', () => {
    expectTypeOf<Extract<JoinRequest, { mode: 'live' }>['operatorKey']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Extract<JoinRequest, { mode: 'solo' }>>().not.toHaveProperty('operatorKey');
    type ResponseKeys = keyof PublicState | keyof SelfState | keyof PublicParticipant | keyof VoiceToken;
    expectTypeOf<Extract<ResponseKeys, `${string}${'key' | 'Key'}${string}`>>().toBeNever();
  });
});

describe('Socket.IO 타입 연결', () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it('타입 지정한 서버와 클라이언트가 ack와 스냅샷을 주고받는다', async () => {
    const httpServer = createServer();
    const io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const { port } = httpServer.address() as AddressInfo;

    const snapshot: PublicState = {
      rev: 1,
      serverTime: 1,
      mode: 'solo',
      roomCode: null,
      phase: 'calling',
      turn: 3,
      voiceFloor: 'santa',
      participants: [],
      queue: [],
      stage: null,
      santa: { seq: 1, turn: 3, intent: 'call_speaker', text: '나오세요.', delivery: 'voice' },
      result: null,
    };

    const voice: VoiceToken = { url: 'wss://livekit.example', token: 't', canPublish: true, turn: 3 };
    io.on('connection', (socket) => {
      socket.on('speech:start', ({ turn }, ack) => {
        if (turn !== 3) return ack({ ok: false, error: 'stale_turn' });
        ack({ ok: true, data: null });
        socket.emit('room:state', snapshot);
        socket.emit('voice:token', voice);
      });
    });

    const client: Socket<ServerToClientEvents, ClientToServerEvents> = connect(
      `http://127.0.0.1:${port}`,
      { transports: ['websocket'] },
    );
    close = async () => {
      client.close();
      await io.close();
    };

    const received = new Promise<PublicState>((resolve) => client.once('room:state', resolve));
    const token = new Promise<VoiceToken>((resolve) => client.once('voice:token', resolve));
    expect(await client.emitWithAck('speech:start', { turn: 2 })).toEqual({ ok: false, error: 'stale_turn' });
    expect(await client.emitWithAck('speech:start', { turn: 3 })).toEqual({ ok: true, data: null });
    expect(await received).toEqual(snapshot);
    expect(await token).toEqual(voice);
  });
});

describe('D-27 계약 변경', () => {
  it('신청·수락·패스 이벤트와 수락 상태가 계약에 없다', () => {
    expectTypeOf<Extract<keyof ClientToServerEvents, 'queue:apply' | 'call:accept' | 'call:pass'>>().toEqualTypeOf<never>();
    expectTypeOf<Extract<keyof Stage, 'accepted' | 'respondBy'>>().toEqualTypeOf<never>();
    expectTypeOf<Stage['startBy']>().toEqualTypeOf<number | null>();
    expectTypeOf<Stage['exampleScript']>().toEqualTypeOf<string | null>();
  });
});
