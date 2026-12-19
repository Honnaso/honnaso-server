/**
 * 환경 변수 읽기. 비밀 값은 process.env에서만 읽는다 (.env 파일을 직접 열지 않는다).
 */
export interface Config {
  port: number;
  host: string;
  /** CORS와 Socket.IO에서 허용할 클라이언트 origin 목록 */
  clientOrigins: string[];
  logLevel: string;
  /** 라이브 방 코드 (D-15). 없으면 라이브 입장은 모두 invalid_code */
  roomCode: string | null;
  /** 운영자 키 (D-14). 없으면 운영자 입장은 모두 not_allowed. 로그에 남기지 않는다 */
  operatorKey: string | null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: parsePort(env.PORT, 3000),
    host: env.HOST?.trim() || '0.0.0.0',
    clientOrigins: parseOrigins(env.CLIENT_ORIGIN),
    logLevel: env.LOG_LEVEL?.trim() || 'info',
    roomCode: env.ROOM_CODE?.trim() || null,
    operatorKey: env.OPERATOR_KEY?.trim() || null,
  };
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw?.trim()) return fallback;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`PORT가 올바르지 않습니다: ${raw}`);
  }
  return port;
}

/** "https://a.com, http://localhost:5173" → ["https://a.com", "http://localhost:5173"] */
export function parseOrigins(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter((origin) => origin.length > 0);
}
