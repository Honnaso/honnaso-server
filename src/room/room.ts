/**
 * 방 하나 = 회차 상태 머신 하나.
 *
 * 라이브 방과 혼자 체험 방은 같은 클래스를 쓴다. 혼자 체험의 봇과 예시는
 * 상태 머신 안에 특별한 분기를 두지 않고, 사람 참가자와 같은 공개 메서드를 호출해
 * 같은 검증을 거치도록 바깥(src/solo)에서 주입한다.
 *
 * 공개 메서드는 Ack를 돌려주고, 상태가 바뀌면 output.changed()로 알린다.
 * 원음, 변조음, 사연, 채팅, 카드 본문은 이 객체의 메모리에만 두고 로그로 남기지 않는다.
 */
import { randomUUID } from 'node:crypto';
import type { Content } from '../content/index.js';
import {
  LIMITS,
  type Ack,
  type ErrorCode,
  type ParticipantId,
  type Phase,
  type PublicParticipant,
  type PublicState,
  type RoomMode,
  type RoundResult,
  type SantaLine,
  type SelfState,
  type ServerToClientEvents,
  type Stage,
  type VoiceFloor,
} from '../contract.js';
import { pickCharacter, pickNickname, type Random } from './identity.js';

export interface RoomSettings {
  /** 4-1 최대 접속 인원 */
  maxParticipants: number;
  /** 4-1 대기열 최대 인원 */
  maxQueue: number;
  /** 호명 무응답 대기 (D-09) */
  callTimeoutMs: number;
  /** 발표 종료 후 공감 구간 (4-3, D-12) */
  empathyWindowMs: number;
}

export const DEFAULT_ROOM_SETTINGS: RoomSettings = {
  maxParticipants: LIMITS.maxParticipants,
  maxQueue: LIMITS.maxQueue,
  callTimeoutMs: 15_000,
  empathyWindowMs: 10_000,
};

type EventArgs<E extends keyof ServerToClientEvents> = Parameters<ServerToClientEvents[E]>;

/** 방이 바깥(Socket.IO)으로 내보내는 출구. 테스트에서는 기록용 구현을 넣는다. */
export interface RoomOutput {
  /** 상태가 바뀜. 방 전체에 스냅샷, 각 참가자에게 self 상태를 보낸다 */
  changed(room: Room): void;
  /** 한 참가자에게만 */
  send<E extends keyof ServerToClientEvents>(room: Room, to: ParticipantId, event: E, ...args: EventArgs<E>): void;
  /** 방 전체에 일회성 이벤트 */
  broadcast<E extends keyof ServerToClientEvents>(room: Room, event: E, ...args: EventArgs<E>): void;
}

export const silentOutput: RoomOutput = {
  changed() {},
  send() {},
  broadcast() {},
};

export interface RoomInit {
  id: string;
  mode: RoomMode;
  /** 라이브 방 코드 (ROOM_CODE). 체험 방은 null */
  roomCode: string | null;
  content: Content;
  settings?: Partial<RoomSettings>;
  output?: RoomOutput;
  random?: Random;
}

export interface Member {
  id: ParticipantId;
  nickname: string;
  character: string;
  isHost: boolean;
  isExample: boolean;
  sessionToken: string;
  /** 연결 식별자(socket id). 끊겼으면 null */
  connectionId: string | null;
}

export interface JoinOptions {
  connectionId: string;
  sessionToken?: string;
  isHost?: boolean;
  isExample?: boolean;
}

/** 회차 하나의 데이터. 새 회차에는 넘기지 않는다 (3절) */
interface Round {
  phase: Phase;
  queue: ParticipantId[];
  stage: Stage | null;
  result: RoundResult | null;
}

const ok = <T>(data: T): Ack<T> => ({ ok: true, data });
const okNull: Ack = { ok: true, data: null };
export const fail = (error: ErrorCode): { ok: false; error: ErrorCode } => ({ ok: false, error });

function newRound(): Round {
  return { phase: 'lobby', queue: [], stage: null, result: null };
}

export class Room {
  readonly id: string;
  readonly mode: RoomMode;
  readonly roomCode: string | null;
  /** Socket.IO 방 이름. 이 방의 스냅샷은 이 채널로만 보낸다. */
  readonly channel: string;
  readonly settings: RoomSettings;
  readonly content: Content;
  protected readonly random: Random;
  #output: RoomOutput;
  #members = new Map<ParticipantId, Member>();
  #round: Round = newRound();
  #turn = 0;
  #rev = 0;
  #voiceFloor: VoiceFloor = null;
  #santa: SantaLine | null = null;
  #disposed = false;

  constructor(init: RoomInit) {
    this.id = init.id;
    this.mode = init.mode;
    this.roomCode = init.roomCode;
    this.channel = init.mode === 'live' ? 'live' : `solo:${init.id}`;
    this.content = init.content;
    this.settings = { ...DEFAULT_ROOM_SETTINGS, ...init.settings };
    this.#output = init.output ?? silentOutput;
    this.random = init.random ?? Math.random;
  }

  // ─── 조회 ───────────────────────────────────────────────────────────

  get disposed(): boolean {
    return this.#disposed;
  }

  get phase(): Phase {
    return this.#round.phase;
  }

  get turn(): number {
    return this.#turn;
  }

  member(id: ParticipantId): Member | undefined {
    return this.#members.get(id);
  }

  members(): Member[] {
    return [...this.#members.values()];
  }

  connectedCount(): number {
    return this.members().filter((m) => m.connectionId !== null).length;
  }

  snapshot(): PublicState {
    const r = this.#round;
    return {
      rev: this.#rev,
      serverTime: Date.now(),
      mode: this.mode,
      roomCode: this.roomCode,
      phase: r.phase,
      turn: this.#turn,
      voiceFloor: this.#voiceFloor,
      participants: this.members().map(toPublic),
      queue: [...r.queue],
      stage: r.stage ? { ...r.stage } : null,
      santa: this.#santa ? { ...this.#santa } : null,
      result: r.result ? { winners: r.result.winners.map((w) => ({ ...w })), cardCount: r.result.cardCount } : null,
    };
  }

  selfState(id: ParticipantId): SelfState | undefined {
    const m = this.#members.get(id);
    if (!m) return undefined;
    return {
      participantId: m.id,
      sessionToken: m.sessionToken,
      cardSubmitted: false,
      empathyGivenTo: [],
      encoreRequested: false,
      stopRequested: false,
    };
  }

  // ─── 입장 (#1) ──────────────────────────────────────────────────────

  /**
   * 입장 또는 재접속. 접속 중인 사람이 최대 인원이면 거부한다 (4-1).
   * 새 참가자는 랜덤 별명과 캐릭터를 받고 관객으로 시작한다. 마이크 권한은 없다.
   */
  join(opts: JoinOptions): Ack<SelfState> {
    if (this.#disposed) return fail('wrong_phase');
    const existing = opts.sessionToken ? this.#findBySession(opts.sessionToken) : undefined;

    if (existing) {
      if (existing.connectionId === null && this.connectedCount() >= this.settings.maxParticipants) {
        return fail('room_full');
      }
      existing.connectionId = opts.connectionId;
      if (opts.isHost) existing.isHost = true;
      this.changed();
      return ok(this.selfState(existing.id)!);
    }

    if (this.connectedCount() >= this.settings.maxParticipants) return fail('room_full');

    const members = this.members();
    const member: Member = {
      id: randomUUID(),
      nickname: pickNickname(this.content.nicknames, new Set(members.map((m) => m.nickname)), this.random),
      character: pickCharacter(this.content.characters, new Set(members.map((m) => m.character)), this.random),
      isHost: opts.isHost ?? false,
      isExample: opts.isExample ?? false,
      sessionToken: randomUUID(),
      connectionId: opts.connectionId,
    };
    this.#members.set(member.id, member);
    this.changed();
    return ok(this.selfState(member.id)!);
  }

  /** 연결 끊김. 같은 참가자가 다른 연결로 이미 재접속했으면 무시한다 */
  disconnect(id: ParticipantId, connectionId: string): void {
    const m = this.#members.get(id);
    if (!m || m.connectionId !== connectionId) return;
    m.connectionId = null;
    this.changed();
  }

  /** 요청을 보낸 연결이 그 참가자의 현재 연결인지 */
  isCurrentConnection(id: ParticipantId, connectionId: string): boolean {
    return this.#members.get(id)?.connectionId === connectionId;
  }

  // ─── 내부 ───────────────────────────────────────────────────────────

  protected changed(): void {
    if (this.#disposed) return;
    this.#rev += 1;
    this.#output.changed(this);
  }

  #findBySession(token: string): Member | undefined {
    return this.members().find((m) => m.sessionToken === token);
  }

  /** 방을 버릴 때 호출한다. 타이머와 진행 중인 요청을 정리한다. */
  dispose(): void {
    this.#disposed = true;
  }
}

function toPublic(m: Member): PublicParticipant {
  return {
    id: m.id,
    nickname: m.nickname,
    character: m.character,
    isHost: m.isHost,
    isExample: m.isExample,
    connected: m.connectionId !== null,
  };
}

export { okNull };
