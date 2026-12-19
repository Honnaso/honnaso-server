import { describe, expect, it } from 'vitest';
import { content, validateContent } from '../src/content/index.js';
import { SANTA_INTENTS } from '../src/contract.js';

describe('content', () => {
  it('SPEC과 DECISIONS의 개수를 따른다', () => {
    expect(content.topics).toHaveLength(12);
    expect(content.fallbackLines.map((l) => l.intent).sort()).toEqual([...SANTA_INTENTS].sort());
    expect(content.emojis.map((e) => e.id)).toEqual(['clap', 'laugh', 'heart', 'tree', 'fire']);
    expect(content.characters.length).toBeGreaterThan(0);
    expect(content.santaCard.text).toContain('산타의 TMI');
  });

  it('발표 중 안내(time_warning, extend)만 자막 전용이다', () => {
    const captionOnly = content.fallbackLines.filter((l) => l.delivery === 'caption').map((l) => l.intent);
    expect(captionOnly.sort()).toEqual(['extend', 'time_warning']);
  });

  it('형식이 틀리면 시작하지 않는다', () => {
    expect(() => validateContent({ ...content, topics: [] })).toThrow('콘텐츠 형식 오류');
    expect(() => validateContent({ ...content, fallbackLines: content.fallbackLines.slice(1) })).toThrow(
      'welcome',
    );
  });
});

describe('D-26 캐릭터 5종', () => {
  it('참가자 캐릭터 풀은 5종이다', () => {
    expect(content.characters).toHaveLength(5);
  });
});
