import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TmiCard } from '../src/contract.js';
import { content } from '../src/content/index.js';
import type { Room } from '../src/room/room.js';
import { containsPersonalInfo } from '../src/safety/pii.js';
import { makeRoom, recordingOutput } from './helpers.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(n: number) {
  const rec = recordingOutput();
  const room = makeRoom({ output: rec.output });
  const h = room.join({ connectionId: 'host', isHost: true });
  if (!h.ok) throw new Error();
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = room.join({ connectionId: `c${i}` });
    if (!r.ok) throw new Error();
    ids.push(r.data.participantId);
  }
  return { room, rec, host: h.data.participantId, ids };
}

/** 전원 자동 호명(D-27). speakers만 발표하고 나머지는 30초 기한을 넘긴다. votes(speaker)가 공감을 보낸다 */
function runShow(room: Room, host: string, speakers: string[], votes: (s: string) => string[]) {
  room.hostCommand(host, { type: 'start_round' });
  while (room.phase === 'calling') {
    const s = room.stage!.speakerId;
    if (!speakers.includes(s)) {
      vi.advanceTimersByTime(30_000);
      continue;
    }
    room.startSpeech(s, room.turn);
    for (const v of votes(s)) room.sendEmpathy(v, room.turn);
    room.endSpeech(s, room.turn);
    vi.advanceTimersByTime(10_000);
  }
}

const cardsSentTo = (rec: ReturnType<typeof recordingOutput>, id: string) =>
  rec.sent.filter((x) => x.to === id && x.event === 'reward:cards').map((x) => (x.args[0] as { cards: TmiCard[] }).cards);

describe('#7 TMI 카드', () => {
  it('80자 제한, 한 사람 한 장, 건너뛰어도 된다', () => {
    const { room, ids } = setup(2);
    expect(room.submitCard(ids[0]!, 'x'.repeat(81))).toEqual({ ok: false, error: 'invalid_input' });
    expect(room.submitCard(ids[0]!, '나는 혼자 붕어빵 먹을 때 제일 행복하다').ok).toBe(true);
    expect(room.submitCard(ids[0]!, '두 번째')).toEqual({ ok: false, error: 'duplicate' });
    expect(room.selfState(ids[0]!)?.cardSubmitted).toBe(true);
    expect(room.selfState(ids[1]!)?.cardSubmitted).toBe(false);
  });

  it('연락처·실명 필터가 서버에서 동작한다', () => {
    for (const bad of [
      '010-1234-5678로 연락주세요',
      'abc@test.com',
      '인스타 @honnaso_kim 팔로우',
      '카톡 아이디 알려드릴게요',
      '제 이름은 김철수입니다',
      'https://example.com',
    ]) {
      expect(containsPersonalInfo(bad)).toBe(true);
    }
    expect(containsPersonalInfo('혼자 크리스마스 트리 만들기 3년째')).toBe(false);
    const { room, ids } = setup(1);
    expect(room.submitCard(ids[0]!, '제 번호는 01012345678')).toEqual({ ok: false, error: 'filtered' });
  });

  it('작성자는 드러나지 않고, 산타 카드가 항상 있으며, 본인 카드는 본인에게 가지 않는다', () => {
    const { room, rec, host, ids } = setup(3);
    const [a, b, c] = ids as [string, string, string];
    room.submitCard(a, 'A의 TMI');
    room.submitCard(b, 'B의 TMI');
    runShow(room, host, [a], () => [b, c]);

    const [cards] = cardsSentTo(rec, a);
    expect(cards).toBeDefined();
    expect(cards!.map((x) => x.text)).toEqual([content.santaCard.text, 'B의 TMI']);
    expect(cards![0]!.source).toBe('santa');
    expect(JSON.stringify(cards)).not.toContain(b);
    expect(room.snapshot().result?.cardCount).toBe(3);
  });

  it('카드가 한 장도 없어도 산타 카드로 0장이 아니다', () => {
    const { room, rec, host, ids } = setup(2);
    runShow(room, host, [ids[0]!], () => [ids[1]!]);
    expect(room.snapshot().result?.cardCount).toBe(1);
    expect(cardsSentTo(rec, ids[0]!)[0]).toHaveLength(1);
  });

  it('공동 1등이면 각자 모든 카드를 받고, 수상자가 아니면 카드를 받지 않는다', () => {
    const { room, rec, host, ids } = setup(4);
    const [a, b, c, d] = ids as [string, string, string, string];
    room.submitCard(c, 'C 카드');
    room.submitCard(d, 'D 카드');
    runShow(room, host, [a, b], () => [c]);

    expect(room.snapshot().result?.winners.map((w) => w.id).sort()).toEqual([a, b].sort());
    expect(cardsSentTo(rec, a)[0]!.map((x) => x.text)).toEqual([content.santaCard.text, 'C 카드', 'D 카드']);
    expect(cardsSentTo(rec, b)[0]!.map((x) => x.text)).toEqual([content.santaCard.text, 'C 카드', 'D 카드']);
    expect(cardsSentTo(rec, c)).toEqual([]);
    expect(rec.broadcasts.some((x) => x.event === 'reward:cards')).toBe(false);
    expect(JSON.stringify(room.snapshot())).not.toContain('C 카드');
  });

  it('카드 내용은 산타 멘트에 들어가지 않는다', () => {
    const { room, host, ids } = setup(2);
    room.submitCard(ids[1]!, '비밀 TMI 문장');
    runShow(room, host, [ids[0]!], () => [ids[1]!]);
    vi.runAllTimers();
    expect(room.recentLines.join()).not.toContain('비밀 TMI');
  });

  it('회차 종료 후 카드는 삭제된다', () => {
    const { room, host, ids } = setup(2);
    room.submitCard(ids[1]!, '사라질 카드');
    runShow(room, host, [ids[0]!], () => [ids[1]!]);
    room.hostCommand(host, { type: 'end_round' });
    expect(room.cardsFor(ids[0]!).map((c) => c.text)).toEqual([content.santaCard.text]);
  });

  it('회차가 끝나면 카드를 받은 사람에게 빈 reward:cards를 보내 열린 카드를 지운다 (#26)', () => {
    const { room, rec, host, ids } = setup(2);
    runShow(room, host, [ids[0]!], () => [ids[1]!]);
    expect(cardsSentTo(rec, ids[0]!)).toHaveLength(1);
    room.hostCommand(host, { type: 'end_round' });
    expect(cardsSentTo(rec, ids[0]!).at(-1)).toEqual([]);
    expect(cardsSentTo(rec, ids[1]!)).toEqual([]);

    // 바로 새 회차를 열어도 한 번만 보낸다
    room.hostCommand(host, { type: 'open_room' });
    expect(cardsSentTo(rec, ids[0]!)).toHaveLength(2);
  });

  it('마무리에서 바로 방을 다시 열어도 열린 카드를 지운다', () => {
    const { room, rec, host, ids } = setup(2);
    runShow(room, host, [ids[0]!], () => [ids[1]!]);
    room.hostCommand(host, { type: 'open_room' });
    expect(cardsSentTo(rec, ids[0]!).at(-1)).toEqual([]);
  });
});

