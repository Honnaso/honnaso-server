import { describe, expect, it } from 'vitest';
import { content } from '../src/content/index.js';
import { RoomRegistry } from '../src/room/registry.js';

describe('RoomRegistry', () => {
  it('라이브 방은 하나다', () => {
    const rooms = new RoomRegistry({ content, roomCode: "XMAS" });
    expect(rooms.live.mode).toBe('live');
    expect(rooms.live.channel).toBe('live');
  });

  it('혼자 체험 방은 접속자마다 따로 만들고 라이브 방과 채널을 공유하지 않는다', () => {
    const rooms = new RoomRegistry({ content, roomCode: "XMAS" });
    const a = rooms.openSolo('socket-a');
    const b = rooms.openSolo('socket-b');

    expect(a.mode).toBe('solo');
    expect(a.channel).not.toBe(b.channel);
    expect(a.channel).not.toBe(rooms.live.channel);
    expect(rooms.getSolo('socket-a')).toBe(a);
    expect(rooms.soloCount).toBe(2);
  });

  it('같은 접속자가 다시 열면 이전 체험 방을 버린다', () => {
    const rooms = new RoomRegistry({ content, roomCode: "XMAS" });
    const first = rooms.openSolo('socket-a');
    const second = rooms.openSolo('socket-a');

    expect(first.disposed).toBe(true);
    expect(second).not.toBe(first);
    expect(rooms.soloCount).toBe(1);
  });

  it('닫으면 체험 방을 정리한다', () => {
    const rooms = new RoomRegistry({ content, roomCode: "XMAS" });
    const room = rooms.openSolo('socket-a');
    rooms.closeSolo('socket-a');

    expect(room.disposed).toBe(true);
    expect(rooms.getSolo('socket-a')).toBeUndefined();
    expect(rooms.soloCount).toBe(0);
  });
});
