import type { Character, NicknamePool } from '../content/index.js';

export type Random = () => number;

export function pick<T>(items: readonly T[], random: Random): T {
  if (items.length === 0) throw new Error('빈 목록에서 고를 수 없습니다');
  return items[Math.floor(random() * items.length) % items.length]!;
}

/** "{word} {n}호" 형식의 랜덤 별명. 방 안에서 겹치지 않게 고른다 (4-1) */
export function pickNickname(pool: NicknamePool, taken: ReadonlySet<string>, random: Random): string {
  const [min, max] = pool.number_range;
  const make = (word: string, n: number) => pool.format.replace('{word}', word).replace('{n}', String(n));
  for (let i = 0; i < 50; i++) {
    const n = min + Math.floor(random() * (max - min + 1));
    const name = make(pick(pool.words, random), Math.min(n, max));
    if (!taken.has(name)) return name;
  }
  for (const word of pool.words) {
    for (let n = min; n <= max; n++) {
      const name = make(word, n);
      if (!taken.has(name)) return name;
    }
  }
  throw new Error('남은 별명이 없습니다');
}

/** 캐릭터 id. 안 쓴 캐릭터를 먼저 고르고, 다 쓰였으면 겹쳐도 된다 */
export function pickCharacter(characters: readonly Character[], taken: ReadonlySet<string>, random: Random): string {
  const free = characters.filter((c) => !taken.has(c.id));
  return pick(free.length > 0 ? free : characters, random).id;
}
