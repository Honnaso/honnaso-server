import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Phase, PublicState, TmiCard } from '../src/contract.js';
import { content } from '../src/content/index.js';
import { RoomRegistry } from '../src/room/registry.js';
import { Room, SANTA_TIMING } from '../src/room/room.js';
import { SoloDirector, SOLO_SETTINGS } from '../src/solo/director.js';
import { EXAMPLE_CARDS, EXAMPLE_SCRIPTS, GENERIC_SCRIPT } from '../src/solo/scripts.js';
import { connectClient, nextState, recordingOutput, startApp } from './helpers.js';

/** 실제 서비스와 같은 설정(산타 읽기 시간 포함)으로 체험 방을 연다 */
function openSolo() {
  const rec = recordingOutput();
  let director: SoloDirector | undefined;
  const rooms = new RoomRegistry({
    content,
    roomCode: 'XMAS',
    output: rec.output,
    soloSettings: { ...SANTA_TIMING, ...SOLO_SETTINGS },
    soloDriver: (room) => (director = new SoloDirector(room)),
  });
  const room = rooms.openSolo('socket-1');
  const joined = room.join({ connectionId: 'socket-1' });
  if (!joined.ok) throw new Error(joined.error);
  return { rooms, room, rec, user: joined.data.participantId, director: director! };
}

/** 1초씩 흘려 보내며 매 순간의 상태를 지켜본다 */
function watch(room: Room, maxSeconds: number, onTick: (s: PublicState) => void = () => {}) {
  const phases: Phase[] = [];
  for (let i = 0; i < maxSeconds && room.phase !== 'finale'; i++) {
    vi.advanceTimersByTime(1_000);
    const s = room.snapshot();
    if (phases.at(-1) !== s.phase) phases.push(s.phase);
    onTick(s);
  }
  return phases;
}

const cardsTo = (rec: ReturnType<typeof recordingOutput>, id: string) =>
  rec.sent.filter((x) => x.to === id && x.event === 'reward:cards').map((x) => (x.args[0] as { cards: TmiCard[] }).cards);

describe('#11 혼자 체험', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('혼자 열고 마이크 없이 기다리기만 해도 쇼가 시작부터 마무리까지 진행된다', () => {
    const { room, rec, user, director } = openSolo();
    expect(room.snapshot().participants.filter((p) => p.isExample)).toHaveLength(2);

    const scripts = new Map<string, string>();
    const phases = watch(room, 15 * 60, (s) => {
      if (s.phase === 'speaking' && s.stage?.exampleScript) scripts.set(s.stage.speakerId, s.stage.exampleScript);
    });

    expect(phases[0]).toBe('lobby');
    expect(phases).toContain('calling');
    expect(phases).toContain('speaking');
    expect(phases).toContain('empathy');
    expect(phases.at(-1)).toBe('finale');
    // 봇 둘 다 예시 원고로 발표했고, 체험자는 30초 기한이 지나 건너뛰었다
    expect([...scripts.keys()].sort()).toEqual([...director.bots].sort());
    expect(room.hasSpoken(user)).toBe(false);
    for (const text of scripts.values()) expect([...Object.values(EXAMPLE_SCRIPTS), GENERIC_SCRIPT]).toContain(text);

    // 카드 수령까지 체험한다: 산타 카드 + 예시 카드
    vi.advanceTimersByTime(1_000);
    const [cards] = cardsTo(rec, user);
    expect(cards?.map((c) => c.source)).toEqual(['santa', 'example', 'example']);
    expect(cards?.map((c) => c.text).slice(1)).toEqual([...EXAMPLE_CARDS]);
  });

  it('체험자가 마이크로 발표하면 같은 상태 머신으로 진행되고, 발표 시간은 설정값으로 짧다', () => {
    const { room, user } = openSolo();
    let spoke = false;
    watch(room, 15 * 60, (s) => {
      if (s.phase === 'calling' && s.stage?.speakerId === user && s.voiceFloor === null && !spoke) {
        expect(room.startSpeech(user, s.turn).ok).toBe(true);
        spoke = true;
        const stage = room.stage!;
        expect(stage.endsAt! - stage.startedAt!).toBe(60_000);
        expect(stage.exampleScript).toBeNull();
      }
    });
    expect(spoke).toBe(true);
    expect(room.hasSpoken(user)).toBe(true);
    expect(room.phase).toBe('finale');
  });

  it('봇과 예시 카드는 "예시"로 표시되고, 사람에게는 원고 경로가 없다', () => {
    const { room, user, director } = openSolo();
    for (const id of director.bots) {
      expect(room.snapshot().participants.find((p) => p.id === id)?.isExample).toBe(true);
    }
    expect(room.snapshot().participants.find((p) => p.id === user)?.isExample).toBe(false);
    expect(room.setExampleScript(user, room.turn, '사람 원고')).toEqual({ ok: false, error: 'not_allowed' });
  });

  it('체험의 대기열·채팅·공감·카드는 실제 회차와 분리된다', () => {
    const { rooms, room, user } = openSolo();
    const liveBefore = rooms.live.snapshot();
    room.submitCard(user, '체험에서 쓴 카드');
    room.chat(user, '체험 채팅');
    watch(room, 15 * 60);
    expect(room.phase).toBe('finale');

    const live = rooms.live.snapshot();
    expect(live.phase).toBe('lobby');
    expect(live.participants).toEqual([]);
    expect(live.queue).toEqual([]);
    expect(live.turn).toBe(liveBefore.turn);
    expect(rooms.live.cardsFor('anyone').map((c) => c.source)).toEqual(['santa']);
  });

  it('체험 방을 닫으면 진행자 타이머도 멈춘다', () => {
    const { rooms, room } = openSolo();
    rooms.closeSolo('socket-1');
    expect(rooms.soloCount).toBe(0);
    vi.advanceTimersByTime(10 * 60_000);
    expect(room.phase).toBe('lobby');
  });
});

describe('#11 소켓으로 혼자 체험 입장', () => {
  const cleanups: (() => Promise<void> | void)[] = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });

  it('혼자 체험으로 들어오면 비공개 방에 예시 참가자 둘과 함께 대기실에서 시작한다', async () => {
    const app = await startApp();
    cleanups.push(() => app.http.close());
    const user = await connectClient(app.url);
    cleanups.push(() => void user.close());
    const state = nextState(user, (s) => s.participants.length === 3);
    const joined = await user.emitWithAck('room:join', { mode: 'solo' });
    expect(joined.ok).toBe(true);
    const s = await state;
    expect(s).toMatchObject({ mode: 'solo', roomCode: null, phase: 'lobby' });
    expect(s.participants.filter((p) => p.isExample)).toHaveLength(2);
    expect(app.rooms.live.snapshot().participants).toEqual([]);
  });
});
