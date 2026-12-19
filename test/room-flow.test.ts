import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TopicCard } from '../src/contract.js';
import { content } from '../src/content/index.js';
import { Room } from '../src/room/room.js';
import { joinMany, makeRoom, sequenceRandom } from './helpers.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function host(room: Room): string {
  const res = room.join({ connectionId: 'host', isHost: true });
  if (!res.ok) throw new Error(res.error);
  return res.data.participantId;
}

describe('#2 대기열', () => {
  it('대기열은 최대 5명이고 중복 신청은 거부된다', () => {
    const room = makeRoom({ settings: { maxParticipants: 6 } });
    const ids = joinMany(room, 6);
    for (const id of ids.slice(0, 5)) expect(room.apply(id).ok).toBe(true);
    expect(room.apply(ids[5]!)).toEqual({ ok: false, error: 'queue_full' });
    expect(room.apply(ids[0]!)).toEqual({ ok: false, error: 'duplicate' });
    expect(room.snapshot().queue).toEqual(ids.slice(0, 5));
  });

  it('신청자가 없으면 회차를 시작할 수 없다', () => {
    const room = makeRoom();
    const h = host(room);
    expect(room.hostCommand(h, { type: 'start_round' })).toEqual({ ok: false, error: 'wrong_phase' });
  });

  it('운영자가 아니면 회차를 시작할 수 없다 (D-01)', () => {
    const room = makeRoom();
    const [a] = joinMany(room, 1);
    room.apply(a!);
    expect(room.hostCommand(a!, { type: 'start_round' })).toEqual({ ok: false, error: 'not_allowed' });
  });
});

describe('#2 호명', () => {
  it('호명 대상은 서버가 신청자 중 랜덤으로 정한다', () => {
    const room = makeRoom({ random: sequenceRandom([0.99]) });
    const h = host(room);
    const ids = joinMany(room, 3);
    ids.forEach((id) => room.apply(id));
    room.hostCommand(h, { type: 'start_round' });

    const s = room.snapshot();
    expect(s.phase).toBe('calling');
    expect(s.turn).toBe(1);
    expect(s.stage?.speakerId).toBe(ids[2]);
    expect(s.queue).toEqual(ids.slice(0, 2));
    expect(s.stage?.respondBy).toBe(Date.now() + 15_000);
  });

  it('패스하면 다음 사람을 호명하고 turn이 늘어난다', () => {
    const room = makeRoom();
    const h = host(room);
    const [a, b] = joinMany(room, 2);
    room.apply(a!);
    room.apply(b!);
    room.hostCommand(h, { type: 'start_round' });
    const first = room.stage!.speakerId;

    expect(room.passCall(first, 1).ok).toBe(true);
    expect(room.turn).toBe(2);
    expect(room.stage?.speakerId).toBe(first === a ? b : a);
  });

  it('15초 동안 응답이 없으면 다음 사람으로 넘어간다 (D-09)', () => {
    const room = makeRoom();
    const h = host(room);
    const [a, b] = joinMany(room, 2);
    room.apply(a!);
    room.apply(b!);
    room.hostCommand(h, { type: 'start_round' });
    const first = room.stage!.speakerId;

    vi.advanceTimersByTime(14_999);
    expect(room.turn).toBe(1);
    vi.advanceTimersByTime(1);
    expect(room.turn).toBe(2);
    expect(room.stage?.speakerId).not.toBe(first);
  });

  it('수락하면 주제 카드 뽑기를 요청하고 발표 시작을 기다린다', () => {
    const topic: TopicCard = content.topics[0]!;
    const drawTopic = vi.fn(() => topic);
    const room = new Room({ id: 't', mode: 'live', roomCode: 'XMAS', content, drawTopic });
    const h = host(room);
    const [a] = joinMany(room, 1);
    room.apply(a!);
    room.hostCommand(h, { type: 'start_round' });

    expect(room.acceptCall(a!, 1).ok).toBe(true);
    expect(drawTopic).toHaveBeenCalledOnce();
    expect(room.snapshot()).toMatchObject({
      phase: 'calling',
      stage: { speakerId: a, accepted: true, topic, respondBy: null },
    });

    vi.advanceTimersByTime(60_000);
    expect(room.phase).toBe('calling');
    expect(room.startSpeech(a!, 1).ok).toBe(true);
    expect(room.snapshot()).toMatchObject({ phase: 'speaking', voiceFloor: 'speaker' });
  });

  it('늦게 도착한 이전 turn의 요청은 stale_turn으로 버린다', () => {
    const room = makeRoom();
    const h = host(room);
    const [a, b] = joinMany(room, 2);
    room.apply(a!);
    room.apply(b!);
    room.hostCommand(h, { type: 'start_round' });
    const first = room.stage!.speakerId;
    room.passCall(first, 1);
    const second = room.stage!.speakerId;

    expect(room.acceptCall(first, 1)).toEqual({ ok: false, error: 'stale_turn' });
    expect(room.passCall(second, 1)).toEqual({ ok: false, error: 'stale_turn' });
    expect(room.acceptCall(first, 2)).toEqual({ ok: false, error: 'not_allowed' });
    expect(room.stage?.speakerId).toBe(second);
  });

  it('호명된 사람이 끊기면 다음 사람으로 넘어간다', () => {
    const room = makeRoom();
    const h = host(room);
    joinMany(room, 2).forEach((id) => room.apply(id));
    room.hostCommand(h, { type: 'start_round' });
    const first = room.stage!.speakerId;
    room.disconnect(first, room.member(first)!.connectionId!);
    expect(room.turn).toBe(2);
    expect(room.stage?.speakerId).not.toBe(first);
  });
});

describe('#2 회차 상태 머신', () => {
  it('대기 → 호명 → 발표 → 공감 구간 → 다음 호명 → … → 마무리 → 종료', () => {
    const room = makeRoom();
    const h = host(room);
    const [a, b] = joinMany(room, 2);
    room.apply(a!);
    room.apply(b!);
    const phases: string[] = [room.phase];

    room.hostCommand(h, { type: 'start_round' });
    for (let i = 0; i < 2; i++) {
      const speaker = room.stage!.speakerId;
      phases.push(room.phase);
      room.acceptCall(speaker, room.turn);
      room.startSpeech(speaker, room.turn);
      phases.push(room.phase);
      room.endSpeech(speaker, room.turn);
      phases.push(room.phase);
      expect(room.voiceFloor).toBeNull();
      vi.advanceTimersByTime(10_000);
    }
    phases.push(room.phase);
    room.hostCommand(h, { type: 'end_round' });
    phases.push(room.phase);

    expect(phases).toEqual([
      'lobby',
      'calling',
      'speaking',
      'empathy',
      'calling',
      'speaking',
      'empathy',
      'finale',
      'ended',
    ]);
    expect(room.snapshot().result).toEqual({ winners: [], cardCount: 1 });
  });

  it('발표를 마친 사람은 같은 회차에 다시 신청할 수 없다', () => {
    const room = makeRoom();
    const h = host(room);
    const [a, b] = joinMany(room, 2);
    room.apply(a!);
    room.apply(b!);
    room.hostCommand(h, { type: 'start_round' });
    const s = room.stage!.speakerId;
    room.acceptCall(s, 1);
    room.startSpeech(s, 1);
    room.endSpeech(s, 1);
    expect(room.apply(s)).toEqual({ ok: false, error: 'duplicate' });
  });

  it('새 회차에는 이전 회차의 대기열과 발표 기록이 넘어오지 않는다', () => {
    const room = makeRoom();
    const h = host(room);
    const [a, b, c] = joinMany(room, 3);
    room.apply(a!);
    room.apply(b!);
    room.hostCommand(h, { type: 'start_round' });
    const s = room.stage!.speakerId;
    room.acceptCall(s, 1);
    room.startSpeech(s, 1);
    room.endSpeech(s, 1);
    room.disconnect(c!, 'c2');

    room.hostCommand(h, { type: 'open_room' });
    const state = room.snapshot();
    expect(state).toMatchObject({ phase: 'lobby', queue: [], stage: null, result: null, voiceFloor: null });
    expect(state.turn).toBe(1);
    expect(state.participants.map((p) => p.id)).not.toContain(c);
    expect(room.apply(s).ok).toBe(true);
  });
});
