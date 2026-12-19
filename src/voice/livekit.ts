import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';
import type { ParticipantId, VoiceToken } from '../contract.js';
import type { LiveKitConfig } from '../config.js';
import type { VoiceGate } from './gate.js';

/** 라이브 방 하나에 고정된 LiveKit 방 이름 */
export const LIVEKIT_ROOM = 'honnaso-live';

/** 발행 토큰 유효 시간. 접속에만 쓰이고, 회수에 실패해도 오래 남지 않게 짧게 둔다 */
const PUBLISH_TOKEN_TTL = '10m';

/** LiveKit 서버 API 중 이 서버가 쓰는 것만. 테스트에서 가짜로 바꾼다 */
export interface LiveKitApi {
  updateParticipant(
    room: string,
    identity: string,
    options: { permission: { canSubscribe: boolean; canPublish: boolean; canPublishData: boolean } },
  ): Promise<unknown>;
  removeParticipant(room: string, identity: string, options?: { revokeTokenTs?: bigint }): Promise<void>;
}

export interface LiveKitVoiceInit {
  config: LiveKitConfig;
  /** 기본값은 실제 RoomServiceClient */
  api?: LiveKitApi;
  /** 참가자 본인에게만 voice:token을 보낸다 */
  send(participantId: ParticipantId, token: VoiceToken): void;
  /** 실패 한 줄. 토큰·시크릿·주소는 싣지 않는다 */
  log(message: string): void;
}

/**
 * LiveKit 송출 권한 (D-11, #3).
 * - 입장·재접속·호명: 현재 순번의 토큰. 듣기 전용(canPublish false, canPublishData false), 발표 중인 본인이면 발행용
 * - grant: 그 사람만 updateParticipant로 canPublish true, 발행 토큰을 본인에게
 * - revoke: canPublish false (LiveKit이 트랙을 내림). 실패하면 removeParticipant로 내보내고 이전 토큰을 무효화
 * 모든 LiveKit 호출은 한 줄로 세워 회수가 끝난 뒤에만 다음 grant가 나간다.
 * 실패는 로그 한 줄만 남기고 회차 진행은 막지 않는다 (Room은 결과를 기다리지 않는다).
 */
export class LiveKitVoice implements VoiceGate {
  readonly #config: LiveKitConfig;
  readonly #api: LiveKitApi;
  readonly #send: LiveKitVoiceInit['send'];
  readonly #log: LiveKitVoiceInit['log'];
  #chain: Promise<void> = Promise.resolve();
  /** 지금 발행 권한을 가진 사람 */
  #holder: { id: ParticipantId; turn: number } | null = null;
  /** 방의 현재 순번. 듣기 전용 토큰에는 늘 이 값을 찍는다 (#26) */
  #turn = 0;

  constructor(init: LiveKitVoiceInit) {
    this.#config = init.config;
    this.#api = init.api ?? new RoomServiceClient(init.config.url, init.config.apiKey, init.config.apiSecret);
    this.#send = init.send;
    this.#log = init.log;
  }

  refresh(_roomId: string, participantId: ParticipantId, turn: number): void {
    this.#see(turn);
    this.#enqueue(`토큰 (turn ${turn})`, async () => {
      // 발표 중인 사람이 다른 연결로 다시 들어오면 발행 토큰을 준다
      const holder = this.#holder;
      if (holder?.id === participantId) await this.#sendToken(participantId, holder.turn, true);
      else await this.#sendToken(participantId, this.#turn, false);
    });
  }

  grant(_roomId: string, participantId: ParticipantId, turn: number): void {
    this.#see(turn);
    this.#holder = { id: participantId, turn };
    this.#enqueue(`발행 권한 부여 (turn ${turn})`, async () => {
      try {
        await this.#setPublish(participantId, true);
      } catch {
        // 아직 LiveKit에 접속하지 않았으면 여기서 실패한다. 발행 토큰으로 접속하면 된다
        this.#log(`LiveKit 발행 권한 부여 실패 (turn ${turn})`);
      }
      await this.#sendToken(participantId, turn, true);
    });
  }

  revoke(_roomId: string, participantId: ParticipantId, turn: number): void {
    this.#see(turn);
    if (this.#holder?.id === participantId && this.#holder.turn === turn) this.#holder = null;
    this.#enqueue(`발행 권한 회수 (turn ${turn})`, async () => {
      try {
        await this.#setPublish(participantId, false);
      } catch {
        try {
          // 회수에 실패하면 내보내고 그 전에 받은 토큰을 무효화한다
          await this.#api.removeParticipant(LIVEKIT_ROOM, participantId, {
            revokeTokenTs: BigInt(Math.floor(Date.now() / 1000)),
          });
          this.#log(`LiveKit 발행 권한 회수 실패, 참가자를 내보냄 (turn ${turn})`);
        } catch {
          this.#log(`LiveKit 발행 권한 회수 실패 (turn ${turn})`);
        }
      }
      // 손에 남은 발행 토큰을 듣기 전용으로 바꾼다. 그사이 다음 호명이 있었으면 그 순번으로 찍힌다
      await this.#sendToken(participantId, this.#turn, false);
    });
  }

  /** 줄 선 LiveKit 호출이 모두 끝날 때 (테스트용) */
  settled(): Promise<void> {
    return this.#chain;
  }

  #see(turn: number): void {
    if (turn > this.#turn) this.#turn = turn;
  }

  #setPublish(identity: ParticipantId, canPublish: boolean): Promise<unknown> {
    // 권한은 통째로 바뀌므로 셋 다 적는다
    return this.#api.updateParticipant(LIVEKIT_ROOM, identity, {
      permission: { canSubscribe: true, canPublish, canPublishData: false },
    });
  }

  async #sendToken(participantId: ParticipantId, turn: number, canPublish: boolean): Promise<void> {
    const at = new AccessToken(this.#config.apiKey, this.#config.apiSecret, {
      identity: participantId,
      ...(canPublish ? { ttl: PUBLISH_TOKEN_TTL } : {}),
    });
    at.addGrant({ roomJoin: true, room: LIVEKIT_ROOM, canSubscribe: true, canPublish, canPublishData: false });
    const token = await at.toJwt();
    this.#send(participantId, { url: this.#config.url, token, canPublish, turn });
  }

  #enqueue(what: string, task: () => Promise<void>): void {
    this.#chain = this.#chain.then(task).catch(() => this.#log(`LiveKit ${what} 실패`));
  }
}
