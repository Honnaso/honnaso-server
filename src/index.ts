import { buildApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const { http } = await buildApp(config);

if (config.clientOrigins.length === 0) {
  http.log.warn('CLIENT_ORIGIN이 비어 있어 브라우저의 교차 출처 요청이 모두 거부됩니다.');
}
if (!config.roomCode) http.log.warn('ROOM_CODE가 비어 있어 라이브 방에 입장할 수 없습니다. 혼자 체험만 동작합니다.');
if (!config.operatorKey) http.log.warn('OPERATOR_KEY가 비어 있어 운영자로 입장할 수 없습니다.');

try {
  await http.listen({ port: config.port, host: config.host });
} catch (err) {
  http.log.error(err);
  process.exit(1);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void http.close().then(() => process.exit(0));
  });
}
