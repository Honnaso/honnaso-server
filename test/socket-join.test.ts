import { afterEach, describe, expect, it } from 'vitest';
import { connectClient, nextState, startApp, type Client } from './helpers.js';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function setup() {
  const app = await startApp();
  cleanups.push(() => app.http.close());
  const open = async () => {
    const c = await connectClient(app.url);
    cleanups.push(() => void c.close());
    return c;
  };
  return { app, open };
}

describe('#1 room:join', () => {
  it('방 코드가 맞으면 입장하고 스냅샷과 self 상태를 받는다', async () => {
    const { open } = await setup();
    const c = await open();
    const state = nextState(c);
    const self = new Promise((r) => c.once('self:state', r));
    const res = await c.emitWithAck('room:join', { mode: 'live', roomCode: ' xmas ' });

    expect(res.ok).toBe(true);
    expect((await state).participants).toHaveLength(1);
    expect(await self).toMatchObject({ participantId: res.ok ? res.data.participantId : '' });
  });

  it('방 코드가 틀리면 invalid_code, 형식이 틀리면 invalid_input', async () => {
    const { open } = await setup();
    const c = await open();
    expect(await c.emitWithAck('room:join', { mode: 'live', roomCode: 'NOPE' })).toEqual({
      ok: false,
      error: 'invalid_code',
    });
    expect(await c.emitWithAck('room:join', { mode: 'live' } as never)).toEqual({ ok: false, error: 'invalid_input' });
  });

  it('6번째 입장은 room_full로 거부된다', async () => {
    const { open } = await setup();
    for (let i = 0; i < 5; i++) {
      const c = await open();
      expect((await c.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS' })).ok).toBe(true);
    }
    const sixth = await open();
    expect(await sixth.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS' })).toEqual({
      ok: false,
      error: 'room_full',
    });
  });

  it('운영자 키가 맞으면 운영자, 틀리면 거부하고 키는 응답과 상태에 없다', async () => {
    const { open } = await setup();
    const wrong = await open();
    expect(await wrong.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS', operatorKey: 'nope' })).toEqual({
      ok: false,
      error: 'not_allowed',
    });

    const host: Client = await open();
    const state = nextState(host);
    const res = await host.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS', operatorKey: 'santa-key' });
    const snapshot = await state;
    expect(snapshot.participants[0]?.isHost).toBe(true);
    expect(JSON.stringify(res)).not.toContain('santa-key');
    expect(JSON.stringify(snapshot)).not.toContain('santa-key');
  });

  it('혼자 체험은 접속자마다 비공개 방이라 라이브 방과 섞이지 않는다', async () => {
    const { app, open } = await setup();
    const a = await open();
    const b = await open();
    const sa = nextState(a);
    await a.emitWithAck('room:join', { mode: 'solo' });
    await b.emitWithAck('room:join', { mode: 'solo' });
    const state = await sa;

    expect(state.mode).toBe('solo');
    expect(state.roomCode).toBeNull();
    // 본인과 예시 참가자뿐, 다른 체험자는 보이지 않는다 (#11)
    expect(state.participants.filter((p) => !p.isExample)).toHaveLength(1);
    expect(app.rooms.soloCount).toBe(2);
    expect(app.rooms.live.connectedCount()).toBe(0);
  });
});

describe('#26 같은 탭에서 운영자 인증', () => {
  it('입장한 연결에서 유효한 운영자 키로 다시 입장하면 같은 참가자가 운영자가 된다', async () => {
    const { app, open } = await setup();
    const c = await open();
    const first = await c.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS' });
    if (!first.ok) throw new Error(first.error);
    const id = first.data.participantId;

    expect(await c.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS' })).toEqual({ ok: false, error: 'duplicate' });
    expect(await c.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS', operatorKey: 'wrong' })).toEqual({
      ok: false,
      error: 'not_allowed',
    });
    expect(app.rooms.live.member(id)?.isHost).toBe(false);

    const hostState = nextState(c, (s) => s.participants.some((p) => p.id === id && p.isHost));
    const again = await c.emitWithAck('room:join', { mode: 'live', roomCode: 'xmas ', operatorKey: 'santa-key' });
    expect(again.ok && again.data.participantId).toBe(id);
    await hostState;
    expect(app.rooms.live.member(id)?.isHost).toBe(true);
    expect(JSON.stringify(again)).not.toContain('santa-key');
  });

  it('혼자 체험 중인 탭에서도 운영자 키로 라이브 방에 운영자로 들어간다', async () => {
    const { app, open } = await setup();
    const c = await open();
    expect((await c.emitWithAck('room:join', { mode: 'solo' })).ok).toBe(true);
    expect(app.rooms.soloCount).toBe(1);

    const res = await c.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS', operatorKey: 'santa-key' });
    if (!res.ok) throw new Error(res.error);
    expect(app.rooms.soloCount).toBe(0);
    expect(app.rooms.live.member(res.data.participantId)?.isHost).toBe(true);
    expect(await c.emitWithAck('speech:start', { turn: 0 })).toEqual({ ok: false, error: 'wrong_phase' });
  });
});

