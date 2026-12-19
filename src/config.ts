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
  /** 라이브 발표 시간(초). 기본 300초, 시연에서 줄여 쓴다 (4-2) */
  speechSeconds: number;
  /**
   * LiveKit 음성 송출 (D-11, #3). LIVEKIT_URL·LIVEKIT_API_KEY·LIVEKIT_API_SECRET이 모두 있을 때만 켜진다.
   * 키와 시크릿은 로그·응답에 남기지 않는다.
   */
  livekit: LiveKitConfig | null;
  /**
   * 시연용: 라이브 방에 미리 앉혀 둘 예시(봇) 참가자 수 (0~4, 기본 0 = 끔).
   * 켜면 사람이 입장했을 때 혼자 체험과 같은 방식으로 카드 시간 뒤 회차를 자동 시작한다.
   */
  demoBots: number;
  /** IP별 호출 제한 (7, #13). 같은 와이파이에서 여러 명이 접속해도 막히지 않게 넉넉히 둔다 */
  limits: {
    /** 초당 소켓 이벤트 수와 순간 최대치 */
    eventsPerSecond: number;
    eventBurst: number;
    /** IP당 동시 연결 수 */
    connectionsPerIp: number;
    /** 소켓 메시지 최대 크기(바이트) */
    maxMessageBytes: number;
  };
}

export interface LiveKitConfig {
  /** wss:// 또는 https:// (LiveKit Cloud 프로젝트 주소). 클라이언트에도 그대로 보낸다 */
  url: string;
  apiKey: string;
  apiSecret: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: parsePort(env.PORT, 3000),
    host: env.HOST?.trim() || '0.0.0.0',
    clientOrigins: parseOrigins(env.CLIENT_ORIGIN),
    logLevel: env.LOG_LEVEL?.trim() || 'info',
    roomCode: env.ROOM_CODE?.trim() || null,
    operatorKey: env.OPERATOR_KEY?.trim() || null,
    speechSeconds: parsePositive(env.SPEECH_SECONDS, 300, 'SPEECH_SECONDS'),
    livekit: parseLiveKit(env),
    demoBots: parseDemoBots(env.DEMO_BOTS),
    limits: {
      eventsPerSecond: 20,
      eventBurst: 40,
      connectionsPerIp: 30,
      maxMessageBytes: 16 * 1024,
    },
  };
}

/** 세 값이 모두 있을 때만 객체. 주소 형식이 틀리면 시작하지 않는다 (값은 오류 메시지에 싣지 않는다) */
function parseLiveKit(env: NodeJS.ProcessEnv): LiveKitConfig | null {
  const url = env.LIVEKIT_URL?.trim();
  const apiKey = env.LIVEKIT_API_KEY?.trim();
  const apiSecret = env.LIVEKIT_API_SECRET?.trim();
  if (!url || !apiKey || !apiSecret) return null;
  if (!/^(wss|https):\/\//.test(url)) {
    throw new Error('LIVEKIT_URL은 wss:// 또는 https://로 시작해야 합니다.');
  }
  return { url, apiKey, apiSecret };
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw?.trim()) return fallback;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`PORT가 올바르지 않습니다: ${raw}`);
  }
  return port;
}

function parsePositive(raw: string | undefined, fallback: number, name: string): number {
  if (!raw?.trim()) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name}가 올바르지 않습니다: ${raw}`);
  return n;
}

function parseDemoBots(raw: string | undefined): number {
  if (!raw?.trim()) return 0;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 4) throw new Error(`DEMO_BOTS는 0~4 사이 정수여야 합니다: ${raw}`);
  return n;
}

/** "https://a.com, http://localhost:5173" → ["https://a.com", "http://localhost:5173"] */
export function parseOrigins(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter((origin) => origin.length > 0);
}
