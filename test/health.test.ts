import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type App } from '../src/app.js';
import { testConfig } from './helpers.js';

let app: App | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  await app?.http.close();
  app = undefined;
});

describe('GET /health', () => {
  it('200과 status ok를 돌려준다', async () => {
    app = await buildApp(testConfig());
    const res = await app.http.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });
});

describe('CORS', () => {
  it('CLIENT_ORIGIN에 있는 origin만 허용한다', async () => {
    app = await buildApp(testConfig({ clientOrigins: ['https://client.example'] }));

    const allowed = await app.http.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: 'https://client.example' },
    });
    expect(allowed.headers['access-control-allow-origin']).toBe('https://client.example');

    const denied = await app.http.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: 'https://evil.example' },
    });
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });
});

it('Railway 배포 커밋의 앞 12자만 헬스체크 헤더에 표시한다', async () => {
  vi.stubEnv('RAILWAY_GIT_COMMIT_SHA', '1234567890abcdef1234567890abcdef12345678');
  app = await buildApp(testConfig());
  const res = await app.http.inject({ method: 'GET', url: '/health' });
  expect(res.headers['x-release-commit']).toBe('1234567890ab');
});
