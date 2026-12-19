/**
 * 방 하나 = 회차 상태 머신 하나.
 *
 * 라이브 방과 혼자 체험 방은 같은 클래스를 쓴다. 혼자 체험의 봇과 예시는
 * 상태 머신 안에 특별한 분기를 두지 않고, 사람 참가자와 같은 공개 메서드를 호출해
 * 같은 검증을 거치도록 바깥(src/solo)에서 주입한다.
 *
 * 상태 전이(#2), 발언권(#3), 타이머(#4), 주제(#5), 공감(#6), 카드(#7)는 각 이슈에서 채운다.
 * 원음, 변조음, 사연, 채팅, 카드 본문은 이 객체의 메모리에만 두고 로그로 남기지 않는다.
 */
export type RoomKind = 'live' | 'solo';

export interface RoomInit {
  id: string;
  kind: RoomKind;
}

export class Room {
  readonly id: string;
  readonly kind: RoomKind;
  /** Socket.IO 방 이름. 이 방의 스냅샷은 이 채널로만 보낸다. */
  readonly channel: string;
  readonly createdAt: number;
  #disposed = false;

  constructor(init: RoomInit) {
    this.id = init.id;
    this.kind = init.kind;
    this.channel = init.kind === 'live' ? 'live' : `solo:${init.id}`;
    this.createdAt = Date.now();
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  /** 방을 버릴 때 호출한다. 이후 이슈에서 타이머와 진행 중인 LLM/TTS 요청을 여기서 정리한다. */
  dispose(): void {
    this.#disposed = true;
  }
}
