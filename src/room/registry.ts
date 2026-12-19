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
  /** 라이브 방의 음성 송출 권한 (#3). 체험 방에는 넘기지 않는다 */
  voice?: VoiceGate;
  /**
   * 체험 방을 만든 직후 호출한다. 봇·예시 주입(src/solo)이 여기에 붙는다.
   * 돌려준 driver는 방 상태가 바뀔 때마다 onChange를 받고, 방을 닫을 때 dispose된다.
   */
  soloDriver?: (room: Room) => SoloDriver;
}

/** 체험 방을 사람과 같은 메서드로 움직이는 쪽 (src/solo) */
export interface SoloDriver {
  onChange(): void;
  dispose(): void;
}

/**
 * 메모리 방 목록. 라이브 방은 하나뿐이고, 혼자 체험은 접속자마다 비공개 방을 하나씩 만든다.
 * 체험 방은 라이브 방과 대기열·채팅·공감·카드를 공유하지 않는다.
 */
export class RoomRegistry {
  readonly live: Room;
  readonly #solo = new Map<string, { room: Room; driver?: SoloDriver }>();
  readonly #init: RegistryInit;

  constructor(init: RegistryInit) {
    this.#init = init;
    this.live = this.#create('live', 'live', init.roomCode, init.liveSettings);
  }

  /** ownerKey(socket id)마다 체험 방 하나. 이미 있으면 버리고 새로 만든다. */
  openSolo(ownerKey: string): Room {
    this.closeSolo(ownerKey);
    const entry: { room?: Room; driver?: SoloDriver } = {};
    const base = this.#init.output;
    const output: RoomOutput | undefined =
      base && this.#init.soloDriver
        ? { ...base, changed: (r) => (base.changed(r), entry.driver?.onChange()) }
        : this.#init.soloDriver
          ? { changed: () => entry.driver?.onChange(), send: () => {}, broadcast: () => {} }
          : base;
    const room = this.#create(randomUUID(), 'solo', null, this.#init.soloSettings, output);
    entry.room = room;
    entry.driver = this.#init.soloDriver?.(room);
    this.#solo.set(ownerKey, { room, driver: entry.driver });
    return room;
  }

  getSolo(ownerKey: string): Room | undefined {
    return this.#solo.get(ownerKey)?.room;
  }

  closeSolo(ownerKey: string): void {
    const entry = this.#solo.get(ownerKey);
    if (!entry) return;
    entry.driver?.dispose();
    entry.room.dispose();
    this.#solo.delete(ownerKey);
  }

  get soloCount(): number {
    return this.#solo.size;
  }

  dispose(): void {
    for (const key of [...this.#solo.keys()]) this.closeSolo(key);
    this.live.dispose();
  }

  #create(
    id: string,
    mode: 'live' | 'solo',
    roomCode: string | null,
    settings?: Partial<RoomSettings>,
    output: RoomOutput | undefined = this.#init.output,
  ): Room {
    const random = this.#init.random ?? Math.random;
    const topics = this.#init.content.topics;
    return new Room({
      drawTopic: (usedIds) => drawTopic(topics, usedIds, random),
      id,
      mode,
      roomCode,
      content: this.#init.content,
      settings,
      output,
      random: this.#init.random,
      // 음성 송출(LiveKit)은 라이브 방만. 혼자 체험은 항상 송출 없음
      voice: mode === 'live' ? this.#init.voice : undefined,
    });
  }
}
