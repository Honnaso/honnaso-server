import type { Content } from '../content/index.js';
import type { SantaDelivery, SantaIntent } from '../contract.js';

/** 멘트 자리표시자 값. 카드 내용·사연·채팅은 넣지 않는다 (5-2) */
export interface SantaVars {
  nickname?: string;
  topic?: string;
  /** 공감왕 별명들 */
  nicknames?: string;
}

export interface ComposedLine {
  intent: SantaIntent;
  text: string;
  delivery: SantaDelivery;
}

/**
 * 5-5 대체 멘트에 값을 채운다. 호명(call_speaker)은 LLM이 아니라 고정 템플릿이다 (5-3).
 * LLM은 D-04로 꺼져 있어 모든 intent가 이 경로를 쓴다.
 */
export function composeLine(content: Content, intent: SantaIntent, vars: SantaVars = {}): ComposedLine {
  const row = content.fallbackLines.find((l) => l.intent === intent);
  if (!row) throw new Error(`대체 멘트 없음: ${intent}`);
  const text = row.line.replace(/\{(\w+)\}/g, (_m, key: string) => vars[key as keyof SantaVars] ?? '');
  return { intent, text, delivery: row.delivery };
}

/** 공감왕이 여러 명이면 "A 씨, B 씨" */
export function joinNicknames(nicknames: string[]): string {
  return nicknames.map((n) => `${n} 씨`).join(', ');
}
