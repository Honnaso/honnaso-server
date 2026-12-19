import { randomUUID } from 'node:crypto';
import { Room } from './room.js';

/**
 * 메모리 방 목록. 라이브 방은 하나뿐이고, 혼자 체험은 접속자마다 비공개 방을 하나씩 만든다.
 * 체험 방은 라이브 방과 대기열·채팅·공감·카드를 공유하지 않는다.
 */
export class RoomRegistry {
  readonly live: Room;
  readonly #solo = new Map<string, Room>();

  constructor() {
    this.live = new Room({ id: 'live', kind: 'live' });
  }

  /** ownerKey(현재는 socket id)마다 체험 방 하나. 이미 있으면 버리고 새로 만든다. */
  openSolo(ownerKey: string): Room {
    this.closeSolo(ownerKey);
    const room = new Room({ id: randomUUID(), kind: 'solo' });
    this.#solo.set(ownerKey, room);
    return room;
  }

  getSolo(ownerKey: string): Room | undefined {
    return this.#solo.get(ownerKey);
  }

  closeSolo(ownerKey: string): void {
    const room = this.#solo.get(ownerKey);
    if (!room) return;
    room.dispose();
    this.#solo.delete(ownerKey);
  }

  get soloCount(): number {
    return this.#solo.size;
  }

  dispose(): void {
    for (const key of [...this.#solo.keys()]) this.closeSolo(key);
    this.live.dispose();
  }
}
