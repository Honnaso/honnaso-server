import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { content } from '../src/content/index.js';
import { SANTA_INTENTS } from '../src/contract.js';
import { Room } from '../src/room/room.js';
import { composeLine } from '../src/santa/lines.js';
import { generateLine, type SantaInput } from '../src/santa/llm.js';
import { validateLlmOutput } from '../src/santa/validate.js';
import { drawTopic } from '../src/topics/draw.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const opts = { intent: 'speaker_done' as const, allowed: ['speaker_done' as const], recentLines: ['다음 소개를 들어볼까요?'] };
const json = (line: string, intent = 'speaker_done') => JSON.stringify({ intent, line });

describe('#9 LLM 출력 검증', () => {
  it('형식, 허용 intent, 길이, 금지 표현, 개인정보, 반복을 검사한다', () => {
    expect(validateLlmOutput(json('멋진 소개였습니다! 박수 부탁드려요.'), opts)).toEqual({
      ok: true,
      line: '멋진 소개였습니다! 박수 부탁드려요.',
    });
    expect(validateLlmOutput('그냥 문장', opts)).toMatchObject({ ok: false, reason: 'json' });
    expect(validateLlmOutput(json('좋아요', 'closing'), opts)).toMatchObject({ ok: false, reason: 'intent' });
    expect(validateLlmOutput(json('가'.repeat(81)), opts)).toMatchObject({ ok: false, reason: 'length' });
    expect(validateLlmOutput(json('하나. 둘. 셋. 넷.'), opts)).toMatchObject({ ok: false, reason: 'length' });
    expect(validateLlmOutput(json('힘내세요, 곧 생길 거예요.'), opts)).toMatchObject({ ok: false, reason: 'banned' });
    expect(validateLlmOutput(json('010-1234-5678로 연락 주세요.'), opts)).toMatchObject({ ok: false, reason: 'personal' });
    expect(validateLlmOutput(json('다음 소개를 들어볼까요?'), opts)).toMatchObject({ ok: false, reason: 'repeat' });
  });
});

describe('#9 LLM 호출과 대체 멘트', () => {
  const input: SantaInput = { intent: 'speaker_done', recent_lines: [] };
  const base = { input, fallback: '대체', allowed: ['speaker_done' as const], timeoutMs: 3000, isCurrent: () => true };

  it('LLM이 없으면(D-04) 대체 멘트를 쓴다', async () => {
    expect(await generateLine(base)).toBe('대체');
  });

  it('호출 실패, 3초 초과, 검증 실패면 대체 멘트를 쓴다', async () => {
    expect(await generateLine({ ...base, generator: async () => Promise.reject(new Error('x')) })).toBe('대체');
    const slow = generateLine({ ...base, generator: () => new Promise(() => {}) });
    await vi.advanceTimersByTimeAsync(3000);
    expect(await slow).toBe('대체');
    expect(await generateLine({ ...base, generator: async () => json('힘내세요!') })).toBe('대체');
    expect(await generateLine({ ...base, generator: async () => json('오~ 멋진 소개!') })).toBe('오~ 멋진 소개!');
  });

  it('늦게 도착한 응답은 순번이 바뀌었으면 버린다', async () => {
    let current = true;
    const pending = generateLine({
      ...base,
      isCurrent: () => current,
      generator: () => new Promise((r) => setTimeout(() => r(json('오~')), 1000)),
    });
    current = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toBeNull();
  });

  it('호명(call_speaker)은 LLM을 부르지 않는 고정 템플릿이다', async () => {
    const generator = vi.fn(async () => json('바뀐 호명', 'call_speaker'));
    const res = await generateLine({ ...base, input: { intent: 'call_speaker', recent_lines: [] }, generator, fallback: 'A 씨, 나오세요.' });
    expect(res).toBe('A 씨, 나오세요.');
    expect(generator).not.toHaveBeenCalled();
  });

  it('LLM 입력에는 사연·채팅·카드 본문 자리가 없다', () => {
    type Keys = keyof SantaInput;
    expectTypeOf<Extract<Keys, 'text' | 'story' | 'chat' | 'card' | 'cards'>>().toBeNever();
  });
});

describe('#9 산타 멘트', () => {
  it('5-5 표의 17개 intent를 모두 지원한다', () => {
    for (const intent of SANTA_INTENTS) expect(composeLine(content, intent).text.length).toBeGreaterThan(0);
  });

  it('LLM 없이 대체 멘트만으로 한 회차가 마무리까지 가고 각 단계에 맞는 멘트를 낸다', () => {
    const room = new Room({
      id: 'r',
      mode: 'live',
      roomCode: 'XMAS',
      content,
      drawTopic: (used) => drawTopic(content.topics, used, Math.random),
    });
    const h = room.join({ connectionId: 'h', isHost: true });
    expect(room.snapshot().santa?.intent).toBeDefined();
    const a = room.join({ connectionId: 'a' });
    if (!h.ok || !a.ok) throw new Error();
    const id = a.data.participantId;
    const nickname = room.member(id)!.nickname;
    room.apply(id);
    room.hostCommand(h.data.participantId, { type: 'start_round' });
    expect(room.recentLines).toContain(`${nickname} 씨, 나오세요.`);
    room.acceptCall(id, 1);
    expect(room.recentLines.at(-1)).toBe(`${nickname} 씨의 주제는 '${room.stage!.topic!.text}'입니다. 마이크 켜 드릴게요.`);
    room.startSpeech(id, 1);
    room.endSpeech(id, 1);
    expect(room.recentLines.at(-1)).toBe('멋진 소개 감사합니다! 박수 부탁드립니다.');
    vi.advanceTimersByTime(10_000);
    expect(room.phase).toBe('finale');
    expect(room.recentLines).toEqual([
      '멋진 소개 감사합니다! 박수 부탁드립니다.',
      '오늘은 모두가 소개한 것만으로 주인공입니다.',
      '오늘 함께한 당당한 솔로 여러분, 메리 크리스마스!',
    ]);
  });
});
