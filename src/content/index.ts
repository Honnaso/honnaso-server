/**
 * 콘텐츠 데이터. 원본은 Honnaso/honnaso-spec의 content/ 폴더이고 여기에 그대로 복사한다.
 * 문구를 바꿀 때는 JSON만 고친다. 서버 시작 때 형식을 검사해 잘못된 데이터로 뜨지 않게 한다.
 */
import { SANTA_INTENTS, type SantaDelivery, type SantaIntent, type TopicCard } from '../contract.js';
import cardStarters from './card_starters.json' with { type: 'json' };
import characters from './characters.json' with { type: 'json' };
import emojis from './emojis.json' with { type: 'json' };
import fallbackLines from './fallback_lines.json' with { type: 'json' };
import nicknames from './nicknames.json' with { type: 'json' };
import santaCard from './santa_card.json' with { type: 'json' };
import topics from './topics.json' with { type: 'json' };

export interface Character {
  id: string;
  name: string;
  emoji: string;
}

export interface ReactionEmoji {
  id: string;
  emoji: string;
}

export interface FallbackLine {
  intent: SantaIntent;
  when: string;
  delivery: SantaDelivery;
  /** {nickname}, {topic}, {nicknames} 자리표시자를 쓴다 */
  line: string;
}

export interface NicknamePool {
  /** 예: "{word} {n}호" */
  format: string;
  number_range: [number, number];
  words: string[];
}

export interface Content {
  topics: TopicCard[];
  fallbackLines: FallbackLine[];
  nicknames: NicknamePool;
  characters: Character[];
  emojis: ReactionEmoji[];
  cardStarters: string[];
  santaCard: { text: string };
}

export function validateContent(raw: unknown): Content {
  const c = raw as Content;
  const fail = (msg: string): never => {
    throw new Error(`콘텐츠 형식 오류: ${msg}`);
  };

  if (!Array.isArray(c.topics) || c.topics.length === 0) fail('topics가 비어 있음');
  for (const t of c.topics) {
    if (!t.id || !t.text || !t.category) fail(`topic 필드 누락: ${JSON.stringify(t)}`);
  }
  if (new Set(c.topics.map((t) => t.id)).size !== c.topics.length) fail('topic id 중복');

  const intents = new Set(c.fallbackLines.map((l) => l.intent));
  for (const intent of SANTA_INTENTS) {
    if (!intents.has(intent)) fail(`fallback_lines에 ${intent} 없음`);
  }
  for (const l of c.fallbackLines) {
    if (!(SANTA_INTENTS as readonly string[]).includes(l.intent)) fail(`알 수 없는 intent: ${l.intent}`);
    if (l.delivery !== 'voice' && l.delivery !== 'caption') fail(`delivery 오류: ${l.intent}`);
    if (!l.line) fail(`line 비어 있음: ${l.intent}`);
  }

  const [min, max] = c.nicknames.number_range;
  if (!c.nicknames.format.includes('{word}') || !c.nicknames.format.includes('{n}')) fail('nicknames.format');
  if (!(min >= 0 && max >= min) || c.nicknames.words.length === 0) fail('nicknames 범위나 단어');

  if (c.characters.length === 0) fail('characters가 비어 있음');
  if (new Set(c.characters.map((x) => x.id)).size !== c.characters.length) fail('character id 중복');
  if (c.emojis.length === 0) fail('emojis가 비어 있음');
  if (new Set(c.emojis.map((x) => x.id)).size !== c.emojis.length) fail('emoji id 중복');
  if (!c.santaCard.text) fail('santa_card.text');
  return c;
}

export const content: Content = validateContent({
  topics,
  fallbackLines,
  nicknames,
  characters,
  emojis,
  cardStarters,
  santaCard,
});
