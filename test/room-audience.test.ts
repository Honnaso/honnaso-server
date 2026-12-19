import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeRoom, recordingOutput } from './helpers.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** 운영자 + n명, 첫 호명자가 발표 중. audience는 발표자를 뺀 참가자 */
function speaking(n = 5, settings = {}) {
  const rec = recordingOutput();
  const room = makeRoom({ output: rec.output, settings: { maxParticipants: n + 1, ...settings } });
  const h = room.join({ connectionId: 'host', isHost: true });
  if (!h.ok) throw new Error();
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = room.join({ connectionId: `c${i}` });
    if (!r.ok) throw new Error(r.error);
    ids.push(r.data.participantId);
  }
  room.hostCommand(h.data.participantId, { type: 'start_round' });
  const speaker = room.stage!.speakerId;
  room.startSpeech(speaker, 1);
  const audience = ids.filter((id) => id !== speaker);
  return { room, rec, host: h.data.participantId, speaker, audience };
}

describe('#8 리액션 이모지', () => {
  it('발표 중 발표자가 아닌 사람이 보내면 보낸 사람 없이 방 전체에 바로 보낸다', () => {
    const { room, rec, speaker, audience } = speaking(3);
    expect(room.sendReaction(audience[0]!, 1, 'clap').ok).toBe(true);
    expect(rec.broadcasts.at(-1)).toEqual({ event: 'reaction:show', args: [{ turn: 1, emoji: 'clap' }] });
    expect(room.sendReaction(speaker, 1, 'clap')).toEqual({ ok: false, error: 'not_allowed' });
    expect(room.sendReaction(audience[1]!, 1, 'poop')).toEqual({ ok: false, error: 'invalid_input' });
    expect(room.sendReaction(audience[1]!, 0, 'heart')).toEqual({ ok: false, error: 'stale_turn' });
  });

  it('사용자당 1초에 1회로 연타를 막는다 (D-13)', () => {
    const { room, audience } = speaking(3);
    const a = audience[0]!;
    expect(room.sendReaction(a, 1, 'fire').ok).toBe(true);
    expect(room.sendReaction(a, 1, 'fire')).toEqual({ ok: false, error: 'rate_limited' });
    expect(room.sendReaction(audience[1]!, 1, 'fire').ok).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(room.sendReaction(a, 1, 'fire').ok).toBe(true);
  });

  it('발표 중이 아니면 보낼 수 없고, 집계와 수상에 영향이 없다', () => {
    const { room, speaker, audience } = speaking(2);
    for (let i = 0; i < 5; i++) {
      room.sendReaction(audience[0]!, 1, 'heart');
      vi.advanceTimersByTime(1_000);
    }
    room.endSpeech(speaker, 1);
    expect(room.sendReaction(audience[0]!, 1, 'heart')).toEqual({ ok: false, error: 'wrong_phase' });
    vi.advanceTimersByTime(10_000);
    vi.runOnlyPendingTimers();
    vi.advanceTimersByTime(60_000);
    expect(room.snapshot().result?.winners ?? []).toEqual([]);
  });
});

describe('#14 잠깐만요', () => {
  it('관객의 절반 이상이 누르면 음성을 바로 끊고 interrupt 후 다음 순서로 (5명 방이면 4명 중 2명)', () => {
    const { room, speaker, audience } = speaking(5);
    expect(audience).toHaveLength(4);
    expect(room.requestStop(audience[0]!, 1).ok).toBe(true);
    expect(room.phase).toBe('speaking');
    expect(room.floorHolder?.id).toBe(speaker);
    expect(room.requestStop(audience[0]!, 1)).toEqual({ ok: false, error: 'duplicate' });

    expect(room.requestStop(audience[1]!, 1).ok).toBe(true);
    expect(room.floorHolder).toBeNull();
    expect(room.snapshot().santa?.intent === 'interrupt' || room.recentLines.includes('잠시 쉬어가겠습니다. 다음 분을 모시겠습니다.')).toBe(true);
    expect(room.turn).toBe(2);
    expect(room.phase).toBe('calling');
  });

  it('발표자·운영자는 누를 수 없고, 발표 중에만 받는다', () => {
    const { room, host, speaker, audience } = speaking(3);
    expect(room.requestStop(speaker, 1)).toEqual({ ok: false, error: 'not_allowed' });
    expect(room.requestStop(host, 1)).toEqual({ ok: false, error: 'not_allowed' });
    room.endSpeech(speaker, 1);
    expect(room.requestStop(audience[0]!, 1)).toEqual({ ok: false, error: 'wrong_phase' });
  });

  it('누가 눌렀는지는 누른 사람 본인 self 상태에만 있다', () => {
    const { room, speaker, audience } = speaking(5);
    room.requestStop(audience[0]!, 1);
    expect(room.selfState(audience[0]!)?.stopRequested).toBe(true);
    expect(room.selfState(audience[1]!)?.stopRequested).toBe(false);
    expect(room.selfState(speaker)?.stopRequested).toBe(false);
    expect(JSON.stringify(room.snapshot())).not.toContain('stop');
  });

  it('중단된 발표자는 공감왕 후보에서만 빠진다', () => {
    const { room, speaker, audience } = speaking(3);
    room.sendEmpathy(audience[0]!, 1);
    room.requestStop(audience[0]!, 1);
    room.requestStop(audience[1]!, 1);
    expect(room.hasSpoken(speaker)).toBe(true);
    while (room.phase === 'calling') vi.advanceTimersByTime(30_000);
    expect(room.phase).toBe('finale');
    expect(room.snapshot().result?.winners.map((w) => w.id)).not.toContain(speaker);
  });
});

describe('#15 앵콜', () => {
  it('관객 절반 이상이면 바로 +1분, 성립 안내는 자막 전용', () => {
    const { room, audience } = speaking(5);
    const endsAt = room.stage!.endsAt!;
    room.requestEncore(audience[0]!, 1);
    expect(room.stage!.endsAt).toBe(endsAt);
    room.requestEncore(audience[1]!, 1);
    expect(room.stage!.endsAt).toBe(endsAt + 60_000);
    expect(room.stage!.encoreCount).toBe(1);
    expect(room.snapshot().santa).toMatchObject({ intent: 'extend', delivery: 'caption' });
    expect(room.voiceFloor).toBe('speaker');
    expect(room.selfState(audience[0]!)?.encoreRequested).toBe(false);
  });

  it('늘어난 시간만큼 발표 타이머가 다시 걸린다', () => {
    const { room, audience } = speaking(3, { speechMs: 60_000 });
    room.requestEncore(audience[0]!, 1);
    vi.advanceTimersByTime(60_000);
    expect(room.phase).toBe('speaking');
    vi.advanceTimersByTime(60_000);
    expect(room.phase).toBe('empathy');
  });

  it('한 발표에서 최대 2회까지', () => {
    const { room, audience } = speaking(3);
    for (let i = 0; i < 2; i++) expect(room.requestEncore(audience[0]!, 1).ok).toBe(true);
    expect(room.stage!.encoreCount).toBe(2);
    expect(room.requestEncore(audience[0]!, 1)).toEqual({ ok: false, error: 'wrong_phase' });
  });

  it('발표자가 거절하면 추가분을 회수하고 더 늘리지 않는다 (D-19)', () => {
    const { room, speaker, audience } = speaking(3, { speechMs: 60_000 });
    const endsAt = room.stage!.endsAt!;
    expect(room.declineEncore(speaker, 1)).toEqual({ ok: false, error: 'wrong_phase' });
    room.requestEncore(audience[0]!, 1);
    expect(room.declineEncore(audience[0]!, 1)).toEqual({ ok: false, error: 'not_allowed' });
    expect(room.declineEncore(speaker, 1).ok).toBe(true);
    expect(room.stage).toMatchObject({ endsAt, encoreDeclined: true });
    expect(room.requestEncore(audience[1]!, 1)).toEqual({ ok: false, error: 'wrong_phase' });
    vi.advanceTimersByTime(60_000);
    expect(room.phase).toBe('empathy');
  });

  it('앵콜은 공감 수에 영향을 주지 않고, 잠깐만요가 우선한다', () => {
    const { room, speaker, audience } = speaking(5);
    room.requestEncore(audience[0]!, 1);
    room.requestEncore(audience[1]!, 1);
    expect(room.stage!.encoreCount).toBe(1);
    room.requestStop(audience[2]!, 1);
    room.requestStop(audience[3]!, 1);
    expect(room.hasSpoken(speaker)).toBe(true);
    expect(room.turn).toBe(2);
    expect(room.requestEncore(audience[0]!, 1)).toEqual({ ok: false, error: 'stale_turn' });
    while (room.phase === 'calling') vi.advanceTimersByTime(30_000);
    expect(room.snapshot().result?.winners ?? []).toEqual([]);
  });
});
