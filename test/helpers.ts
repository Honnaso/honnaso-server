import { buildApp, type App } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';

export function testConfig(overrides: Partial<Config> = {}): Config {
  return { ...loadConfig({}), logLevel: 'silent', port: 0, host: '127.0.0.1', ...overrides };
}

export async function startApp(overrides: Partial<Config> = {}): Promise<App & { url: string }> {
  const app = await buildApp(testConfig(overrides));
  const url = await app.http.listen({ port: 0, host: '127.0.0.1' });
  return { ...app, url };
}
