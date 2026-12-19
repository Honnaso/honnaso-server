import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { content } from '../src/content/index.js';
import { Room } from '../src/room/room.js';
import type { VoiceGate } from '../src/voice/gate.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup() {
  const log: string[] = [];
  const voice: VoiceGate = {
    grant: (_room, id, turn) => log.push(`grant ${id}@${turn}`),
    revoke: (_room, id, turn) => log.push(`revoke ${id}@${turn}`),
  };
  const room = new Room({ id: 'r', mode: 'live', roomCode: 'XMAS', content, voice });
  const h = room.join({ connectionId: 'host', isHost: true });
  if (!h.ok) throw new Error();
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    const r = room.join({ connectionId: `c${i}` });
    if (!r.ok) throw new Error();
    ids.push(r.data.participantId);
    room.apply(r.data.participantId);
  }
  room.hostCommand(h.data.participantId, { type: 'start_round' });
  const startCurrent = () => {
    const s = room.stage!.speakerId;
    room.acceptCall(s, room.turn);
    room.startSpeech(s, room.turn);
    return s;
  };
  return { room, host: h.data.participantId, ids, log, startCurrent };
}

describe('#3 단일 발언권과 송출 권한', () => {
  it('접속 직후와 호명·수락만으로는 발언권이 없고, 시작을 눌러야 생긴다', () => {
    const { room, log } = setup();
    const s = room.stage!.speakerId;
    expect(room.voiceFloor).toBeNull();
    room.acceptCall(s, 1);
    expect(room.voiceFloor).toBeNull();
    expect(log).toEqual([]);
    room.startSpeech(s, 1);
    expect(room.floorHolder).toEqual({ id: s, turn: 1 });
    expect(log).toEqual([`grant ${s}@1`]);
  });

  it('발언권은 현재 발표자 한 명뿐이고, 다른 사람은 시작할 수 없다', () => {
    const { room, ids } = setup();
    const s = room.stage!.speakerId;
    room.acceptCall(s, 1);
    const other = ids.find((id) => id !== s)!;
    expect(room.startSpeech(other, 1)).toEqual({ ok: false, error: 'not_allowed' });
    room.startSpeech(s, 1);
    expect(room.startSpeech(other, 1).ok).toBe(false);
    expect(room.floorHolder?.id).toBe(s);
  });

  it.each([
    ['종료', (r: Room, s: string) => r.endSpeech(s, r.turn)],
    ['시간 초과', () => vi.advanceTimersByTime(5 * 60_000)],
    ['이탈', (r: Room, s: string) => r.disconnect(s, r.member(s)!.connectionId!)],
    ['강제 음소거', (r: Room) => r.forceMute(r.turn)],
  ])('%s 후 이전 발표자의 송출 권한이 회수된다', (_name, end) => {
    const { room, log, startCurrent } = setup();
    const s = startCurrent();
    end(room, s);
    expect(room.floorHolder).toBeNull();
    expect(room.voiceFloor).toBeNull();
    expect(log).toEqual([`grant ${s}@1`, `revoke ${s}@1`]);
  });

  it('운영자만 강제 음소거할 수 있다', () => {
    const { room, host, ids, startCurrent } = setup();
    const s = startCurrent();
    const other = ids.find((id) => id !== s)!;
    expect(room.hostCommand(other, { type: 'force_mute', turn: 1 })).toEqual({ ok: false, error: 'not_allowed' });
    expect(room.hostCommand(host, { type: 'force_mute', turn: 1 }).ok).toBe(true);
    expect(room.floorHolder).toBeNull();
  });

  it('뒤늦게 도착한 종료·강제 음소거는 순번 검증으로 무시되어 다음 발표자에게 영향을 주지 않는다', () => {
    const { room, host, log, startCurrent } = setup();
    const first = startCurrent();
    room.endSpeech(first, 1);
    vi.advanceTimersByTime(10_000);
    const second = startCurrent();
    expect(room.turn).toBe(2);

    expect(room.endSpeech(first, 1)).toEqual({ ok: false, error: 'stale_turn' });
    expect(room.endSpeech(second, 1)).toEqual({ ok: false, error: 'stale_turn' });
    expect(room.hostCommand(host, { type: 'force_mute', turn: 1 })).toEqual({ ok: false, error: 'stale_turn' });
    expect(room.floorHolder).toEqual({ id: second, turn: 2 });
    expect(log).toEqual([`grant ${first}@1`, `revoke ${first}@1`, `grant ${second}@2`]);
  });

  it('동시에 두 명 이상 송출 권한을 갖지 않는다 (전체 회차 동안 grant/revoke가 번갈아 나온다)', () => {
    const { room, host, log, startCurrent } = setup();
    for (let i = 0; i < 3; i++) {
      const s = startCurrent();
      if (i === 1) vi.advanceTimersByTime(5 * 60_000);
      else room.endSpeech(s, room.turn);
      vi.advanceTimersByTime(10_000);
    }
    room.hostCommand(host, { type: 'end_round' });
    const held = log.reduce((n, line) => {
      const next = n + (line.startsWith('grant') ? 1 : -1);
      expect(next).toBeLessThanOrEqual(1);
      expect(next).toBeGreaterThanOrEqual(0);
      return next;
    }, 0);
    expect(held).toBe(0);
  });

  it('발표 중 회차 종료·새 회차 준비도 발언권을 회수한다', () => {
    const { room, host, startCurrent } = setup();
    startCurrent();
    room.hostCommand(host, { type: 'open_room' });
    expect(room.floorHolder).toBeNull();
  });
});
