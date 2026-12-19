import { describe, expect, it } from 'vitest';
import { loadConfig, parseOrigins } from '../src/config.js';

describe('loadConfig', () => {
  it('값이 없으면 기본값을 쓴다', () => {
    expect(loadConfig({})).toEqual({
      port: 3000,
      host: '0.0.0.0',
      clientOrigins: [],
      logLevel: 'info',
      roomCode: null,
      operatorKey: null,
      speechSeconds: 300,
      livekit: null,
      demoBots: 0,
      limits: expect.any(Object),
    });
  });

  it('ROOM_CODE와 OPERATOR_KEY를 읽는다', () => {
    const config = loadConfig({ ROOM_CODE: ' XMAS ', OPERATOR_KEY: 'k' });
    expect(config.roomCode).toBe('XMAS');
    expect(config.operatorKey).toBe('k');
  });

  it('PORT를 숫자로 읽고 잘못된 값은 거부한다', () => {
    expect(loadConfig({ PORT: '8080' }).port).toBe(8080);
    expect(() => loadConfig({ PORT: 'abc' })).toThrow();
  });

  it('CLIENT_ORIGIN을 쉼표로 나누고 끝의 슬래시를 지운다', () => {
    expect(parseOrigins(' https://a.example/ , http://localhost:5173 ,')).toEqual([
      'https://a.example',
      'http://localhost:5173',
    ]);
  });
});

describe('LiveKit 설정 (#3)', () => {
  const all = { LIVEKIT_URL: 'wss://honnaso.livekit.cloud', LIVEKIT_API_KEY: 'key', LIVEKIT_API_SECRET: 'secret' };

  it('세 값이 모두 있으면 객체로 읽는다 (앞뒤 공백 제거)', () => {
    expect(loadConfig({ ...all, LIVEKIT_URL: ' wss://honnaso.livekit.cloud ' }).livekit).toEqual({
      url: 'wss://honnaso.livekit.cloud',
      apiKey: 'key',
      apiSecret: 'secret',
    });
  });

  it('https:// 주소도 받는다', () => {
    expect(loadConfig({ ...all, LIVEKIT_URL: 'https://honnaso.livekit.cloud' }).livekit?.url).toBe(
      'https://honnaso.livekit.cloud',
    );
  });

  it('하나라도 없거나 비어 있으면 null (꺼짐)', () => {
    expect(loadConfig({}).livekit).toBeNull();
    expect(loadConfig({ ...all, LIVEKIT_URL: undefined }).livekit).toBeNull();
    expect(loadConfig({ ...all, LIVEKIT_API_KEY: '' }).livekit).toBeNull();
    expect(loadConfig({ ...all, LIVEKIT_API_SECRET: '   ' }).livekit).toBeNull();
  });

  it('주소가 wss:// 또는 https://로 시작하지 않으면 시작 오류이고, 오류에 키·시크릿을 싣지 않는다', () => {
    for (const url of ['http://honnaso.livekit.cloud', 'ws://localhost:7880', 'honnaso.livekit.cloud']) {
      expect(() => loadConfig({ ...all, LIVEKIT_URL: url })).toThrow(/LIVEKIT_URL/);
    }
    try {
      loadConfig({ ...all, LIVEKIT_URL: 'http://x', LIVEKIT_API_SECRET: 'top-secret' });
    } catch (err) {
      expect(String(err)).not.toContain('top-secret');
      expect(String(err)).not.toContain('key');
    }
  });

  it('세 값이 모두 없으면 주소 형식은 검사하지 않는다', () => {
    expect(loadConfig({ LIVEKIT_URL: 'http://x' }).livekit).toBeNull();
  });
});
