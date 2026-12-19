import { SANTA_INTENTS, type SantaIntent } from '../contract.js';

/** 동정·위로, 놀림·험담 표현 (5-2, 5-4) */
const BANNED = [
  '힘내',
  '괜찮아',
  '괜찮을',
  '안타깝',
  '안쓰럽',
  '불쌍',
  '곧 생길',
  '생길 거',
  '위로',
  '외로우',
  '외롭',
  '쓸쓸',
  '찌질',
  '한심',
  '루저',
  '못생',
  '뚱뚱',
  '바보',
  '모태솔로',
];

/** 연락처·개인정보 패턴 */
const PERSONAL = [
  /\d{2,3}[-.\s]?\d{3,4}[-.\s]?\d{4}/,
  /[\w.+-]+@[\w-]+\.[\w.-]+/,
  /https?:\/\/|www\./i,
  /카톡|카카오톡|오픈채팅|인스타|instagram|kakao|텔레그램/i,
];

export const MAX_LINE_LENGTH = 80;

export interface ValidateOptions {
  /** 요청한 intent */
  intent: SantaIntent;
  /** 지금 상태에서 허용된 intent */
  allowed: readonly SantaIntent[];
  /** 최근 산타 멘트 3개. 같은 문장 반복을 막는다 */
  recentLines: readonly string[];
}

export type ValidateResult = { ok: true; line: string } | { ok: false; reason: string };

/**
 * LLM 출력 검증 (5-4). JSON 형식, 허용된 intent, 길이(1~3문장, 80자 이내), 금지 표현, 반복을 본다.
 * 순번 일치는 호출하는 쪽(generateLine)이 응답 도착 시점에 확인한다.
 */
export function validateLlmOutput(raw: string, opts: ValidateOptions): ValidateResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'json' };
  }
  if (typeof parsed !== 'object' || parsed === null) return { ok: false, reason: 'json' };
  const { intent, line } = parsed as Record<string, unknown>;
  if (typeof intent !== 'string' || typeof line !== 'string') return { ok: false, reason: 'shape' };
  if (!(SANTA_INTENTS as readonly string[]).includes(intent)) return { ok: false, reason: 'intent' };
  if (intent !== opts.intent || !opts.allowed.includes(intent as SantaIntent)) return { ok: false, reason: 'intent' };

  const text = line.trim();
  if (text.length === 0 || text.length > MAX_LINE_LENGTH) return { ok: false, reason: 'length' };
  const sentences = text.split(/(?<=[.!?~])\s+/).filter((s) => s.trim().length > 0);
  if (sentences.length > 3) return { ok: false, reason: 'length' };
  if (BANNED.some((w) => text.includes(w))) return { ok: false, reason: 'banned' };
  if (PERSONAL.some((re) => re.test(text))) return { ok: false, reason: 'personal' };
  if (opts.recentLines.includes(text)) return { ok: false, reason: 'repeat' };
  return { ok: true, line: text };
}
