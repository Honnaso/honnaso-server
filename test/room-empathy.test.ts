import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Room } from '../src/room/room.js';
import { makeRoom } from './helpers.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** 운영자 + n명. 회차를 시작하면 모두 자동으로 대기열에 들어간다 */
function setup(n: number, opts: { bots?: number } = {}) {
  const room = makeRoom({ settings: { maxParticipants: 6 } });
  const h = room.join({ connectionId: 'host', isHost: true });
  if (!h.ok) throw new Error();
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = room.join({ connectionId: `c${i}`, isExample: i < (opts.bots ?? 0) });
    if (!r.ok) throw new Error(r.error);
    ids.push(r.data.participantId);
  }
  return { room, host: h.data.participantId, ids };
}

/** 지금 호명된 사람이 발표를 시작하게 한다 */
function startCurrent(room: Room): string {
  const s = room.stage!.speakerId;
  room.startSpeech(s, room.turn);
  return s;
}

/** 전원 자동 호명(D-27). speakers만 발표하고 나머지는 30초 기한을 넘긴다. votes(s)는 s에게 공감을 보낼 사람 */
function runShow(room: Room, host: string, speakers: string[], votes: (s: string) => string[]) {
  room.hostCommand(host, { type: 'start_round' });
  while (room.phase === 'calling') {
    if (!speakers.includes(room.stage!.speakerId)) {
      vi.advanceTimersByTime(30_000);
      continue;
    }
    const s = startCurrent(room);
    for (const v of votes(s)) room.sendEmpathy(v, room.turn);
    room.endSpeech(s, room.turn);
    vi.advanceTimersByTime(10_000);
  }
  return room.snapshot();
}

describe('#6 공감 집계', () => {
  it('발표자당 한 번만 받고 중복은 거부된다', () => {
    const { room, host, ids } = setup(2);
    room.hostCommand(host, { type: 'start_round' });
    const s = startCurrent(room);
    const v = ids.find((id) => id !== s)!;
    expect(room.sendEmpathy(v, room.turn)).toEqual({ ok: true, data: null });
    expect(room.sendEmpathy(v, room.turn)).toEqual({ ok: false, error: 'duplicate' });
    expect(room.sendEmpathy(s, room.turn)).toEqual({ ok: false, error: 'not_allowed' });
  });

  it('공감 구간(발표 종료 후 10초) 안에는 받고, 마감 후에는 거부된다', () => {
    const { room, host, ids } = setup(3);
    room.hostCommand(host, { type: 'start_round' });
    const s = startCurrent(room);
    const turn = room.turn;
    room.endSpeech(s, turn);
    const voter = ids.find((id) => id !== s)!;
    vi.advanceTimersByTime(9_999);
    expect(room.sendEmpathy(voter, turn).ok).toBe(true);
    vi.advanceTimersByTime(1);
    const late = ids.find((id) => id !== s && id !== voter)!;
    expect(room.sendEmpathy(late, turn).ok).toBe(false);
  });

  it('재접속해도 누른 상태가 유지된다', () => {
    const { room, host, ids } = setup(2);
    room.hostCommand(host, { type: 'start_round' });
    const s = startCurrent(room);
    const v = ids.find((id) => id !== s)!;
    const token = room.selfState(v)!.sessionToken;
    room.sendEmpathy(v, room.turn);
    room.disconnect(v, room.member(v)!.connectionId!);
    const back = room.join({ connectionId: 'new', sessionToken: token });
    expect(back.ok && back.data.empathyGivenTo).toEqual([s]);
  });

  it('공감 수와 순위는 스냅샷과 self 상태 어디에도 없다', () => {
    const { room, host, ids } = setup(3);
    const state = runShow(room, host, [ids[0]!], () => [ids[1]!, ids[2]!]);
    const json = JSON.stringify([state, room.selfState(ids[1]!)]);
    expect(json).not.toMatch(/"(count|votes|empathyCount|rank)"/);
    expect(state.result).toEqual({ winners: [{ id: ids[0], nickname: expect.any(String) }], cardCount: 1 });
  });

  it('공감 최다 발표자가 수상하고 동점이면 모두 공동 1등이다', () => {
    const { room, host, ids } = setup(4);
    const [a, b, c, d] = ids as [string, string, string, string];
    const votes: Record<string, string[]> = { [a]: [c, d], [b]: [c, d], [c]: [a] };
    const state = runShow(room, host, [a, b, c], (s) => votes[s] ?? []);
    expect(state.result?.winners.map((w) => w.id).sort()).toEqual([a, b].sort());
  });

  it('전원 동점이면 전원 수상, 공감 0개면 수상자 없음, 후보 1명도 정상 마무리', () => {
    {
      const { room, host, ids } = setup(3);
      const [a, b, c] = ids as [string, string, string];
      const state = runShow(room, host, [a, b, c], (s) => [ids.find((x) => x !== s)!]);
      expect(state.result?.winners).toHaveLength(3);
    }
    {
      const { room, host, ids } = setup(2);
      const state = runShow(room, host, ids, () => []);
      expect(state.phase).toBe('finale');
      expect(state.result?.winners).toEqual([]);
    }
    {
      const { room, host, ids } = setup(1);
      const state = runShow(room, host, ids, () => [host]);
      expect(state.result?.winners.map((w) => w.id)).toEqual([ids[0]]);
    }
  });

  it('봇의 공감은 집계에서 빠지고, 발표하지 않은 사람은 후보가 아니다', () => {
    const { room, host, ids } = setup(3, { bots: 1 });
    const [bot, a, b] = ids as [string, string, string];
    const state = runShow(room, host, [a], () => [bot]);
    expect(state.result?.winners).toEqual([]);
    expect(state.result?.winners.map((w) => w.id)).not.toContain(b);
  });
});
