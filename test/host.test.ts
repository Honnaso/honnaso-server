import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostCommand } from '../src/contract.js';
import { makeRoom, recordingOutput } from './helpers.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(n = 3) {
  const rec = recordingOutput();
  const room = makeRoom({ output: rec.output });
  const h = room.join({ connectionId: 'host', isHost: true });
  if (!h.ok) throw new Error();
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = room.join({ connectionId: `c${i}` });
    if (!r.ok) throw new Error();
    ids.push(r.data.participantId);
    room.apply(r.data.participantId);
  }
  return { room, rec, host: h.data.participantId, ids };
}

describe('#12 운영자 API', () => {
  it('운영자 한 명이 방을 열고 회차를 시작할 수 있다', () => {
    const { room, host } = setup();
    expect(room.hostCommand(host, { type: 'open_room' }).ok).toBe(true);
    expect(room.phase).toBe('lobby');
    for (const id of room.members().filter((m) => !m.isHost).map((m) => m.id)) room.apply(id);
    expect(room.hostCommand(host, { type: 'start_round' }).ok).toBe(true);
    expect(room.phase).toBe('calling');
  });

  it('강제 음소거 시 서버가 발언권을 즉시 회수한다', () => {
    const { room, host } = setup();
    room.hostCommand(host, { type: 'start_round' });
    const s = room.stage!.speakerId;
    room.acceptCall(s, 1);
    room.startSpeech(s, 1);
    expect(room.hostCommand(host, { type: 'force_mute', turn: 1 }).ok).toBe(true);
    expect(room.floorHolder).toBeNull();
    expect(room.voiceFloor).not.toBe('speaker');
  });

  it('다음 순서: 호명·발표 중 어디서든 바로 다음 사람을 호명한다', () => {
    const { room, host } = setup();
    room.hostCommand(host, { type: 'start_round' });
    room.acceptCall(room.stage!.speakerId, 1);
    expect(room.hostCommand(host, { type: 'next', turn: 1 }).ok).toBe(true);
    expect(room.turn).toBe(2);
    expect(room.phase).toBe('calling');

    const s = room.stage!.speakerId;
    room.acceptCall(s, 2);
    room.startSpeech(s, 2);
    expect(room.hostCommand(host, { type: 'next', turn: 1 })).toEqual({ ok: false, error: 'stale_turn' });
    expect(room.hostCommand(host, { type: 'next', turn: 2 }).ok).toBe(true);
    expect(room.floorHolder).toBeNull();
    expect(room.turn).toBe(3);
    expect(room.hasSpoken(s)).toBe(true);
  });

  it('발표 마감: 남은 신청을 비우고 지금 발표가 끝나면 마무리로 간다', () => {
    const { room, host, ids } = setup();
    room.hostCommand(host, { type: 'start_round' });
    const s = room.stage!.speakerId;
    room.acceptCall(s, 1);
    room.startSpeech(s, 1);
    expect(room.hostCommand(host, { type: 'close_speeches' }).ok).toBe(true);
    expect(room.snapshot().queue).toEqual([]);
    expect(room.phase).toBe('speaking');
    expect(room.apply(ids.find((id) => id !== s)!)).toEqual({ ok: false, error: 'wrong_phase' });
    room.endSpeech(s, 1);
    vi.advanceTimersByTime(10_000);
    expect(room.phase).toBe('finale');
  });

  it('메시지 숨김과 회차 종료가 동작한다', () => {
    const { room, rec, host } = setup();
    expect(room.hostCommand(host, { type: 'hide_message', messageId: 'm' }).ok).toBe(true);
    expect(rec.broadcasts.at(-1)?.event).toBe('chat:hidden');
    expect(room.hostCommand(host, { type: 'end_round' }).ok).toBe(true);
    expect(room.phase).toBe('ended');
  });

  it('운영자 권한이 없는 참가자의 호출은 모두 거부된다', () => {
    const { room, ids } = setup();
    const commands: HostCommand[] = [
      { type: 'open_room' },
      { type: 'start_round' },
      { type: 'force_mute', turn: 0 },
      { type: 'hide_message', messageId: 'm' },
      { type: 'next', turn: 0 },
      { type: 'close_speeches' },
      { type: 'end_round' },
    ];
    for (const cmd of commands) expect(room.hostCommand(ids[0]!, cmd)).toEqual({ ok: false, error: 'not_allowed' });
    expect(room.phase).toBe('lobby');
  });
});
