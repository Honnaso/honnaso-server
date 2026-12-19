import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Phase } from '../src/contract.js';
import { content } from '../src/content/index.js';
import { RoomRegistry } from '../src/room/registry.js';
import { SANTA_TIMING } from '../src/room/room.js';
import { SoloDirector } from '../src/solo/director.js';
import { recordingOutput } from './helpers.js';

/** 시연 모드: 라이브 방에 봇을 미리 앉혀 둔다 (DEMO_BOTS) */
function openLiveDemo(bots: number) {
  const rec = recordingOutput();
  const rooms = new RoomRegistry({
    content,
    roomCode: '10',
    output: rec.output,
    liveSettings: { speechMs: 60_000, ...SANTA_TIMING, examplesFirst: true },
    liveDriver: (room) => new SoloDirector(room, { bots }),
  });
  return { rooms, room: rooms.live };
}

function runUntilFinale(room: RoomRegistry['live'], maxSeconds: number) {
  const phases: Phase[] = [];
  for (let i = 0; i < maxSeconds && room.phase !== 'finale'; i++) {
    vi.advanceTimersByTime(1_000);
    const p = room.snapshot().phase;
    if (phases.at(-1) !== p) phases.push(p);
  }
  return phases;
}

describe('시연 모드: 라이브 방 예시 참가자', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('사람이 오기 전에는 봇만 앉아 있고 회차가 시작되지 않는다', () => {
    const { room, rooms } = openLiveDemo(4);
    expect(room.snapshot().participants.filter((p) => p.isExample)).toHaveLength(4);
    vi.advanceTimersByTime(120_000);
    expect(room.phase).toBe('lobby');
    rooms.dispose();
  });

  it('사람 혼자서는 대기하고 수동으로 시작하면 봇 발표를 거쳐 마무리까지 간다', () => {
    const { room, rooms } = openLiveDemo(4);
    const joined = room.join({ connectionId: 'human-1' });
    expect(joined.ok).toBe(true);
    expect(room.snapshot().participants).toHaveLength(5);

    vi.advanceTimersByTime(120_000);
    expect(room.phase).toBe('lobby');
    room.startRound();
    const phases = runUntilFinale(room, 20 * 60);
    expect(phases).toContain('calling');
    expect(phases).toContain('speaking');
    expect(phases.at(-1)).toBe('finale');
    rooms.dispose();
  });

  it('사람은 항상 마지막 순서로 호명되고, 자기 차례에 발표를 시작·종료할 수 있다', () => {
    for (let trial = 0; trial < 5; trial++) {
      const { room, rooms } = openLiveDemo(4);
      const joined = room.join({ connectionId: 'me' });
      if (!joined.ok) throw new Error(joined.error);
      const me = joined.data.participantId;
      room.startRound();
      const order: string[] = [];
      let presented = false;
      for (let i = 0; i < 30 * 60 && room.phase !== 'finale'; i++) {
        vi.advanceTimersByTime(1_000);
        const s = room.snapshot();
        if (s.stage && order.at(-1) !== s.stage.speakerId) order.push(s.stage.speakerId);
        if (!presented && s.phase === 'calling' && s.stage?.speakerId === me && room.startSpeech(me, s.turn).ok) {
          presented = true;
          vi.advanceTimersByTime(5_000);
          expect(room.endSpeech(me, room.snapshot().turn).ok).toBe(true);
        }
      }
      expect(order).toHaveLength(5);
      expect(order.at(-1)).toBe(me);
      expect(presented).toBe(true);
      expect(room.phase).toBe('finale');
      rooms.dispose();
    }
  });

  it('두 번째 사람이 오면 봇 4명이 빠지고 자동 시작 대신 방장이 시작한다', () => {
    const { room, rooms } = openLiveDemo(4);
    const first = room.join({ connectionId: 'human-1' });
    if (!first.ok) throw new Error(first.error);
    vi.advanceTimersByTime(1000);
    const extra = room.join({ connectionId: 'human-2' });
    expect(extra.ok).toBe(true);
    expect(room.snapshot().participants).toHaveLength(2);
    vi.advanceTimersByTime(120_000);
    expect(room.phase).toBe('lobby');
    expect(room.hostCommand(first.data.participantId, { type: 'start_round' }).ok).toBe(true);
    expect(room.snapshot().queue).toHaveLength(1);
    rooms.dispose();
  });

  it('운영자는 체험자로 보지 않아 운영자 입장만으로는 시작하지 않는다', () => {
    const { room, rooms } = openLiveDemo(3);
    room.join({ connectionId: 'host-1', isHost: true });
    vi.advanceTimersByTime(120_000);
    expect(room.phase).toBe('lobby');
    rooms.dispose();
  });

  it('운영자가 새 회차를 열면 봇이 남아 있고 다시 시작할 수 있다', () => {
    const { room, rooms } = openLiveDemo(3);
    const human = room.join({ connectionId: 'human-1' });
    expect(human.ok).toBe(true);
    room.startRound();
    runUntilFinale(room, 20 * 60);
    expect(room.phase).toBe('finale');

    room.openRound();
    vi.advanceTimersByTime(1_000);
    expect(room.phase).toBe('lobby');
    expect(room.snapshot().participants.filter((p) => p.isExample)).toHaveLength(3);

    vi.advanceTimersByTime(120_000);
    expect(room.phase).toBe('lobby');
    room.startRound();
    const phases = runUntilFinale(room, 20 * 60);
    expect(phases).toContain('speaking');
    expect(phases.at(-1)).toBe('finale');
    rooms.dispose();
  });
});
