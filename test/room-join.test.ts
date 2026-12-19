import { describe, expect, it } from 'vitest';
import { content } from '../src/content/index.js';
import { joinMany, makeRoom, recordingOutput } from './helpers.js';

describe('#1 방 입장과 랜덤 별명', () => {
  it('최대 접속 인원은 5명이고 6번째 입장은 거부된다', () => {
    const room = makeRoom();
    joinMany(room, 5);
    expect(room.join({ connectionId: 'c5' })).toEqual({ ok: false, error: 'room_full' });
    expect(room.snapshot().participants).toHaveLength(5);
  });

  it('입장하면 로그인 없이 랜덤 별명과 캐릭터를 받는다', () => {
    const room = makeRoom();
    joinMany(room, 5);
    const { participants } = room.snapshot();
    const words = content.nicknames.words.join('|');
    const characterIds = content.characters.map((c) => c.id);

    for (const p of participants) {
      expect(p.nickname).toMatch(new RegExp(`^(${words}) \\d{1,2}호$`));
      expect(characterIds).toContain(p.character);
    }
    expect(new Set(participants.map((p) => p.nickname)).size).toBe(5);
    expect(new Set(participants.map((p) => p.character)).size).toBe(5);
  });

  it('입장 직후 참가자는 관객이며 발언권(마이크)이 없다', () => {
    const room = makeRoom();
    const [id] = joinMany(room, 1);
    const state = room.snapshot();
    expect(state.phase).toBe('lobby');
    expect(state.voiceFloor).toBeNull();
    expect(state.stage).toBeNull();
    expect(state.participants[0]).toMatchObject({ id, isHost: false, isExample: false, connected: true });
  });

  it('재접속 토큰으로 같은 참가자가 돌아오고, 끊긴 사람은 인원에서 빠진다', () => {
    const room = makeRoom();
    const first = room.join({ connectionId: 'a' });
    if (!first.ok) throw new Error();
    room.disconnect(first.data.participantId, 'a');
    expect(room.connectedCount()).toBe(0);

    const again = room.join({ connectionId: 'b', sessionToken: first.data.sessionToken });
    expect(again.ok && again.data.participantId).toBe(first.data.participantId);
    expect(room.snapshot().participants).toHaveLength(1);
  });

  it('이전 연결의 끊김은 재접속한 참가자에게 영향을 주지 않는다', () => {
    const room = makeRoom();
    const first = room.join({ connectionId: 'a' });
    if (!first.ok) throw new Error();
    room.join({ connectionId: 'b', sessionToken: first.data.sessionToken });
    room.disconnect(first.data.participantId, 'a');
    expect(room.member(first.data.participantId)?.connectionId).toBe('b');
  });

  it('상태가 바뀔 때마다 출력에 알린다', () => {
    const rec = recordingOutput();
    const room = makeRoom({ output: rec.output });
    joinMany(room, 2);
    expect(rec.changes()).toBe(2);
    expect(room.snapshot().rev).toBe(2);
  });
});

describe('#26 운영자와 정원', () => {
  it('운영자는 5명 정원에 들어가지 않는다', () => {
    const room = makeRoom();
    joinMany(room, 5);
    expect(room.join({ connectionId: 'host', isHost: true }).ok).toBe(true);
    expect(room.join({ connectionId: 'sixth' })).toEqual({ ok: false, error: 'room_full' });

    const other = makeRoom();
    expect(other.join({ connectionId: 'host', isHost: true }).ok).toBe(true);
    expect(joinMany(other, 5)).toHaveLength(5);
  });

  it('정원이 찬 방에도 운영자는 키를 가지고 재접속할 수 있다', () => {
    const room = makeRoom();
    const h = room.join({ connectionId: 'host', isHost: true });
    if (!h.ok) throw new Error();
    joinMany(room, 5);
    room.disconnect(h.data.participantId, 'host');
    const back = room.join({ connectionId: 'host2', sessionToken: h.data.sessionToken });
    expect(back.ok).toBe(true);
  });

  it('운영자로 올리면 발표 순서에서 빠지고 정원 자리가 빈다', () => {
    const room = makeRoom();
    const h = room.join({ connectionId: 'host', isHost: true });
    if (!h.ok) throw new Error();
    const ids = joinMany(room, 5);
    room.hostCommand(h.data.participantId, { type: 'start_round' });
    const waiting = room.snapshot().queue[0]!;
    expect(room.promoteHost(waiting).ok).toBe(true);
    expect(room.snapshot().queue).not.toContain(waiting);
    expect(room.snapshot().participants.find((p) => p.id === waiting)?.isHost).toBe(true);
    expect(room.join({ connectionId: 'late' }).ok).toBe(true);
    expect(ids).toContain(waiting);
  });
});
