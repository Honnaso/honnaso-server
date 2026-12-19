import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { ConnectionCounter, RateLimiter, clientIp } from '../src/safety/rate-limit.js';
import { connectClient, startApp, testConfig } from './helpers.js';
import { io as connect } from 'socket.io-client';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe('#13 호출 제한', () => {
  it('토큰 버킷: 순간 최대치를 넘으면 막고 시간이 지나면 다시 허용한다', () => {
    const limiter = new RateLimiter(2, 3);
    expect([0, 0, 0, 0].map(() => limiter.take('ip', 1000))).toEqual([true, true, true, false]);
    expect(limiter.take('ip', 1500)).toBe(true);
    expect(limiter.take('other', 1000)).toBe(true);
  });

  it('IP당 동시 연결 수를 센다', () => {
    const c = new ConnectionCounter(2);
    expect([c.acquire('a'), c.acquire('a'), c.acquire('a')]).toEqual([true, true, false]);
    c.release('a');
    expect(c.acquire('a')).toBe(true);
  });

  it('프록시 뒤에서는 X-Forwarded-For의 첫 주소를 쓴다', () => {
    expect(clientIp({ 'x-forwarded-for': '1.2.3.4, 10.0.0.1' }, '10.0.0.1')).toBe('1.2.3.4');
    expect(clientIp({}, '::1')).toBe('::1');
  });

  it('IP별 이벤트가 넘치면 rate_limited로 답한다', async () => {
    const config = testConfig();
    const app = await startApp({ limits: { ...config.limits, eventsPerSecond: 1, eventBurst: 3 } });
    cleanups.push(() => app.http.close());
    const c = await connectClient(app.url);
    cleanups.push(() => void c.close());
    await c.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS' });
    const results = await Promise.all([1, 2, 3].map(() => c.emitWithAck('chat:send', { text: 'hi' })));
    expect(results.map((r) => (r.ok ? 'ok' : r.error))).toContain('rate_limited');
  });

  it('IP당 동시 연결 수를 넘으면 연결을 거부한다', async () => {
    const config = testConfig();
    const app = await startApp({ limits: { ...config.limits, connectionsPerIp: 1 } });
    cleanups.push(() => app.http.close());
    const first = await connectClient(app.url);
    cleanups.push(() => void first.close());
    const second = connect(app.url, { transports: ['websocket'], reconnection: false, forceNew: true });
    cleanups.push(() => void second.close());
    const err = await new Promise<Error>((r) => second.once('connect_error', r));
    expect(err.message).toBe('rate_limited');
  });
});

describe('#13 입력 길이 제한과 비저장', () => {
  it('소켓 메시지 크기에 상한이 있다', () => {
    expect(loadConfig({}).limits.maxMessageBytes).toBeLessThanOrEqual(64 * 1024);
  });

  it('채팅 본문과 운영자 키는 로그에 남지 않는다', async () => {
    const lines: string[] = [];
    const app = await startApp({ logLevel: 'trace' }, { logStream: { write: (l) => void lines.push(l) } });
    cleanups.push(() => app.http.close());
    const c = await connectClient(app.url);
    cleanups.push(() => void c.close());
    await c.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS', operatorKey: 'santa-key' });
    await c.emitWithAck('chat:send', { text: '비밀스러운 사연 한 줄' });
    await fetch(`${app.url}/health`);

    const log = lines.join('\n');
    expect(log).toContain('/health');
    expect(log).not.toContain('비밀스러운 사연');
    expect(log).not.toContain('santa-key');
  });
});
