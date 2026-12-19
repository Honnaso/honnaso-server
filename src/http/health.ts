import type { FastifyInstance } from 'fastify';

/** 배포 헬스체크용. 방 상태나 사용자 데이터는 내보내지 않는다. */
export function registerHealth(http: FastifyInstance): void {
  http.get('/health', async () => ({ status: 'ok' }));
}
