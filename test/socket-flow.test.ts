import { afterEach, describe, expect, it } from 'vitest';
import { connectClient, nextState, startApp } from './helpers.js';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe('#21 소켓으로 시작·호명·발표 시작', () => {
  it('입장 전 요청은 not_joined, 시작하면 접속자 전원이 자동 등록되고 호명 즉시 주제와 기한이 내려온다', async () => {
    const app = await startApp();
    cleanups.push(() => app.http.close());
    const host = await connectClient(app.url);
    const user = await connectClient(app.url);
    cleanups.push(() => void host.close(), () => void user.close());

    expect(await user.emitWithAck('speech:start', { turn: 1 })).toEqual({ ok: false, error: 'not_joined' });

    await host.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS', operatorKey: 'santa-key' });
    const joined = await user.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS' });
    if (!joined.ok) throw new Error(joined.error);
    expect(await user.emitWithAck('host:command', { type: 'start_round' })).toEqual({ ok: false, error: 'not_allowed' });

    const calling = nextState(user, (s) => s.phase === 'calling');
    expect((await host.emitWithAck('host:command', { type: 'start_round' })).ok).toBe(true);
    const state = await calling;
    expect(state.stage?.speakerId).toBe(joined.data.participantId);
    expect(state.stage?.topic).not.toBeNull();
    // 기한은 산타의 호명·주제 안내가 끝난 뒤 30초 (#26)
    expect(state.stage!.startBy! - state.serverTime).toBeGreaterThan(30_000);

    expect(await user.emitWithAck('speech:start', { turn: state.turn - 1 })).toEqual({ ok: false, error: 'stale_turn' });
    expect(await user.emitWithAck('speech:start', { turn: 'x' } as never)).toEqual({ ok: false, error: 'invalid_input' });
    // 산타가 호명·주제를 읽는 동안에는 시작할 수 없다 (#10)
    expect(await user.emitWithAck('speech:start', { turn: state.turn })).toEqual({ ok: false, error: 'wrong_phase' });
  });

  it('없어진 신청·수락·패스 이벤트에는 응답하지 않는다', async () => {
    const app = await startApp();
    cleanups.push(() => app.http.close());
    const user = await connectClient(app.url);
    cleanups.push(() => void user.close());
    await user.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS' });
    const raw = user as unknown as { timeout(ms: number): { emitWithAck(e: string, p: unknown): Promise<unknown> } };
    await expect(raw.timeout(200).emitWithAck('queue:apply', {})).rejects.toThrow();
  });
});

describe('#8 소켓으로 리액션', () => {
  it('리액션은 보낸 사람 없이 방의 모든 접속자에게 동시에 간다', async () => {
    const app = await startApp();
    cleanups.push(() => app.http.close());
    const host = await connectClient(app.url);
    const a = await connectClient(app.url);
    const b = await connectClient(app.url);
    cleanups.push(() => void host.close(), () => void a.close(), () => void b.close());
    // 산타 읽기 시간을 없애 바로 발표를 시작할 수 있게 한다
    const room = app.rooms.live;
    room.settings.santaMsPerChar = 0;
    room.settings.santaMinMs = 0;
    await host.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS', operatorKey: 'santa-key' });
    await a.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS' });
    await b.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS' });
    await host.emitWithAck('host:command', { type: 'start_round' });
    const speaker = room.stage!.speakerId;
    expect(room.startSpeech(speaker, room.turn).ok).toBe(true);
    const sender = room.members().find((m) => !m.isHost && m.id !== speaker)!;
    const senderSocket = sender.connectionId === a.id ? a : b;

    const shows = [host, a, b].map((c) => new Promise((resolve) => c.once('reaction:show', resolve)));
    expect(await senderSocket.emitWithAck('reaction:send', { turn: room.turn, emoji: 'clap' })).toEqual({ ok: true, data: null });
    expect(await Promise.all(shows)).toEqual([0, 1, 2].map(() => ({ turn: room.turn, emoji: 'clap' })));
    expect(await senderSocket.emitWithAck('reaction:send', { turn: room.turn } as never)).toEqual({
      ok: false,
      error: 'invalid_input',
    });
  });
});

it('일반 참가자 두 명이 입장하면 방장에게만 시작 권한을 보내고 방장을 먼저 호명한다', async () => {
  const app = await startApp();
  cleanups.push(() => app.http.close());
  const a = await connectClient(app.url);
  const b = await connectClient(app.url);
  cleanups.push(() => void a.close(), () => void b.close());
  const join = { mode: 'live', roomCode: 'XMAS' } as const;
  const first = await a.emitWithAck('room:join', join);
  if (!first.ok) throw new Error(first.error);
  expect(first.data.canStartRound).toBe(false);
  const ready = new Promise<boolean | undefined>((resolve) => a.once('self:state', s => resolve(s.canStartRound)));
  const second = await b.emitWithAck('room:join', join);
  if (!second.ok) throw new Error(second.error);
  expect(second.data.canStartRound).toBe(false);
  expect(await ready).toBe(true);
  const start = { type: 'start_round' } as const;
  expect(await b.emitWithAck('host:command', start)).toEqual({ ok: false, error: 'not_allowed' });
  const calling = nextState(a, s => s.phase === 'calling');
  expect((await a.emitWithAck('host:command', start)).ok).toBe(true);
  expect((await calling).stage?.speakerId).toBe(first.data.participantId);
});
