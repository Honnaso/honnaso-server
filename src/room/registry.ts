import { randomUUID } from 'node:crypto';
import type { Content } from '../content/index.js';
import { drawTopic } from '../topics/draw.js';
import type { VoiceGate } from '../voice/gate.js';
import type { Random } from './identity.js';
import { Room, type RoomOutput, type RoomSettings } from './room.js';

export interface RegistryInit {
  content: Content;
  /** 라이브 방 코드 (ROOM_CODE) */
  roomCode: string | null;
  output?: RoomOutput;
  liveSettings?: Partial<RoomSettings>;
  soloSettings?: Partial<RoomSettings>;
  random?: Random;
  /** 음성 송출 권한 (#3) */
  voice?: VoiceGate;
  /** 체험 방을 만든 직후 호출한다. 봇·예시 주입(src/solo)이 여기에 붙는다 */
  onSoloCreated?: (room: Room) => void;
}

/**
 * 메모리 방 목록. 라이브 방은 하나뿐이고, 혼자 체험은 접속자마다 비공개 방을 하나씩 만든다.
 * 체험 방은 라이브 방과 대기열·채팅·공감·카드를 공유하지 않는다.
 */
export class RoomRegistry {
  readonly live: Room;
  readonly #solo = new Map<string, Room>();
  readonly #init: RegistryInit;

  constructor(init: RegistryInit) {
    this.#init = init;
    this.live = this.#create('live', 'live', init.roomCode, init.liveSettings);
  }

  /** ownerKey(socket id)마다 체험 방 하나. 이미 있으면 버리고 새로 만든다. */
  openSolo(ownerKey: string): Room {
    this.closeSolo(ownerKey);
    const room = this.#create(randomUUID(), 'solo', null, this.#init.soloSettings);
    this.#solo.set(ownerKey, room);
    this.#init.onSoloCreated?.(room);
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

  #create(id: string, mode: 'live' | 'solo', roomCode: string | null, settings?: Partial<RoomSettings>): Room {
    const random = this.#init.random ?? Math.random;
    const topics = this.#init.content.topics;
    return new Room({
      drawTopic: (usedIds) => drawTopic(topics, usedIds, random),
      id,
      mode,
      roomCode,
      content: this.#init.content,
      settings,
      output: this.#init.output,
      random: this.#init.random,
      voice: this.#init.voice,
    });
  }
}
