import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { RoomSettings } from '../src/room/room.js';
import { joinMany, makeRoom } from './helpers.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function speaking(settings: Partial<RoomSettings> = {}) {
  const room = makeRoom({ settings });
  const h = room.join({ connectionId: 'host', isHost: true });
  if (!h.ok) throw new Error();
  const [a, b] = joinMany(room, 2);
  room.apply(a!);
  room.apply(b!);
  room.hostCommand(h.data.participantId, { type: 'start_round' });
  const speaker = room.stage!.speakerId;
  room.acceptCall(speaker, 1);
  room.startSpeech(speaker, 1);
  return { room, speaker };
}

describe('#4 발표 타이머', () => {
  it('발표 시간은 설정값이고 기본 5분이다', () => {
    expect(loadConfig({}).speechSeconds).toBe(300);
    expect(loadConfig({ SPEECH_SECONDS: '60' }).speechSeconds).toBe(60);
    expect(() => loadConfig({ SPEECH_SECONDS: '0' })).toThrow();

    const { room } = speaking();
    const stage = room.stage!;
    expect(stage.endsAt! - stage.startedAt!).toBe(5 * 60_000);
  });

  it('체험·시연에서는 줄여 쓸 수 있다', () => {
    const { room } = speaking({ speechMs: 90_000 });
    expect(room.stage!.endsAt! - room.stage!.startedAt!).toBe(90_000);
  });

  it('발표자는 언제든 종료할 수 있다', () => {
    const { room, speaker } = speaking();
    vi.advanceTimersByTime(3_000);
    expect(room.endSpeech(speaker, 1).ok).toBe(true);
    expect(room.phase).toBe('empathy');
    expect(room.voiceFloor).toBeNull();
  });

  it('시간이 끝나면 서버가 발언권을 회수한다', () => {
    const { room, speaker } = speaking();
    vi.advanceTimersByTime(5 * 60_000 - 1);
    expect(room.phase).toBe('speaking');
    vi.advanceTimersByTime(1);
    expect(room.phase).toBe('empathy');
    expect(room.voiceFloor).toBeNull();
    expect(room.hasSpoken(speaker)).toBe(true);
  });

  it('남은 시간 1분에 time_warning이 자막 전용으로 나간다', () => {
    const { room } = speaking();
    vi.advanceTimersByTime(4 * 60_000 - 1);
    expect(room.snapshot().santa?.intent).not.toBe('time_warning');
    vi.advanceTimersByTime(1);
    expect(room.snapshot().santa).toMatchObject({ intent: 'time_warning', delivery: 'caption', turn: 1 });
  });

  it('일찍 끝난 발표의 타이머는 다음 발표자에게 영향을 주지 않는다', () => {
    const { room, speaker } = speaking();
    room.endSpeech(speaker, 1);
    vi.advanceTimersByTime(10_000);
    const next = room.stage!.speakerId;
    room.acceptCall(next, 2);
    room.startSpeech(next, 2);
    vi.advanceTimersByTime(5 * 60_000 - 20_000);
    expect(room.phase).toBe('speaking');
    expect(room.stage?.speakerId).toBe(next);
  });
});
