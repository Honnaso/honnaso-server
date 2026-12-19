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
  type HostCommand,
  type ParticipantId,
  type Phase,
  type PublicParticipant,
  type PublicState,
  type RoomMode,
  type RoundResult,
  type SantaIntent,
  type SantaLine,
  type SelfState,
  type ServerToClientEvents,
  type Stage,
  type TmiCard,
  type TopicCard,
  type VoiceFloor,
} from '../contract.js';
import { composeLine, joinNicknames, type ComposedLine, type SantaVars } from '../santa/lines.js';
import { containsPersonalInfo } from '../safety/pii.js';
import { noVoice, type VoiceGate } from '../voice/gate.js';
import { pick, pickCharacter, pickNickname, type Random } from './identity.js';

export interface RoomSettings {
  /** 4-1 최대 접속 인원 */
  maxParticipants: number;
  /** 호명 후 발표 시작 기한. 지나면 다음 사람 (D-09, D-27) */
  startTimeoutMs: number;
  /** 발표 종료 후 공감 구간 (4-3, D-12) */
  empathyWindowMs: number;
  /** 발표 시간. 최대 5분, 체험·시연에서 줄여 쓴다 (4-2) */
  speechMs: number;
  /** 남은 시간 안내 시점 (5-5 time_warning) */
  warningBeforeEndMs: number;
  /**
   * 산타 음성 멘트가 발언권을 잡는 시간 = max(santaMinMs, 글자 수 × santaMsPerChar) (5-8, #10).
   * 서버는 TTS를 하지 않으므로(D-03) 클라이언트 읽기 시간을 글자 수로 어림한다. 0이면 기다리지 않는다.
   */
  santaMsPerChar: number;
  santaMinMs: number;
  /** 앵콜 한 번에 늘어나는 시간과 한 발표의 최대 횟수 (4-5, D-05) */
  encoreMs: number;
  maxEncores: number;
  /** 리액션 이모지 사용자당 간격 (4-4, D-13) */
  reactionIntervalMs: number;
  /** 시연용(DEMO_BOTS): 예시 참가자를 먼저 호명하고 사람은 마지막에 부른다. 일반 라이브 회차는 입장 순서 */
  examplesFirst: boolean;
}

export const DEFAULT_ROOM_SETTINGS: RoomSettings = {
  maxParticipants: LIMITS.maxParticipants,
  startTimeoutMs: 30_000,
  empathyWindowMs: 10_000,
  speechMs: 5 * 60_000,
  warningBeforeEndMs: 60_000,
  santaMsPerChar: 0,
  santaMinMs: 0,
  encoreMs: 60_000,
  maxEncores: 2,
  reactionIntervalMs: 1_000,
  examplesFirst: false,
};

/** 실제 서비스의 산타 읽기 시간 어림값 */
export const SANTA_TIMING: Pick<RoomSettings, 'santaMsPerChar' | 'santaMinMs'> = {
  santaMsPerChar: 150,
  santaMinMs: 1500,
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
  /** 호명 수락 직후 주제를 뽑는다. usedIds는 이번 회차에 이미 나온 주제 (4-8, #5) */
  drawTopic?: (usedIds: ReadonlySet<string>) => TopicCard | null;
  /** 음성 송출 권한 (#3). 기본은 송출 없음 */
  voice?: VoiceGate;
}

/** 발표가 끝나는 이유. 모두 같은 회수 절차를 쓴다 (4-2) */
export type SpeechEndReason = 'done' | 'time_up' | 'disconnected' | 'forced' | 'interrupted';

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
  /** 발표를 마친 사람 (중단 포함). 같은 회차에 다시 신청할 수 없다 */
  spoken: Set<ParticipantId>;
  /** 발표 시작까지 간 사람 중 잠깐만요로 중단된 사람 (4-6) */
  interrupted: Set<ParticipantId>;
  usedTopicIds: Set<string>;
  /** 이번 회차에 환영 안내를 했는지 */
  welcomed: boolean;
  /** 이번 회차에 호명한 적이 있는지 (next_call 여부) */
  called: boolean;
  /** 운영자가 발표를 마감했는지. 마감 후에는 남은 사람을 호명하지 않는다 */
  closed: boolean;
  /** 지금 발표에 대한 "잠깐만요"와 앵콜 요청. 누가 눌렀는지는 본인 self 상태에만 (4-5, 4-6) */
  stopRequests: Set<ParticipantId>;
  encoreRequests: Set<ParticipantId>;
  /** TMI 카드. 회차 동안만 메모리에 두고 작성자는 바깥에 내리지 않는다 (4-7) */
  cards: { card: TmiCard; authorId: ParticipantId }[];
  /** 선물 박스를 받은 사람. 회차가 끝나면 빈 reward:cards로 열린 카드를 지운다 (#26) */
  rewarded: Set<ParticipantId>;
  /** 발표자 → 공감을 보낸 사람. 수치는 마무리에서도 바깥에 내리지 않는다 (4-3, D-22) */
  empathy: Map<ParticipantId, Set<ParticipantId>>;
  stage: Stage | null;
  result: RoundResult | null;
}

const ok = <T>(data: T): Ack<T> => ({ ok: true, data });
const okNull: Ack = { ok: true, data: null };
export const fail = (error: ErrorCode): { ok: false; error: ErrorCode } => ({ ok: false, error });

function newRound(): Round {
  return {
    phase: 'lobby',
    queue: [],
    spoken: new Set(),
    interrupted: new Set(),
    usedTopicIds: new Set(),
    welcomed: false,
    called: false,
    closed: false,
    rewarded: new Set(),
    stopRequests: new Set(),
    encoreRequests: new Set(),
    cards: [],
    empathy: new Map(),
    stage: null,
    result: null,
  };
}

function newStage(speakerId: ParticipantId, topic: TopicCard | null, startBy: number): Stage {
  return {
    speakerId,
    topic,
    topicRedrawn: false,
    startBy,
    startedAt: null,
    endsAt: null,
    encoreCount: 0,
    encoreDeclined: false,
    empathyClosesAt: null,
    exampleScript: null,
  };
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
  #timer: ReturnType<typeof setTimeout> | null = null;
  #speechTimer: ReturnType<typeof setTimeout> | null = null;
  #warningTimer: ReturnType<typeof setTimeout> | null = null;
  #santaSeq = 0;
  /** 최근 산타 멘트 3개 (5-4 recent_lines) */
  #recentLines: string[] = [];
  /** 사용자별 마지막 리액션 시각 (D-13 연타 제한) */
  readonly #lastReaction = new Map<ParticipantId, number>();
  /** 차례를 기다리는 산타 멘트. 한 번에 하나씩, 발표자가 말하는 동안 음성 멘트는 기다린다 (5-8) */
  #santaQueue: (ComposedLine & { turn: number })[] = [];
  #santaTimer: ReturnType<typeof setTimeout> | null = null;
  /** 지금 산타 음성 멘트가 끝나는 시각 */
  #santaUntil: number | null = null;
  readonly #drawTopic: (usedIds: ReadonlySet<string>) => TopicCard | null;
  readonly #voice: VoiceGate;
  /** 지금 발언권을 가진 사람. 한 번에 한 명뿐이다 (4-2) */
  #floorHolder: { id: ParticipantId; turn: number } | null = null;

  constructor(init: RoomInit) {
    this.id = init.id;
    this.mode = init.mode;
    this.roomCode = init.roomCode;
    this.channel = init.mode === 'live' ? 'live' : `solo:${init.id}`;
    this.content = init.content;
    this.settings = { ...DEFAULT_ROOM_SETTINGS, ...init.settings };
    this.#output = init.output ?? silentOutput;
    this.random = init.random ?? Math.random;
    this.#drawTopic = init.drawTopic ?? (() => null);
    this.#voice = init.voice ?? noVoice;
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

  get stage(): Readonly<Stage> | null {
    return this.#round.stage;
  }

  get queue(): readonly ParticipantId[] {
    return this.#round.queue;
  }

  get voiceFloor(): VoiceFloor {
    return this.#voiceFloor;
  }

  /** 이번 회차에 발표를 마친 사람 (중단 포함) */
  hasSpoken(id: ParticipantId): boolean {
    return this.#round.spoken.has(id);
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

  /** 정원(4-1)에 드는 접속자: 운영자 제외 (#26) */
  #speakerSeats(): number {
    return this.members().filter((m) => m.connectionId !== null && !m.isHost).length;
  }

  /** 운영자는 발표 순서에서 빠진다 */
  #makeHost(m: Member): void {
    m.isHost = true;
    this.#round.queue = this.#round.queue.filter((id) => id !== m.id);
  }

  /**
   * 이미 입장한 참가자를 운영자로 올린다. 같은 탭(같은 연결)에서 유효한 운영자 키로 다시 입장할 때 (#26).
   * 키 확인은 소켓 계층이 한다.
   */
  promoteHost(id: ParticipantId): Ack<SelfState> {
    const m = this.#members.get(id);
    if (!m) return fail('not_joined');
    if (!m.isHost) {
      this.#makeHost(m);
      this.changed();
    }
    return ok(this.selfState(id)!);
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
      canStartRound: this.#round.phase === 'lobby' && this.#isReadyLeader(id),
      sessionToken: m.sessionToken,
      cardSubmitted: this.#round.cards.some((c) => c.authorId === id),
      empathyGivenTo: [...this.#round.empathy].filter(([, givers]) => givers.has(id)).map(([speaker]) => speaker),
      encoreRequested: this.#round.encoreRequests.has(id),
      stopRequested: this.#round.stopRequests.has(id),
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

    // 빈 방에 새 그룹이 입장할 때 이전 회차와 카드를 넘기지 않는다. 세션 복구는 유지한다.
    if (this.mode === 'live' && !existing && !opts.isExample && !opts.isHost
      && this.members().some((p) => !p.isHost && !p.isExample)
      && !this.members().some((p) => p.connectionId !== null && !p.isExample)) {
      this.openRound();
    }

    // 시연 봇이 정원을 채운 경우에도 두 번째 사람은 입장할 수 있어야 한다.
    if (this.mode === 'live' && this.#round.phase === 'lobby' && this.settings.examplesFirst
      && !opts.isHost && !opts.isExample && !existing?.isHost && !existing?.isExample
      && this.members().some((p) => p.id !== existing?.id && p.connectionId !== null && !p.isHost && !p.isExample)) {
      for (const p of this.members()) if (p.isExample) this.#members.delete(p.id);
      this.#round.cards = this.#round.cards.filter(({ authorId }) => this.#members.has(authorId));
    }

    if (existing) {
      const asHost = existing.isHost || opts.isHost === true;
      if (existing.connectionId === null && !asHost && this.#speakerSeats() >= this.settings.maxParticipants) {
        return fail('room_full');
      }
      existing.connectionId = opts.connectionId;
      if (opts.isHost) this.#makeHost(existing);
      this.changed();
      if (!existing.isExample) this.#voice.refresh(this.id, existing.id, this.#turn);
      if (this.#round.phase === 'finale' && this.#round.result?.winners.some((w) => w.id === existing.id)) {
        queueMicrotask(() => this.sendCards(existing.id));
      }
      return ok(this.selfState(existing.id)!);
    }

    // 운영자는 5명 정원에 들어가지 않는다 (#26)
    if (!opts.isHost && this.#speakerSeats() >= this.settings.maxParticipants) return fail('room_full');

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
    if (!member.isExample) this.#voice.refresh(this.id, member.id, this.#turn);
    if (!member.isExample && this.#round.phase === 'lobby' && !this.#round.welcomed) {
      this.#round.welcomed = true;
      this.say('welcome');
      this.say('rules');
      this.say('card_prompt');
    }
    this.changed();
    return ok(this.selfState(member.id)!);
  }

  /**
   * 연결 끊김. 같은 참가자가 다른 연결로 이미 재접속했으면 무시한다.
   * 호명된 사람이 끊기면 다음 사람으로, 발표자가 끊기면 즉시 발언권을 회수한다 (D-25).
   */
  disconnect(id: ParticipantId, connectionId: string): void {
    const m = this.#members.get(id);
    if (!m || m.connectionId !== connectionId) return;
    m.connectionId = null;
    const stage = this.#round.stage;
    if (stage?.speakerId === id) {
      // 호명된 사람이 끊기면 기다리지 않고 다음 사람으로 (D-25)
      if (this.#round.phase === 'calling') {
        this.say('speaker_pass');
        return this.#advance();
      }
      if (this.#round.phase === 'speaking') return this.finishSpeech('disconnected');
    }
    this.changed();
  }

  /** 요청을 보낸 연결이 그 참가자의 현재 연결인지 */
  isCurrentConnection(id: ParticipantId, connectionId: string): boolean {
    return this.#members.get(id)?.connectionId === connectionId;
  }

  // ─── 회차 흐름 (#2) ─────────────────────────────────────────────────
  // lobby → calling → speaking → empathy → (다음 calling | finale) → ended

  /**
   * 회차 시작 (D-01, D-27): 지금 접속한 참가자 전원(운영자 제외)을 대기열에 넣고 첫 호명으로.
   * 이후 입장한 사람은 이번 회차 관객이다. 권한 확인은 hostCommand가 한다.
   */
  startRound(): Ack {
    const r = this.#round;
    if (r.phase !== 'lobby') return fail('wrong_phase');
    const lineup = this.members()
      .filter((m) => !m.isHost && m.connectionId !== null)
      .map((m) => m.id);
    if (lineup.length === 0) return fail('wrong_phase');
    if (this.mode === 'live') this.#clearSanta();
    r.queue = lineup;
    this.#callNext();
    return okNull;
  }

  /** 방 열기: 새 회차를 lobby로 준비한다. 공감·카드·대기열은 넘기지 않고 끊긴 참가자는 정리한다 (3절, D-16) */
  openRound(): Ack {
    this.#clearRewards();
    this.revokeFloor();
    this.#clearSanta();
    this.#clearTimer();
    this.#clearSpeechTimers();
    this.#round = newRound();
    this.#voiceFloor = null;
    this.#santa = null;
    for (const m of this.members()) if (m.connectionId === null) this.#members.delete(m.id);
    this.onRoundReset();
    this.changed();
    return okNull;
  }

  /** 회차 종료 */
  endRound(): Ack {
    if (this.#round.phase === 'ended') return fail('wrong_phase');
    this.revokeFloor();
    this.#clearSanta();
    this.#clearTimer();
    this.#clearSpeechTimers();
    this.#round.stage = null;
    this.#round.phase = 'ended';
    // 카드는 회차 종료 후 삭제한다 (4-7)
    this.#round.cards = [];
    this.#clearRewards();
    this.changed();
    return okNull;
  }

  /** 주제 다시 뽑기. 호명 후 발표 시작 전에 한 번 (4-8, D-12) */
  redrawTopic(id: ParticipantId, turn: number): Ack {
    const check = this.#checkCalled(id, turn);
    if (check) return check;
    const stage = this.#round.stage!;
    if (stage.startBy !== null && Date.now() >= stage.startBy) return fail('stale_turn');
    if (stage.topicRedrawn) return fail('duplicate');
    // 발표자에게 남은 시간(산타 안내 시간 제외)은 다시 뽑기 안내 뒤에도 그대로 둔다 (#26)
    const speakerLeft = Math.min(
      this.settings.startTimeoutMs,
      Math.max(0, (stage.startBy ?? Date.now()) - Date.now() - this.#santaBusyMs()),
    );
    const next = this.#drawTopic(this.#round.usedTopicIds);
    if (next) {
      stage.topic = next;
      this.#round.usedTopicIds.add(next.id);
    }
    stage.topicRedrawn = true;
    this.#sayTopic();
    this.#armStartDeadline(speakerLeft);
    this.changed();
    return okNull;
  }

  #isReadyLeader(id: ParticipantId): boolean {
    if (this.mode !== 'live') return false;
    const players = this.members().filter((p) => p.connectionId !== null && !p.isHost && !p.isExample);
    return players.length >= 2 && players[0]?.id === id;
  }

  /** 전용 운영자 외에는 라이브 방장에게 시작 권한만 부여한다. 방장도 발표 순서에 포함된다. */
  hostCommand(id: ParticipantId, cmd: HostCommand): Ack {
    const m = this.#members.get(id);
    if (!m) return fail('not_joined');
    if (!m.isHost && (cmd.type !== 'start_round' || !this.#isReadyLeader(id))) return fail('not_allowed');
    switch (cmd.type) {
      case 'open_room':
        return this.openRound();
      case 'start_round':
        return this.startRound();
      case 'end_round':
        return this.endRound();
      case 'hide_message':
        return this.hideMessage(cmd.messageId);
      case 'force_mute':
        return this.forceMute(cmd.turn);
      case 'next':
        return this.skipToNext(cmd.turn);
      case 'close_speeches':
        return this.closeSpeeches();
    }
  }

  /**
   * 발표 시작. 호명된 본인이 현재 turn으로, 30초 기한 안에 직접 누른 것만 (D-09, D-27).
   * 산타가 말하는 중이면 거부한다. 시작하면 기한 타이머를 풀고 발표 타이머를 건다.
   */
  startSpeech(id: ParticipantId, turn: number): Ack {
    const check = this.#checkCalled(id, turn);
    if (check) return check;
    const stage = this.#round.stage!;
    // 타이머가 아직 돌지 않았어도 기한이 지난 요청은 받지 않는다 (#26)
    if (stage.startBy !== null && Date.now() >= stage.startBy) return fail('stale_turn');
    if (this.#voiceFloor === 'santa') return fail('wrong_phase');
    this.#clearTimer();
    stage.startBy = null;
    stage.startedAt = Date.now();
    stage.endsAt = stage.startedAt + this.settings.speechMs;
    this.#round.phase = 'speaking';
    this.#round.stopRequests = new Set();
    this.#round.encoreRequests = new Set();
    this.grantFloor();
    this.#scheduleSpeechTimers();
    this.onSpeechStarted();
    this.changed();
    return okNull;
  }

  /** 발표 종료. 발표자 본인이 언제든 */
  endSpeech(id: ParticipantId, turn: number): Ack {
    if (!this.#members.has(id)) return fail('not_joined');
    if (turn !== this.#turn) return fail('stale_turn');
    if (this.#round.phase !== 'speaking') return fail('wrong_phase');
    if (this.#round.stage?.speakerId !== id) return fail('not_allowed');
    this.finishSpeech('done');
    return okNull;
  }

  /**
   * 발언권 회수와 발표 종료. 종료·시간 초과·끊김·강제 종료·중단이 모두 이 절차를 쓴다 (4-2).
   * 중단이 아니면 공감 구간으로, 중단이면 바로 다음 순서로 간다 (3절).
   */
  protected finishSpeech(reason: SpeechEndReason): void {
    const r = this.#round;
    if (r.phase !== 'speaking' || !r.stage) return;
    this.revokeFloor();
    this.#clearTimer();
    this.#clearSpeechTimers();
    r.spoken.add(r.stage.speakerId);
    if (reason === 'interrupted') {
      r.interrupted.add(r.stage.speakerId);
      this.say('interrupt');
      return this.#advance();
    }
    this.say(reason === 'time_up' ? 'time_up' : 'speaker_done');
    r.phase = 'empathy';
    r.stage.empathyClosesAt = Date.now() + this.settings.empathyWindowMs;
    const turn = this.#turn;
    this.#setTimer(this.settings.empathyWindowMs, () => {
      if (this.#turn === turn && this.#round.phase === 'empathy') this.#advance();
    });
    this.changed();
  }

  /** 지금 발언권을 가진 사람 */
  get floorHolder(): Readonly<{ id: ParticipantId; turn: number }> | null {
    return this.#floorHolder;
  }

  /** 발언권 부여. 이전 발언권이 남아 있으면 먼저 거둔다. 현재 turn의 발표자 한 명만 (#3) */
  protected grantFloor(): void {
    const stage = this.#round.stage;
    if (!stage) return;
    this.revokeFloor();
    if (this.#voiceFloor === 'santa') return;
    this.#floorHolder = { id: stage.speakerId, turn: this.#turn };
    this.#voiceFloor = 'speaker';
    this.#voice.grant(this.id, stage.speakerId, this.#turn);
  }

  /** 발언권 회수. 종료·시간 초과·끊김·강제 음소거·중단·회차 종료가 모두 여기를 지난다 (#3) */
  protected revokeFloor(): void {
    const holder = this.#floorHolder;
    this.#floorHolder = null;
    if (this.#voiceFloor === 'speaker') this.#voiceFloor = null;
    if (holder) this.#voice.revoke(this.id, holder.id, holder.turn);
    this.#playSanta(false);
  }

  /**
   * 운영자 "다음 순서" (4-10): 지금 순서를 바로 끝내고 다음 사람을 호명한다.
   * 발표 중이면 같은 회수 절차를 거치고 공감 구간 없이 넘어간다. 늦은 명령은 turn으로 거른다.
   */
  skipToNext(turn: number): Ack {
    if (turn !== this.#turn) return fail('stale_turn');
    const phase = this.#round.phase;
    if (phase !== 'calling' && phase !== 'speaking' && phase !== 'empathy') return fail('wrong_phase');
    if (phase === 'speaking') {
      this.revokeFloor();
      this.#clearSpeechTimers();
      this.#round.spoken.add(this.#round.stage!.speakerId);
    }
    this.#advance();
    return okNull;
  }

  /**
   * 운영자 "발표 마감" (4-10): 남은 신청을 비우고 더 받지 않는다.
   * 대기·호명 중이면 바로 마무리로, 발표·공감 구간이면 지금 순서가 끝난 뒤 마무리로 간다.
   */
  closeSpeeches(): Ack {
    const r = this.#round;
    if (r.phase === 'finale' || r.phase === 'ended') return fail('wrong_phase');
    r.closed = true;
    r.queue = [];
    if (r.phase === 'lobby' || r.phase === 'calling') {
      this.#enterFinale();
    } else {
      this.changed();
    }
    return okNull;
  }

  /** 운영자 강제 음소거: 현재 발표의 발언권을 즉시 회수한다. 늦은 명령은 turn으로 거른다 (4-10) */
  forceMute(turn: number): Ack {
    if (turn !== this.#turn) return fail('stale_turn');
    if (this.#round.phase !== 'speaking') return fail('wrong_phase');
    this.finishSpeech('forced');
    return okNull;
  }

  /** 발표 시작 직후 */
  protected onSpeechStarted(): void {}

  /**
   * 발표 종료 시각(stage.endsAt)에 맞춰 시간 초과와 1분 전 안내를 건다 (#4).
   * 앵콜로 endsAt이 바뀌면 다시 부른다. 1분 이하로 남았으면 안내는 건너뛴다.
   */
  #scheduleSpeechTimers(): void {
    this.#clearSpeechTimers();
    const stage = this.#round.stage;
    if (!stage?.endsAt) return;
    const turn = this.#turn;
    const now = Date.now();
    const live = () => this.#turn === turn && this.#round.phase === 'speaking';
    this.#speechTimer = setTimeout(() => {
      this.#speechTimer = null;
      if (!this.#disposed && live()) this.finishSpeech('time_up');
    }, Math.max(0, stage.endsAt - now));
    const warnIn = stage.endsAt - this.settings.warningBeforeEndMs - now;
    if (warnIn > 0) {
      this.#warningTimer = setTimeout(() => {
        this.#warningTimer = null;
        if (this.#disposed || !live()) return;
        this.say('time_warning');
        this.changed();
      }, warnIn);
    }
  }

  #clearSpeechTimers(): void {
    if (this.#speechTimer) clearTimeout(this.#speechTimer);
    if (this.#warningTimer) clearTimeout(this.#warningTimer);
    this.#speechTimer = null;
    this.#warningTimer = null;
  }

  /**
   * 산타 멘트를 현재 자막으로 둔다. LLM은 D-04로 꺼져 있어 5-5 대체 멘트에 값을 채워 쓴다 (#9).
   * 발표 중 안내(time_warning, extend)는 delivery가 caption이라 음성 없이 자막·효과음만 나간다.
   */
  protected say(intent: SantaIntent, vars: SantaVars = {}): void {
    this.#santaQueue.push({ ...composeLine(this.content, intent, vars), turn: this.#turn });
    this.#playSanta(false);
  }

  /**
   * 큐의 다음 멘트를 자막으로 올린다 (#10).
   * - 음성 멘트는 발언권(voiceFloor 'santa')을 잡고, 그동안 발표자는 시작할 수 없다
   * - 발표자가 말하는 동안 음성 멘트는 기다리고, 자막 전용 멘트(time_warning, extend)만 바로 나간다
   */
  #playSanta(emit: boolean): void {
    while (!this.#santaTimer && this.#santaQueue.length > 0) {
      // 발표 중에는 음성 멘트를 건너뛰고 자막 전용 멘트만 먼저 낸다
      const index = this.#santaQueue.findIndex((l) => l.delivery !== 'voice' || this.#voiceFloor !== 'speaker');
      if (index < 0) break;
      const next = this.#santaQueue.splice(index, 1)[0]!;
      this.#santaSeq += 1;
      this.#santa = { seq: this.#santaSeq, turn: next.turn, intent: next.intent, text: next.text, delivery: next.delivery };
      this.#recentLines = [...this.#recentLines, next.text].slice(-3);
      if (next.delivery !== 'voice') continue;
      const ms = this.#santaMs(next.text);
      if (ms <= 0) continue;
      this.#voiceFloor = 'santa';
      this.#santaUntil = Date.now() + ms;
      this.#santaTimer = setTimeout(() => {
        this.#santaTimer = null;
        this.#santaUntil = null;
        if (this.#disposed) return;
        if (this.#voiceFloor === 'santa') this.#voiceFloor = null;
        this.#playSanta(true);
      }, ms);
    }
    if (emit) this.changed();
  }

  /** 산타 음성 멘트 읽기 시간 어림 */
  #santaMs(text: string): number {
    return Math.max(this.settings.santaMinMs, text.length * this.settings.santaMsPerChar);
  }

  /** 지금 말하는 멘트와 줄 선 음성 멘트를 다 읽을 때까지 남은 시간 */
  #santaBusyMs(): number {
    const current = this.#santaUntil === null ? 0 : Math.max(0, this.#santaUntil - Date.now());
    const queued = this.#santaQueue
      .filter((l) => l.delivery === 'voice')
      .reduce((sum, l) => sum + Math.max(0, this.#santaMs(l.text)), 0);
    return current + queued;
  }

  #clearSanta(): void {
    if (this.#santaTimer) clearTimeout(this.#santaTimer);
    this.#santaTimer = null;
    this.#santaUntil = null;
    this.#santaQueue = [];
    if (this.#voiceFloor === 'santa') this.#voiceFloor = null;
  }

  /**
   * 산타 오디오 전달 (5-8, D-20). 지금 자막과 seq·turn이 같을 때만 보내고 늦게 온 오디오는 버린다.
   * 서버 TTS는 D-03으로 없어 지금은 부르는 곳이 없다.
   */
  sendSantaAudio(seq: number, url: string): boolean {
    const santa = this.#santa;
    if (!santa || santa.seq !== seq || santa.turn !== this.#turn || santa.delivery !== 'voice') return false;
    this.#output.broadcast(this, 'santa:audio', { seq, turn: santa.turn, url });
    return true;
  }

  /** 주제 공개: 뽑힌 주제 문구를 그대로 읽는다 (5-2) */
  #sayTopic(): void {
    const stage = this.#round.stage;
    if (!stage?.topic) return;
    this.say('speaker_start', { nickname: this.#members.get(stage.speakerId)?.nickname ?? '', topic: stage.topic.text });
  }

  /** 최근 산타 멘트 3개 */
  get recentLines(): readonly string[] {
    return this.#recentLines;
  }

  /** 새 회차 준비 직후 */
  protected onRoundReset(): void {}

  // ─── 관객 반응: 리액션(#8), 앵콜(#15), 잠깐만요(#14) ─────────────────

  /** 지금 발표를 듣는 관객: 접속 중이고 발표자·운영자가 아닌 사람 */
  #audience(): ParticipantId[] {
    const speaker = this.#round.stage?.speakerId;
    return this.members()
      .filter((m) => m.connectionId !== null && !m.isHost && m.id !== speaker)
      .map((m) => m.id);
  }

  /** 관객의 절반 이상 (4-5, 4-6). 관객 4명이면 2명 */
  #reached(requests: Set<ParticipantId>): boolean {
    const audience = this.#audience();
    const count = audience.filter((id) => requests.has(id)).length;
    return count > 0 && count * 2 >= audience.length;
  }

  #checkAudience(id: ParticipantId, turn: number): Ack | null {
    const m = this.#members.get(id);
    if (!m) return fail('not_joined');
    if (turn !== this.#turn) return fail('stale_turn');
    if (this.#round.phase !== 'speaking') return fail('wrong_phase');
    if (m.isHost || this.#round.stage?.speakerId === id) return fail('not_allowed');
    return null;
  }

  /**
   * 리액션 이모지 (4-4). 발표 중에 발표자가 아닌 사람이, 사용자당 1초에 1회 (D-13).
   * 집계하지 않고 보낸 사람도 싣지 않은 채 방 전체에 바로 보낸다.
   */
  sendReaction(id: ParticipantId, turn: number, emoji: string): Ack {
    const m = this.#members.get(id);
    if (!m) return fail('not_joined');
    if (!this.content.emojis.some((e) => e.id === emoji)) return fail('invalid_input');
    if (turn !== this.#turn) return fail('stale_turn');
    if (this.#round.phase !== 'speaking') return fail('wrong_phase');
    if (this.#round.stage?.speakerId === id) return fail('not_allowed');
    const now = Date.now();
    const last = this.#lastReaction.get(id);
    if (last !== undefined && now - last < this.settings.reactionIntervalMs) return fail('rate_limited');
    this.#lastReaction.set(id, now);
    this.#output.broadcast(this, 'reaction:show', { turn, emoji });
    return okNull;
  }

  /**
   * 앵콜 요청 (4-5). 관객 절반 이상이면 바로 +1분, 한 발표에 최대 2회 (D-05, D-19).
   * 성립 안내는 자막 전용(extend)이고, 요청 수는 어디에도 내리지 않는다. 성립하면 요청을 비워 다음 앵콜을 다시 모은다.
   */
  requestEncore(id: ParticipantId, turn: number): Ack {
    const check = this.#checkAudience(id, turn);
    if (check) return check;
    const r = this.#round;
    const stage = r.stage!;
    if (stage.encoreDeclined || stage.encoreCount >= this.settings.maxEncores) return fail('wrong_phase');
    if (r.encoreRequests.has(id)) return fail('duplicate');
    r.encoreRequests.add(id);
    if (this.#reached(r.encoreRequests)) {
      stage.encoreCount += 1;
      stage.endsAt = (stage.endsAt ?? Date.now()) + this.settings.encoreMs;
      r.encoreRequests = new Set();
      this.#scheduleSpeechTimers();
      this.say('extend');
    }
    this.changed();
    return okNull;
  }

  /** 앵콜 거절 (4-5, D-19). 발표자 본인만. 앵콜로 늘어난 시간을 모두 회수하고 이 발표에서는 더 늘리지 않는다 */
  declineEncore(id: ParticipantId, turn: number): Ack {
    if (!this.#members.has(id)) return fail('not_joined');
    if (turn !== this.#turn) return fail('stale_turn');
    const r = this.#round;
    const stage = r.stage;
    if (r.phase !== 'speaking' || !stage) return fail('wrong_phase');
    if (stage.speakerId !== id) return fail('not_allowed');
    if (stage.encoreDeclined) return fail('duplicate');
    if (stage.encoreCount === 0) return fail('wrong_phase');
    stage.encoreDeclined = true;
    stage.endsAt = (stage.endsAt ?? Date.now()) - stage.encoreCount * this.settings.encoreMs;
    r.encoreRequests = new Set();
    this.#scheduleSpeechTimers();
    this.changed();
    return okNull;
  }

  /**
   * "잠깐만요" (4-6). 발표 중 관객만, 익명. 관객 절반 이상이면 음성을 바로 끊고 interrupt 멘트 후 다음 순서로.
   * 앵콜보다 우선하고, 중단된 발표자는 공감왕 후보에서만 빠진다.
   */
  requestStop(id: ParticipantId, turn: number): Ack {
    const check = this.#checkAudience(id, turn);
    if (check) return check;
    const r = this.#round;
    if (r.stopRequests.has(id)) return fail('duplicate');
    r.stopRequests.add(id);
    if (this.#reached(r.stopRequests)) {
      this.finishSpeech('interrupted');
      return okNull;
    }
    this.changed();
    return okNull;
  }

  // ─── 채팅 (#8) ──────────────────────────────────────────────────────

  /**
   * 채팅. 저장하지 않고 방 전체에 전달만 한다. 사연·채팅 속 명령문은 그냥 사용자 발화다.
   * 입력 길이는 300자 [제안] (D-12)
   */
  chat(id: ParticipantId, text: string): Ack {
    const m = this.#members.get(id);
    if (!m) return fail('not_joined');
    const body = text.trim();
    if (body.length === 0 || body.length > LIMITS.chatMaxLength) return fail('invalid_input');
    this.#output.broadcast(this, 'chat:message', {
      id: randomUUID(),
      senderId: m.id,
      nickname: m.nickname,
      text: body,
      sentAt: Date.now(),
    });
    return okNull;
  }

  /** 운영자 메시지 숨김. 서버는 채팅을 갖고 있지 않으므로 숨길 id만 전달한다 (4-10) */
  hideMessage(messageId: string): Ack {
    if (messageId.length === 0 || messageId.length > 100) return fail('invalid_input');
    this.#output.broadcast(this, 'chat:hidden', { messageId });
    return okNull;
  }

  // ─── 공감 (#6) ──────────────────────────────────────────────────────

  /**
   * 공감. 현재 발표자 제외, 발표자당 한 번, 발표 중부터 공감 구간 마감까지 (4-3).
   * 봇의 공감은 받되 집계에서 뺀다.
   */
  sendEmpathy(id: ParticipantId, turn: number): Ack {
    const r = this.#round;
    if (!this.#members.has(id)) return fail('not_joined');
    if (turn !== this.#turn) return fail('stale_turn');
    if ((r.phase !== 'speaking' && r.phase !== 'empathy') || !r.stage) return fail('wrong_phase');
    const speaker = r.stage.speakerId;
    if (speaker === id) return fail('not_allowed');
    const givers = r.empathy.get(speaker) ?? new Set<ParticipantId>();
    if (givers.has(id)) return fail('duplicate');
    givers.add(id);
    r.empathy.set(speaker, givers);
    this.changed();
    return okNull;
  }

  /**
   * 공감왕: 발표를 마친 사람 중 잠깐만요로 중단되지 않은 사람에서 공감 최다. 동점이면 모두 공동 1등,
   * 공감이 0개면 수상자 없음 (4-3). 카드 수는 #7이 채운다.
   */
  protected computeResult(): RoundResult {
    const r = this.#round;
    const counts = [...r.spoken]
      .filter((id) => !r.interrupted.has(id))
      .map((id) => {
        const givers = [...(r.empathy.get(id) ?? [])].filter((g) => !this.#members.get(g)?.isExample);
        return { id, count: givers.length };
      });
    const max = Math.max(0, ...counts.map((c) => c.count));
    const winners =
      max === 0
        ? []
        : counts
            .filter((c) => c.count === max)
            .map((c) => ({ id: c.id, nickname: this.#members.get(c.id)?.nickname ?? '' }));
    return { winners, cardCount: this.cardCount() };
  }

  /** 선물 박스 카드 수. 산타 기본 카드 1장 포함 (#7) */
  protected cardCount(): number {
    return this.#round.cards.length + 1;
  }

  // ─── TMI 카드 (#7) ─────────────────────────────────────────────────

  /**
   * TMI 카드 제출. 한 사람 한 장, 80자 이내, 연락처·실명 필터 (4-7, D-12).
   * 건너뛰려면 보내지 않는다. 혼자 체험의 예시 카드는 isExample 참가자가 같은 경로로 넣는다.
   */
  submitCard(id: ParticipantId, text: string): Ack {
    const m = this.#members.get(id);
    if (!m) return fail('not_joined');
    const r = this.#round;
    if (r.phase === 'finale' || r.phase === 'ended') return fail('wrong_phase');
    if (r.cards.some((c) => c.authorId === id)) return fail('duplicate');
    const body = text.trim();
    if (body.length === 0 || body.length > LIMITS.cardMaxLength) return fail('invalid_input');
    if (containsPersonalInfo(body)) return fail('filtered');
    r.cards.push({ card: { id: randomUUID(), text: body, source: m.isExample ? 'example' : 'participant' }, authorId: id });
    this.changed();
    return okNull;
  }

  /** 공감왕 한 명이 받을 카드: 산타 기본 카드 + 본인이 쓴 것을 뺀 모든 카드 (4-7) */
  cardsFor(id: ParticipantId): TmiCard[] {
    const santa: TmiCard = { id: 'santa', text: this.content.santaCard.text, source: 'santa' };
    return [santa, ...this.#round.cards.filter((c) => c.authorId !== id).map((c) => ({ ...c.card }))];
  }

  /** 선물 박스: 카드 내용은 공감왕에게만 보낸다. 공동 1등이면 각자 모든 카드를 받는다 */
  #deliverCards(): void {
    for (const w of this.#round.result?.winners ?? []) this.sendCards(w.id);
  }

  /** 한 사람에게 선물 박스를 보낸다. 마무리 단계에서만 (혼자 체험의 카드 수령 체험도 이 경로) */
  sendCards(id: ParticipantId): Ack {
    if (!this.#members.has(id)) return fail('not_joined');
    if (this.#round.phase !== 'finale') return fail('wrong_phase');
    this.#round.rewarded.add(id);
    this.#output.send(this, id, 'reward:cards', { cards: this.cardsFor(id) });
    return okNull;
  }

  /** 회차가 끝나면 선물 박스를 받은 사람에게 빈 카드 목록을 보내 열린 카드를 지운다 (#26) */
  #clearRewards(): void {
    for (const id of this.#round.rewarded) this.#output.send(this, id, 'reward:cards', { cards: [] });
    this.#round.rewarded.clear();
  }

  /**
   * 예시(봇) 발표 원고를 무대에 올린다 (4-9, D-23). 클라이언트가 브라우저 음성으로 읽고 "예시" 표시를 붙인다.
   * isExample 참가자가 호명됐을 때만 받는다. 사람 발표자에게는 텍스트 경로가 없다.
   */
  setExampleScript(id: ParticipantId, turn: number, script: string): Ack {
    const m = this.#members.get(id);
    if (!m) return fail('not_joined');
    if (!m.isExample) return fail('not_allowed');
    if (turn !== this.#turn) return fail('stale_turn');
    const stage = this.#round.stage;
    if (stage?.speakerId !== id || (this.#round.phase !== 'calling' && this.#round.phase !== 'speaking')) {
      return fail('wrong_phase');
    }
    const text = script.trim();
    if (text.length === 0) return fail('invalid_input');
    stage.exampleScript = text;
    this.changed();
    return okNull;
  }

  /** 다음 호명 또는 발표 마감 */
  #advance(): void {
    this.#clearTimer();
    this.#round.stage = null;
    this.#callNext();
  }

  /**
   * 라이브에서는 방장부터 입장 순서대로 호명한다. 뽑힌 사람이 끊겨 있으면 건너뛴다 (D-25).
   * 호명과 함께 주제를 공개하고 30초 시작 기한을 건다. 남은 사람이 없으면 마무리로.
   */
  #callNext(): void {
    const r = this.#round;
    let speakerId: ParticipantId | undefined;
    while (r.queue.length > 0) {
      const examples = this.settings.examplesFirst ? r.queue.filter((q) => this.#members.get(q)?.isExample) : [];
      const id = this.mode === 'live' ? (examples[0] ?? r.queue[0]!) : pick(r.queue, this.random);
      r.queue = r.queue.filter((q) => q !== id);
      if (this.#members.get(id)?.connectionId != null) {
        speakerId = id;
        break;
      }
    }
    if (!speakerId) return this.#enterFinale();
    this.#turn += 1;
    r.phase = 'calling';
    const topic = this.#drawTopic(r.usedTopicIds);
    if (topic) r.usedTopicIds.add(topic.id);
    r.stage = newStage(speakerId, topic, Date.now() + this.settings.startTimeoutMs);
    if (r.called) this.say('next_call');
    r.called = true;
    this.say('call_speaker', { nickname: this.#members.get(speakerId)?.nickname ?? '' });
    this.#sayTopic();
    this.#armStartDeadline(this.settings.startTimeoutMs);
    // 호명된 사람에게 새 순번의 (듣기 전용) 토큰 (#26)
    this.#voice.refresh(this.id, speakerId, this.#turn);
    this.changed();
  }

  /**
   * 시작 기한 = 산타 안내(호명·주제 공개)가 끝나는 시각 + speakerMs (D-09, #26).
   * 산타가 말하는 동안에는 시작할 수 없으므로 그 시간은 기한에서 빼지 않는다.
   */
  #armStartDeadline(speakerMs: number): void {
    const stage = this.#round.stage;
    if (!stage) return;
    const wait = this.#santaBusyMs() + speakerMs;
    stage.startBy = Date.now() + wait;
    const turn = this.#turn;
    this.#setTimer(wait, () => {
      if (this.#turn === turn && this.#round.phase === 'calling') {
        this.say('silence');
        this.#advance();
      }
    });
  }

  #enterFinale(): void {
    this.#clearTimer();
    const r = this.#round;
    r.stage = null;
    r.phase = 'finale';
    r.result = this.computeResult();
    if (r.result.winners.length > 0) {
      this.say('reward_announce', { nicknames: joinNicknames(r.result.winners.map((w) => w.nickname)) });
    } else {
      this.say('reward_none');
    }
    this.say('closing');
    this.changed();
    this.#deliverCards();
  }

  #checkCalled(id: ParticipantId, turn: number): Ack | null {
    if (!this.#members.has(id)) return fail('not_joined');
    if (turn !== this.#turn) return fail('stale_turn');
    if (this.#round.phase !== 'calling') return fail('wrong_phase');
    if (this.#round.stage?.speakerId !== id) return fail('not_allowed');
    return null;
  }

  #setTimer(ms: number, fn: () => void): void {
    this.#clearTimer();
    this.#timer = setTimeout(() => {
      this.#timer = null;
      if (!this.#disposed) fn();
    }, ms);
  }

  #clearTimer(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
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
    this.revokeFloor();
    this.#clearSanta();
    this.#clearTimer();
    this.#clearSpeechTimers();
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
