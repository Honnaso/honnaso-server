import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TopicCard } from '../src/contract.js';
import { content } from '../src/content/index.js';
import { Room, SANTA_TIMING } from '../src/room/room.js';
import { drawTopic } from '../src/topics/draw.js';
import { joinMany, makeRoom, sequenceRandom } from './helpers.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function host(room: Room): string {
  const res = room.join({ connectionId: 'host', isHost: true });
  if (!res.ok) throw new Error(res.error);
  return res.data.participantId;
}

describe('#21 회차 시작과 자동 대기열 (D-01, D-27)', () => {
  it('회차 시작 때 접속자 전원(운영자 제외)이 신청 없이 대기열에 들어간다', () => {
    const room = makeRoom();
    const h = host(room);
    const ids = joinMany(room, 3);
    expect(room.snapshot().queue).toEqual([]);
    expect(room.hostCommand(h, { type: 'start_round' }).ok).toBe(true);
    const s = room.snapshot();
    expect([s.stage!.speakerId, ...s.queue].sort()).toEqual([...ids].sort());
    expect(s.queue).not.toContain(h);
  });

  it('참가자가 아무도 없으면 시작할 수 없다', () => {
    const room = makeRoom();
    const h = host(room);
    expect(room.hostCommand(h, { type: 'start_round' })).toEqual({ ok: false, error: 'wrong_phase' });
  });

  it('방장 혼자서는 회차를 시작할 수 없다', () => {
    const room = makeRoom();
    const [a] = joinMany(room, 1);
    expect(room.hostCommand(a!, { type: 'start_round' })).toEqual({ ok: false, error: 'not_allowed' });
  });

  it('회차 시작 후 들어온 사람은 관객이고, 재접속해도 순번이 늘지 않는다', () => {
    const room = makeRoom();
    const h = host(room);
    const [a, b] = joinMany(room, 2);
    room.hostCommand(h, { type: 'start_round' });
    const late = room.join({ connectionId: 'late' });
    if (!late.ok) throw new Error();
    expect(room.snapshot().queue).not.toContain(late.data.participantId);

    const waiting = room.snapshot().queue[0]!;
    const token = room.member(waiting)!.sessionToken;
    room.disconnect(waiting, room.member(waiting)!.connectionId!);
    room.join({ connectionId: 'again', sessionToken: token });
    expect(room.snapshot().queue).toEqual([waiting]);
    expect([room.stage!.speakerId, waiting].sort()).toEqual([a, b].sort());
  });

  it('한 명씩 중복 없이 모두 한 번씩 호명하고, 남은 사람이 없으면 마무리로 간다', () => {
    const room = makeRoom();
    const h = host(room);
    const ids = joinMany(room, 4);
    room.hostCommand(h, { type: 'start_round' });
    const called: string[] = [];
    while (room.phase === 'calling') {
      const s = room.stage!.speakerId;
      called.push(s);
      room.startSpeech(s, room.turn);
      room.endSpeech(s, room.turn);
      vi.advanceTimersByTime(10_000);
    }
    expect(called.sort()).toEqual([...ids].sort());
    expect(room.phase).toBe('finale');
  });
});

describe('#21 호명과 30초 시작 기한 (D-07, D-09)', () => {
  it('호명 대상은 입장 순서로 정하고, 호명과 함께 주제와 시작 기한을 공개한다', () => {
    const topic: TopicCard = content.topics[0]!;
    const drawTopic = vi.fn(() => topic);
    const room = new Room({ id: 't', mode: 'live', roomCode: 'XMAS', content, drawTopic, random: sequenceRandom([0.99]) });
    const h = host(room);
    const ids = joinMany(room, 3);
    room.hostCommand(h, { type: 'start_round' });

    const s = room.snapshot();
    expect(s.phase).toBe('calling');
    expect(s.turn).toBe(1);
    expect(s.stage).toMatchObject({ speakerId: ids[0], topic, startBy: Date.now() + 30_000, startedAt: null });
    expect(drawTopic).toHaveBeenCalledOnce();
    expect(s.queue).toEqual(ids.slice(1));
    expect(s.voiceFloor).not.toBe('speaker');
  });

  it('30초 안에 시작하지 않으면 다음 사람으로 넘어간다', () => {
    const room = makeRoom();
    const h = host(room);
    joinMany(room, 2);
    room.hostCommand(h, { type: 'start_round' });
    const first = room.stage!.speakerId;

    vi.advanceTimersByTime(29_999);
    expect(room.turn).toBe(1);
    vi.advanceTimersByTime(1);
    expect(room.turn).toBe(2);
    expect(room.stage?.speakerId).not.toBe(first);
    expect(room.startSpeech(first, 1)).toEqual({ ok: false, error: 'stale_turn' });
  });

  it('호명된 본인만 현재 turn으로 시작할 수 있고, 시작하면 기한 타이머 대신 발표 타이머가 돈다', () => {
    const room = makeRoom({ settings: { speechMs: 60_000 } });
    const h = host(room);
    const [a, b] = joinMany(room, 2);
    room.hostCommand(h, { type: 'start_round' });
    const s = room.stage!.speakerId;
    const other = s === a ? b! : a!;

    expect(room.startSpeech(other, 1)).toEqual({ ok: false, error: 'not_allowed' });
    expect(room.startSpeech(s, 0)).toEqual({ ok: false, error: 'stale_turn' });
    vi.advanceTimersByTime(20_000);
    expect(room.startSpeech(s, 1).ok).toBe(true);
    expect(room.snapshot()).toMatchObject({ phase: 'speaking', voiceFloor: 'speaker', stage: { startBy: null } });

    vi.advanceTimersByTime(30_000);
    expect(room.phase).toBe('speaking');
    vi.advanceTimersByTime(30_000);
    expect(room.phase).toBe('empathy');
  });

  it('차례가 왔을 때 끊겨 있으면 건너뛰고, 호명 중 끊기면 바로 다음 사람으로', () => {
    const room = makeRoom();
    const h = host(room);
    const [a, b, c] = joinMany(room, 3);
    room.disconnect(c!, 'c2');
    room.hostCommand(h, { type: 'start_round' });
    expect([room.stage!.speakerId, ...room.snapshot().queue].sort()).toEqual([a, b].sort());

    const first = room.stage!.speakerId;
    room.disconnect(first, room.member(first)!.connectionId!);
    expect(room.turn).toBe(2);
    expect(room.stage?.speakerId).toBe(first === a ? b : a);

    const second = room.stage!.speakerId;
    const token = room.member(first)!.sessionToken;
    room.join({ connectionId: 'back', sessionToken: token });
    room.disconnect(second, room.member(second)!.connectionId!);
    expect(room.phase).toBe('finale');
  });

  it('대기열에 있던 사람이 끊긴 채 차례가 오면 건너뛴다', () => {
    const room = makeRoom({ random: sequenceRandom([0]) });
    const h = host(room);
    const [a, b, c] = joinMany(room, 3);
    room.hostCommand(h, { type: 'start_round' });
    expect(room.stage!.speakerId).toBe(a);
    room.disconnect(b!, 'c1');
    room.startSpeech(a!, 1);
    room.endSpeech(a!, 1);
    vi.advanceTimersByTime(10_000);
    expect(room.turn).toBe(2);
    expect(room.stage!.speakerId).toBe(c);
  });
});

describe('#2 회차 상태 머신', () => {
  it('대기 → 호명 → 발표 → 공감 구간 → 다음 호명 → … → 마무리 → 종료', () => {
    const room = makeRoom();
    const h = host(room);
    joinMany(room, 2);
    const phases: string[] = [room.phase];

    room.hostCommand(h, { type: 'start_round' });
    for (let i = 0; i < 2; i++) {
      const speaker = room.stage!.speakerId;
      phases.push(room.phase);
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

  it('새 회차에는 이전 회차의 대기열과 발표 기록이 넘어오지 않는다', () => {
    const room = makeRoom();
    const h = host(room);
    const [a, b, c] = joinMany(room, 3);
    room.hostCommand(h, { type: 'start_round' });
    const s = room.stage!.speakerId;
    room.startSpeech(s, 1);
    room.endSpeech(s, 1);
    room.disconnect(c!, 'c2');

    room.hostCommand(h, { type: 'open_room' });
    const state = room.snapshot();
    expect(state).toMatchObject({ phase: 'lobby', queue: [], stage: null, result: null, voiceFloor: null });
    expect(state.turn).toBe(1);
    expect(state.participants.map((p) => p.id)).not.toContain(c);
    room.hostCommand(h, { type: 'start_round' });
    expect([room.stage!.speakerId, ...room.snapshot().queue].sort()).toEqual([a, b].sort());
  });
});

describe('#26 시작 기한', () => {
  it('기한이 지난 speech:start와 다시 뽑기는 타이머가 돌기 전이라도 거부한다', () => {
    const room = makeRoom();
    const h = host(room);
    joinMany(room, 2);
    room.hostCommand(h, { type: 'start_round' });
    const s = room.stage!.speakerId;
    // 시계만 기한으로 옮기고 타이머는 돌리지 않는다
    vi.setSystemTime(room.stage!.startBy!);
    expect(room.startSpeech(s, 1)).toEqual({ ok: false, error: 'stale_turn' });
    expect(room.redrawTopic(s, 1)).toEqual({ ok: false, error: 'stale_turn' });
    expect(room.phase).toBe('calling');
  });

  it('산타의 호명·주제 안내가 끝난 뒤에도 발표자에게 30초가 온전히 남는다', () => {
    const room = makeRoom({ settings: { ...SANTA_TIMING } });
    const h = host(room);
    joinMany(room, 2);
    vi.advanceTimersByTime(120_000);
    room.hostCommand(h, { type: 'start_round' });
    const s = room.stage!.speakerId;
    const startBy = room.stage!.startBy!;
    expect(room.voiceFloor).toBe('santa');
    expect(startBy - Date.now()).toBeGreaterThan(30_000);

    while (room.voiceFloor === 'santa') vi.advanceTimersToNextTimer();
    expect(startBy - Date.now()).toBe(30_000);
    vi.advanceTimersByTime(29_999);
    expect(room.startSpeech(s, 1).ok).toBe(true);
  });

  it('다시 뽑기 안내도 발표자에게 남은 시간을 줄이지 않는다', () => {
    const room = new Room({
      id: 't',
      mode: 'live',
      roomCode: 'XMAS',
      content,
      settings: { ...SANTA_TIMING },
      drawTopic: (used) => drawTopic(content.topics, used, Math.random),
    });
    const h = host(room);
    joinMany(room, 2);
    vi.advanceTimersByTime(120_000);
    room.hostCommand(h, { type: 'start_round' });
    const s = room.stage!.speakerId;
    const santaFloor = () => room.voiceFloor === 'santa';
    while (santaFloor()) vi.advanceTimersToNextTimer();
    vi.advanceTimersByTime(10_000);

    expect(room.redrawTopic(s, 1).ok).toBe(true);
    expect(santaFloor()).toBe(true);
    while (santaFloor()) vi.advanceTimersToNextTimer();
    expect(room.stage!.startBy! - Date.now()).toBe(20_000);
    vi.advanceTimersByTime(20_000);
    expect(room.turn).toBe(2);
  });
});

describe('라이브 방장', () => {
  it('산타는 방장부터 입장 순서로 호명하고 빈 방에 새로 입장하면 다시 대기한다', () => {
    const room = makeRoom({ random: () => 0.99 });
    const ids = joinMany(room, 3);
    expect(room.hostCommand(ids[0]!, { type: 'start_round' }).ok).toBe(true);
    for (const [index, id] of ids.entries()) {
      expect(room.stage?.speakerId).toBe(id);
      expect(room.snapshot().queue).toEqual(ids.slice(index + 1));
      expect(room.snapshot().santa?.text).toContain(room.member(id)!.nickname);
      expect(room.startSpeech(id, room.turn).ok).toBe(true);
      expect(room.endSpeech(id, room.turn).ok).toBe(true);
      vi.advanceTimersByTime(10_000);
    }
    expect(room.phase).toBe('finale');
    ids.forEach((id, i) => room.disconnect(id, 'c' + i));
    const [newLeader] = joinMany(room, 1, 'new');
    expect(room.phase).toBe('lobby');
    expect(room.members().map((m) => m.id)).toEqual([newLeader]);
  });

  it('첫 입장자가 시작해도 두 사람 모두 발표하고 관객만 공감할 수 있다', () => {
    const room = makeRoom();
    const [a, b] = joinMany(room, 2);
    expect(room.hostCommand(b!, { type: 'start_round' }).ok).toBe(false);
    expect(room.hostCommand(a!, { type: 'open_room' }).ok).toBe(false);
    expect(room.hostCommand(a!, { type: 'start_round' }).ok).toBe(true);
    const { stage, queue, turn } = room.snapshot();
    const speaker = stage!.speakerId;
    const audience = queue[0]!;
    expect([speaker, audience].sort()).toEqual([a, b].sort());
    expect(room.hostCommand(a!, { type: 'end_round' }).ok).toBe(false);
    vi.advanceTimersByTime(stage!.startBy! - Date.now() - 1000);
    expect(room.startSpeech(speaker, turn).ok).toBe(true);
    expect(room.sendEmpathy(speaker, turn).ok).toBe(false);
    expect(room.sendEmpathy(audience, turn).ok).toBe(true);
    expect(room.sendEmpathy(audience, turn).ok).toBe(false);
  });

  it('연결이 끊긴 참가자와 봇은 방장과 인원 계산에서 제외한다', () => {
    const room = makeRoom();
    room.join({ connectionId: 'bot', isExample: true });
    const [a, b] = joinMany(room, 2);
    room.disconnect(a!, 'c0');
    expect(room.hostCommand(b!, { type: 'start_round' }).ok).toBe(false);
    joinMany(room, 1, 'new');
    expect(room.hostCommand(a!, { type: 'start_round' }).ok).toBe(false);
    expect(room.hostCommand(b!, { type: 'start_round' }).ok).toBe(true);
  });
});
