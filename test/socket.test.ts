import { io as connect, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import { startApp } from './helpers.js';

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

function waitFor(socket: Socket, event: string): Promise<void> {
  return new Promise((resolve) => socket.once(event, () => resolve()));
}

describe('Socket.IO', () => {
  it('접속이 끊기면 그 접속자의 체험 방을 정리한다', async () => {
    const app = await startApp();
    const client = connect(app.url, { transports: ['websocket'] });
    cleanup = async () => {
      client.close();
      await app.http.close();
    };

    await waitFor(client, 'connect');
    const room = app.rooms.openSolo(client.id!);
    expect(app.rooms.soloCount).toBe(1);

    client.disconnect();
    await expect.poll(() => app.rooms.soloCount).toBe(0);
    expect(room.disposed).toBe(true);
  });

  it('서버를 닫으면 연결된 소켓도 끊는다', async () => {
    const app = await startApp();
    const client = connect(app.url, { transports: ['websocket'], reconnection: false });
    cleanup = async () => {
      client.close();
    };

    await waitFor(client, 'connect');
    const disconnected = waitFor(client, 'disconnect');
    await app.http.close();
    await disconnected;
    expect(client.connected).toBe(false);
  });
});
