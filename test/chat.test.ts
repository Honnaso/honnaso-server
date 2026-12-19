import { afterEach, describe, expect, it } from 'vitest';
import type { ChatMessage } from '../src/contract.js';
import { connectClient, joinMany, makeRoom, recordingOutput, startApp } from './helpers.js';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe('#8 채팅 (브로드캐스트)', () => {
  it('채팅은 방 전체에 전달되고 서버 상태에는 남지 않는다', () => {
    const rec = recordingOutput();
    const room = makeRoom({ output: rec.output });
    const [a] = joinMany(room, 1);
    expect(room.chat(a!, '  안녕하세요  ').ok).toBe(true);
    expect(rec.broadcasts[0]).toMatchObject({
      event: 'chat:message',
      args: [{ senderId: a, text: '안녕하세요', nickname: room.member(a!)!.nickname }],
    });
    expect(JSON.stringify(room.snapshot())).not.toContain('안녕하세요');
  });

  it('입력 길이 제한 300자, 빈 메시지는 거부된다', () => {
    const room = makeRoom();
    const [a] = joinMany(room, 1);
    expect(room.chat(a!, 'x'.repeat(300)).ok).toBe(true);
    expect(room.chat(a!, 'x'.repeat(301))).toEqual({ ok: false, error: 'invalid_input' });
    expect(room.chat(a!, '   ')).toEqual({ ok: false, error: 'invalid_input' });
  });

  it('운영자만 메시지를 숨길 수 있다', () => {
    const rec = recordingOutput();
    const room = makeRoom({ output: rec.output });
    const h = room.join({ connectionId: 'h', isHost: true });
    const [a] = joinMany(room, 1);
    if (!h.ok) throw new Error();
    expect(room.hostCommand(a!, { type: 'hide_message', messageId: 'm1' })).toEqual({ ok: false, error: 'not_allowed' });
    expect(room.hostCommand(h.data.participantId, { type: 'hide_message', messageId: 'm1' }).ok).toBe(true);
    expect(rec.broadcasts.at(-1)).toEqual({ event: 'chat:hidden', args: [{ messageId: 'm1' }] });
  });

  it('소켓으로 보낸 채팅이 같은 방의 모두에게 도착하고 다른 방에는 가지 않는다', async () => {
    const app = await startApp();
    cleanups.push(() => app.http.close());
    const [a, b, solo] = await Promise.all([connectClient(app.url), connectClient(app.url), connectClient(app.url)]);
    cleanups.push(() => void a.close(), () => void b.close(), () => void solo.close());
    await a.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS' });
    await b.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS' });
    await solo.emitWithAck('room:join', { mode: 'solo' });

    let leaked = false;
    solo.on('chat:message', () => (leaked = true));
    const got = new Promise<ChatMessage>((r) => b.once('chat:message', r));
    expect(await a.emitWithAck('chat:send', { text: '메리 크리스마스' })).toEqual({ ok: true, data: null });
    expect((await got).text).toBe('메리 크리스마스');
    expect(leaked).toBe(false);
  });
});
