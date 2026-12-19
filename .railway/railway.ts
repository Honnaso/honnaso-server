/**
 * Railway 인프라 설정 (Infrastructure as Code).
 * 새 서비스는 railway.json을 읽지 않으므로 이 파일을 쓴다. 적용: railway link → railway config plan → railway config apply
 *
 * 방 상태를 메모리에 두므로 인스턴스는 반드시 1개, 잠자기(Serverless)는 끈다.
 * 비밀 값(LLM·TTS·LiveKit 키)과 CLIENT_ORIGIN은 여기 쓰지 않고 대시보드 Variables에 넣는다.
 */
import { defineRailway, github, service } from 'railway/iac';

export default defineRailway((_ctx, project) => {
  const server = service('honnaso-server', {
    source: github('Honnaso/honnaso-server'),
    build: {
      builder: 'RAILPACK',
      buildCommand: 'pnpm build',
    },
    deploy: {
      startCommand: 'pnpm start',
      healthcheckPath: '/health',
      numReplicas: 1,
      sleepApplication: false,
      restartPolicyType: 'ON_FAILURE',
      restartPolicyMaxRetries: 10,
    },
  });

  return project('honnaso', { resources: [server] });
});
