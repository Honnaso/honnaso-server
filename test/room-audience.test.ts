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
