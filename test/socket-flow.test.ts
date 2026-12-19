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
    expect(state.stage!.startBy! - state.serverTime).toBe(30_000);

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
