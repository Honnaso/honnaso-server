import { afterEach, describe, expect, it } from 'vitest';
import { connectClient, nextState, startApp } from './helpers.js';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe('#2 소켓으로 신청·호명·수락', () => {
  it('입장 전 요청은 not_joined, 신청 → 시작 → 호명 → turn 검증 후 수락', async () => {
    const app = await startApp();
    cleanups.push(() => app.http.close());
    const host = await connectClient(app.url);
    const user = await connectClient(app.url);
    cleanups.push(() => void host.close(), () => void user.close());

    expect(await user.emitWithAck('queue:apply', {})).toEqual({ ok: false, error: 'not_joined' });

    await host.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS', operatorKey: 'santa-key' });
    const joined = await user.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS' });
    if (!joined.ok) throw new Error(joined.error);
    expect(await user.emitWithAck('queue:apply', {})).toEqual({ ok: true, data: null });
    expect(await user.emitWithAck('host:command', { type: 'start_round' })).toEqual({ ok: false, error: 'not_allowed' });

    const calling = nextState(user, (s) => s.phase === 'calling');
    expect((await host.emitWithAck('host:command', { type: 'start_round' })).ok).toBe(true);
    const state = await calling;
    expect(state.stage?.speakerId).toBe(joined.data.participantId);

    expect(await user.emitWithAck('call:accept', { turn: state.turn - 1 })).toEqual({ ok: false, error: 'stale_turn' });
    expect(await user.emitWithAck('call:accept', { turn: 'x' } as never)).toEqual({ ok: false, error: 'invalid_input' });
    expect(await user.emitWithAck('call:accept', { turn: state.turn })).toEqual({ ok: true, data: null });
  });
});
