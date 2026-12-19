import type { FastifyInstance } from 'fastify';

/** 배포 헬스체크용. 방 상태나 사용자 데이터는 내보내지 않는다. */
export function registerHealth(http: FastifyInstance): void {
  const sha = process.env.RAILWAY_GIT_COMMIT_SHA;
  http.get('/health', async (_request, reply) => {
    if (sha && /^[a-f0-9]{40}$/i.test(sha)) reply.header('X-Release-Commit', sha.slice(0, 12));
    return { status: 'ok' };
  });
}
