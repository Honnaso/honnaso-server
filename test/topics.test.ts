import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { content } from '../src/content/index.js';
import { RoomRegistry } from '../src/room/registry.js';
import { drawTopic } from '../src/topics/draw.js';
import { sequenceRandom } from './helpers.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('#5 주제 풀과 랜덤 뽑기', () => {
  it('주제 풀은 id, text, category 고정 데이터이고 초기 12개다', () => {
    expect(content.topics).toHaveLength(12);
    for (const t of content.topics) expect(Object.keys(t).sort()).toEqual(['category', 'id', 'text']);
  });

  it('이미 나온 주제는 다시 뽑지 않고, 다 쓰이면 재사용한다', () => {
    const used = new Set<string>();
    for (let i = 0; i < content.topics.length; i++) {
      const t = drawTopic(content.topics, used, Math.random)!;
      expect(used.has(t.id)).toBe(false);
      used.add(t.id);
    }
    expect(drawTopic(content.topics, used, Math.random)).not.toBeNull();
  });

  it('호명을 수락하면 주제를 뽑아 발표가 끝날 때까지 유지하고, 다시 뽑기는 1회만', () => {
    const rooms = new RoomRegistry({ content, roomCode: 'XMAS', random: sequenceRandom([0]) });
    const room = rooms.live;
    const h = room.join({ connectionId: 'h', isHost: true });
    const a = room.join({ connectionId: 'a' });
    if (!h.ok || !a.ok) throw new Error();
    const id = a.data.participantId;
    room.apply(id);
    room.hostCommand(h.data.participantId, { type: 'start_round' });
    room.acceptCall(id, 1);

    const first = room.stage!.topic!;
    expect(content.topics).toContainEqual(first);
    expect(room.redrawTopic(id, 1).ok).toBe(true);
    const second = room.stage!.topic!;
    expect(second.id).not.toBe(first.id);
    expect(room.redrawTopic(id, 1)).toEqual({ ok: false, error: 'duplicate' });

    room.startSpeech(id, 1);
    vi.advanceTimersByTime(60_000);
    expect(room.stage!.topic).toEqual(second);
    expect(room.redrawTopic(id, 1)).toEqual({ ok: false, error: 'wrong_phase' });
  });

  it('같은 회차의 다른 발표자는 다른 주제를 받는다', () => {
    const rooms = new RoomRegistry({ content, roomCode: 'XMAS' });
    const room = rooms.live;
    const h = room.join({ connectionId: 'h', isHost: true });
    if (!h.ok) throw new Error();
    for (let i = 0; i < 4; i++) {
      const r = room.join({ connectionId: `c${i}` });
      if (r.ok) room.apply(r.data.participantId);
    }
    room.hostCommand(h.data.participantId, { type: 'start_round' });
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      const s = room.stage!.speakerId;
      room.acceptCall(s, room.turn);
      seen.push(room.stage!.topic!.id);
      room.startSpeech(s, room.turn);
      room.endSpeech(s, room.turn);
      vi.advanceTimersByTime(10_000);
    }
    expect(new Set(seen).size).toBe(4);
  });
});
