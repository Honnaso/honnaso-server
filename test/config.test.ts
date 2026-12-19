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
