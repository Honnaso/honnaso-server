import type { TopicCard } from '../contract.js';
import { pick, type Random } from '../room/identity.js';

/**
 * 주제 랜덤 뽑기 (4-8). 같은 회차에 이미 나온 주제는 피하고, 다 쓰였으면 풀 전체에서 다시 뽑는다.
 * 주제는 content/topics.json 고정 데이터에서만 나오고 LLM이 만들거나 바꾸지 않는다.
 */
export function drawTopic(pool: readonly TopicCard[], usedIds: ReadonlySet<string>, random: Random): TopicCard | null {
  if (pool.length === 0) return null;
  const fresh = pool.filter((t) => !usedIds.has(t.id));
  return { ...pick(fresh.length > 0 ? fresh : pool, random) };
}
