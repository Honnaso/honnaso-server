import type { ParticipantId } from '../contract.js';
import type { SoloDriver } from '../room/registry.js';
import type { Room, RoomSettings } from '../room/room.js';
import { EXAMPLE_CARDS, scriptFor } from './scripts.js';

/** 체험 방의 발표 시간 등 (4-9 "발표 시간은 설정값으로 짧게") */
export const SOLO_SETTINGS: Partial<RoomSettings> = {
  speechMs: 60_000,
};

export interface SoloOptions {
  /** 예시(봇) 참가자 수 */
  bots: number;
  /** 산타 오프닝이 끝난 뒤 카드 쓸 시간을 주고 회차를 시작한다 */
  cardWritingMs: number;
  /** 봇이 호명된 뒤 산타가 말을 마치면 이만큼 뒤에 시작을 누른다 */
  botStartDelayMs: number;
  /** 클라이언트가 원고를 읽는 시간 어림 = max(readMinMs, 글자 수 × readMsPerChar) */
  readMsPerChar: number;
  readMinMs: number;
}

export const DEFAULT_SOLO_OPTIONS: SoloOptions = {
  bots: 2,
  cardWritingMs: 15_000,
  botStartDelayMs: 1_500,
  readMsPerChar: 150,
  readMinMs: 5_000,
};

/**
 * 혼자 체험 진행자 (4-9, #11).
 * 상태 머신에 분기를 두지 않고, 봇 입장·카드·발표 시작/종료와 회차 시작을 사람·운영자와 같은 Room 메서드로 넣는다.
 * 방 상태가 바뀔 때마다(onChange) 스냅샷을 보고 다음 행동을 정한다. 예시 발표 원고만 내리고 읽기는 클라이언트(D-23).
 */
export class SoloDirector implements SoloDriver {
  readonly #room: Room;
  readonly #opts: SoloOptions;
  readonly #bots: ParticipantId[] = [];
  readonly #timers = new Set<ReturnType<typeof setTimeout>>();
  #pending = false;
  #disposed = false;
  #startScheduled = false;
  #botTurn = 0;
  #gifted = false;
  #lastPhase: string | null = null;

  constructor(room: Room, opts: Partial<SoloOptions> = {}) {
    this.#room = room;
    this.#opts = { ...DEFAULT_SOLO_OPTIONS, ...opts };
    for (let i = 0; i < this.#opts.bots; i++) {
      const res = room.join({ connectionId: `example-${i + 1}`, isExample: true });
      if (!res.ok) break;
      const id = res.data.participantId;
      this.#bots.push(id);
    }
    this.#submitCards();
  }

  #submitCards(): void {
    this.#bots.forEach((id, i) => {
      const card = EXAMPLE_CARDS[i];
      if (card) this.#room.submitCard(id, card);
    });
  }

  get bots(): readonly ParticipantId[] {
    return this.#bots;
  }

  /** Room.changed 안에서 불리므로 바로 행동하지 않고 다음 틱에 한 번만 본다 */
  onChange(): void {
    // 두 번째 실제 참가자가 입장해 시연 봇이 빠지면 자동 시작과 예시 선물을 취소한다.
    if (this.#room.mode === 'live' && !this.#bots.some((id) => this.#room.member(id))) {
      this.dispose();
      return;
    }
    if (this.#pending || this.#disposed) return;
    this.#pending = true;
    this.#after(0, () => {
      this.#pending = false;
      this.#step();
    });
  }

  dispose(): void {
    this.#disposed = true;
    for (const t of this.#timers) clearTimeout(t);
    this.#timers.clear();
  }

  #step(): void {
    const room = this.#room;
    const state = room.snapshot();
    const user = this.#user();
    // 운영자가 새 회차를 열면(라이브 시연) 처음 상태로 돌아가 다시 진행한다
    if (state.phase === 'lobby' && this.#lastPhase !== null && this.#lastPhase !== 'lobby') {
      this.#startScheduled = false;
      this.#gifted = false;
      this.#botTurn = 0;
      this.#submitCards();
    }
    this.#lastPhase = state.phase;
    switch (state.phase) {
      case 'lobby':
        // 라이브에서는 한 명일 때도 자동 시작하지 않고 방장의 시작 명령을 기다린다.
        if (room.mode === 'live') return;
        // 산타 오프닝이 끝나면 카드 쓸 시간을 준 뒤 운영자 대신 회차를 시작한다
        if (!this.#startScheduled && user && state.voiceFloor === null) {
          this.#startScheduled = true;
          this.#after(this.#opts.cardWritingMs, () => room.startRound());
        }
        return;
      case 'calling': {
        const stage = state.stage;
        if (!stage || !this.#bots.includes(stage.speakerId)) return;
        if (stage.exampleScript === null) {
          room.setExampleScript(stage.speakerId, state.turn, scriptFor(stage.topic));
          return;
        }
        if (state.voiceFloor === 'santa' || this.#botTurn === state.turn) return;
        this.#botTurn = state.turn;
        const { speakerId, exampleScript } = stage;
        const turn = state.turn;
        this.#after(this.#opts.botStartDelayMs, () => {
          if (!room.startSpeech(speakerId, turn).ok) {
            // 그사이 산타가 말을 시작했으면 다음 변경 때 다시 시도
            this.#botTurn = 0;
            return;
          }
          const readMs = Math.max(this.#opts.readMinMs, exampleScript.length * this.#opts.readMsPerChar);
          this.#after(readMs, () => room.endSpeech(speakerId, turn));
        });
        return;
      }
      case 'finale':
        // 마이크 없이도 카드 수령까지 체험한다 (4-9). 공감왕이 아니어도 체험자에게 선물 박스를 보낸다
        if (this.#gifted || !user) return;
        this.#gifted = true;
        if (!state.result?.winners.some((w) => w.id === user)) room.sendCards(user);
        return;
      default:
        return;
    }
  }

  /** 체험하는 사람: 봇도 운영자도 아닌 접속자 */
  #user(): ParticipantId | null {
    return this.#room.members().find((m) => !m.isExample && !m.isHost && m.connectionId !== null)?.id ?? null;
  }

  #after(ms: number, fn: () => void): void {
    const t = setTimeout(() => {
      this.#timers.delete(t);
      if (!this.#disposed) fn();
    }, ms);
    this.#timers.add(t);
  }
}
