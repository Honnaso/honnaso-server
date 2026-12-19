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
    liveSettings: { speechMs: 60_000, ...SANTA_TIMING },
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

  it('사람이 마지막으로 들어오면 자동으로 시작해 봇 발표를 거쳐 마무리까지 간다', () => {
    const { room, rooms } = openLiveDemo(4);
    const joined = room.join({ connectionId: 'human-1' });
    expect(joined.ok).toBe(true);
    expect(room.snapshot().participants).toHaveLength(5);

    const phases = runUntilFinale(room, 20 * 60);
    expect(phases).toContain('calling');
    expect(phases).toContain('speaking');
    expect(phases.at(-1)).toBe('finale');
    rooms.dispose();
  });

  it('봇 4명이면 다섯 번째 사람 다음은 방이 가득 찬다', () => {
    const { room, rooms } = openLiveDemo(4);
    expect(room.join({ connectionId: 'human-1' }).ok).toBe(true);
    const extra = room.join({ connectionId: 'human-2' });
    expect(extra.ok).toBe(false);
    rooms.dispose();
  });

  it('운영자는 체험자로 보지 않아 운영자 입장만으로는 시작하지 않는다', () => {
    const { room, rooms } = openLiveDemo(3);
    room.join({ connectionId: 'host-1', isHost: true });
    vi.advanceTimersByTime(120_000);
    expect(room.phase).toBe('lobby');
    rooms.dispose();
  });

  it('운영자가 새 회차를 열면 봇이 남아 있고 다시 자동으로 진행된다', () => {
    const { room, rooms } = openLiveDemo(3);
    const human = room.join({ connectionId: 'human-1' });
    expect(human.ok).toBe(true);
    runUntilFinale(room, 20 * 60);
    expect(room.phase).toBe('finale');

    room.openRound();
    vi.advanceTimersByTime(1_000);
    expect(room.phase).toBe('lobby');
    expect(room.snapshot().participants.filter((p) => p.isExample)).toHaveLength(3);

    const phases = runUntilFinale(room, 20 * 60);
    expect(phases).toContain('speaking');
    expect(phases.at(-1)).toBe('finale');
    rooms.dispose();
  });
});
