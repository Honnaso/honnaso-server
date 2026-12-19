import type { SantaIntent } from '../contract.js';
import { validateLlmOutput } from './validate.js';

/** LLM 입력 (5-4). 사연·채팅·카드 본문은 넣지 않는다 */
export interface SantaInput {
  intent: SantaIntent;
  nickname?: string;
  topic?: string;
  winners?: string[];
  card_count?: number;
  extend_count?: number;
  speaker_index?: number;
  speaker_total?: number;
  recent_lines: string[];
}

/**
 * LLM 호출. 서비스는 D-04로 미정이라 구현이 없고, 정해지면 이 형태로 붙인다.
 * LLM에는 마이크·퇴장·관리 권한이 없다. 돌려받는 것은 {intent, line} JSON 문자열뿐이다.
 */
export type LineGenerator = (input: SantaInput, signal: AbortSignal) => Promise<string>;

export interface GenerateOptions {
  input: SantaInput;
  generator?: LineGenerator;
  /** 대체 멘트 (5-5) */
  fallback: string;
  allowed: readonly SantaIntent[];
  /** 3초 (D-12) */
  timeoutMs: number;
  /** 응답이 왔을 때 아직 같은 순번인지. 아니면 버린다 (5-4) */
  isCurrent: () => boolean;
}

/** 실패·지연(3초)·검증 실패면 대체 멘트, 순번이 바뀌었으면 null(폐기) */
export async function generateLine(opts: GenerateOptions): Promise<string | null> {
  const { input, generator, fallback } = opts;
  if (!generator || input.intent === 'call_speaker') return opts.isCurrent() ? fallback : null;

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, opts.timeoutMs);
  });

  let raw: string | null = null;
  try {
    raw = await Promise.race([generator(input, controller.signal), timeout]);
  } catch {
    raw = null;
  } finally {
    clearTimeout(timer);
  }
  if (!opts.isCurrent()) return null;
  if (raw === null) return fallback;
  const checked = validateLlmOutput(raw, { intent: input.intent, allowed: opts.allowed, recentLines: input.recent_lines });
  return checked.ok ? checked.line : fallback;
}
