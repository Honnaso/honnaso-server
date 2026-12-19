/**
 * 혼나소 클라이언트↔서버 계약 (Socket.IO 이벤트와 공개 상태)
 *
 * 근거: SPEC.md 3절(회차 흐름), 4절(기능 명세), 5절(산타 MC)
 * - 이 파일은 contract 라벨 이슈에서만 수정한다. 클라이언트 저장소에도 같은 파일을 둔다.
 * - 외부 의존성 없이 타입과 명세 상수만 둔다.
 *
 * 규칙
 * 1. 서버는 방 상태가 바뀔 때마다 그 방의 전체 공개 상태(PublicState)를 'room:state'로 보낸다.
 *    클라이언트는 받은 스냅샷으로 화면을 통째로 다시 그린다. 부분 갱신 이벤트는 없다.
 * 2. 한 사람에게만 보여야 하는 값(내 id, 내가 누른 공감, 수상자 카드)은 'self:state', 'reward:cards'로 따로 보낸다.
 * 3. 발언 관련 요청에는 turn(순번)을 싣는다. 서버의 현재 turn과 다르면 'stale_turn'으로 거부한다.
 *    서버가 보내는 산타 멘트와 오디오에도 turn이 붙고, 클라이언트는 현재 turn과 다르면 버린다.
 * 4. 채팅과 리액션은 상태가 아니라 일회성 이벤트다. 스냅샷에 넣지 않고 서버는 저장하지 않는다.
 * 5. 공감 수, 순위, "잠깐만요"를 누른 사람, 카드 작성자는 어떤 이벤트에도 싣지 않는다. (4-3, 4-6, 4-7)
 * 6. 서버가 판단한다. 클라이언트가 보낸 값은 요청일 뿐이고, 성립 여부는 ack와 다음 스냅샷으로 알린다.
 */

// ─── 공통 ────────────────────────────────────────────────────────────────

export type ParticipantId = string;

/** 서버 시계 기준 epoch 밀리초. 남은 시간은 PublicState.serverTime과의 차이로 보정해 계산한다. */
export type Timestamp = number;

/** 명세에 적힌 수치. [제안]은 팀 확인 전 값이다. */
export const LIMITS = {
  /** 4-1 방 최대 접속 인원 [확정] */
  maxParticipants: 5,
  /** 4-1 신청 대기열 최대 인원 */
  maxQueue: 5,
  /** 4-7 TMI 카드 글자 수 [제안] */
  cardMaxLength: 80,
  /** 7 입력 길이 제한, 채팅에 적용 [제안] */
  chatMaxLength: 300,
} as const;

/** 요청 결과. 거부 사유는 사용자에게 보여 줄 문구를 고르는 데만 쓴다. */
export type Ack<T = null> = { ok: true; data: T } | { ok: false; error: ErrorCode };

export type ErrorCode =
  /** 방 인원 5명 초과 (4-1) */
  | 'room_full'
  /** 방 코드가 틀림 */
  | 'invalid_code'
  /** 입장 전에 보낸 요청 */
  | 'not_joined'
  /** turn이 현재 순번과 다름. 늦게 도착한 요청 (4-2) */
  | 'stale_turn'
  /** 지금 단계에서 할 수 없음. 공감 마감 후, 발표 중이 아닐 때 잠깐만요, 산타 발화 중 발표 시작 등 */
  | 'wrong_phase'
  /** 권한 없음. 자기 발표에 공감, 발표자가 아닌데 발표 시작, 운영자가 아닌 명령 등 */
  | 'not_allowed'
  /** 이미 한 요청. 발표자당 공감 두 번, 다시 뽑기 두 번 등 */
  | 'duplicate'
  /** 신청 대기열 5명 초과 (4-1) */
  | 'queue_full'
  /** 길이 초과나 형식 오류 */
  | 'invalid_input'
  /** 연락처·실명 등 개인 식별 정보 필터에 걸림 (4-7) */
  | 'filtered'
  /** 연타·호출 제한 (4-4, 7) */
  | 'rate_limited';

/** 발언 관련 요청의 공통 페이로드 */
export interface TurnPayload {
  turn: number;
}

export type EmptyPayload = Record<string, never>;

// ─── 공개 상태 ────────────────────────────────────────────────────────────

/** 라이브 방은 하나, 혼자 체험은 접속자마다 비공개 방 (4-9) */
export type RoomMode = 'live' | 'solo';

/**
 * 회차 단계 (3절)
 * lobby → calling → speaking → empathy → (다음 calling | finale) → ended
 * "잠깐만요"가 성립하면 empathy 없이 다음 calling 또는 finale로 간다.
 */
export type Phase =
  /** 대기: 카드 작성, 발표 신청 */
  | 'lobby'
  /** 호명: 수락·패스 대기. 수락하면 주제 공개 후 발표자가 시작을 누를 때까지 */
  | 'calling'
  /** 발표: 발표자의 변조 음성 송출 중 */
  | 'speaking'
  /** 발표 종료 후 공감 구간 */
  | 'empathy'
  /** 마무리: 공감왕 발표, 선물 박스 */
  | 'finale'
  /** 종료 */
  | 'ended';

/** 지금 음성을 낼 수 있는 쪽. 한 번에 하나만 (4-2, 5-8) */
export type VoiceFloor = 'santa' | 'speaker' | null;

export interface PublicParticipant {
  id: ParticipantId;
  /** 랜덤 별명 (4-1) */
  nickname: string;
  /** 캐릭터 id. content/characters.json의 id (D-26) */
  character: string;
  /** 운영자(호스트). 입장 때 OPERATOR_KEY와 같은 operatorKey를 보낸 사람 (4-10, D-14) */
  isHost: boolean;
  /** 혼자 체험의 봇·예시 참가자. 화면에 "예시"로 표시한다 (4-9) */
  isExample: boolean;
  /** 재접속 대기 중이면 false */
  connected: boolean;
}

/** 주제 카드. 서버의 고정 데이터에서 뽑고 LLM이 만들거나 바꾸지 않는다 (4-8) */
export interface TopicCard {
  id: string;
  text: string;
  /** 분류. 예: 당당 선언, 혼자 즐기기, 크리스마스, 내년의 나 */
  category: string;
}

/** 호명부터 공감 구간까지의 무대. 순번은 PublicState.turn이다. */
export interface Stage {
  /** 호명된 사람 = 발표자 */
  speakerId: ParticipantId;
  /** 호명을 수락했는지. 수락 전에는 topic이 null */
  accepted: boolean;
  /** 수락 직후 서버가 뽑은 주제. 발표가 끝날 때까지 무대 상단에 고정 (4-8) */
  topic: TopicCard | null;
  /** 주제 다시 뽑기를 썼는지. 1회 [제안] (4-8) */
  topicRedrawn: boolean;
  /** 호명 응답 마감 시각. 지나면 무응답으로 다음 사람 (3절). 기본 15초, 서버 설정값 (D-09) */
  respondBy: Timestamp | null;
  /** 발표 시작 시각 */
  startedAt: Timestamp | null;
  /** 발표 종료 예정 시각. 최대 5분은 서버 설정값이고 앵콜로 늘어날 수 있다 (4-2, 4-5) */
  endsAt: Timestamp | null;
  /** 앵콜로 시간이 추가된 횟수. 성립 즉시 +1분, 최대 2회 [제안] (4-5, D-19). 요청 수는 어디에도 싣지 않는다 */
  encoreCount: number;
  /** 발표자가 앵콜을 거절했는지. 거절하면 추가분을 회수하고 이 발표에서는 더 늘리지 않는다 (4-5, D-19) */
  encoreDeclined: boolean;
  /** 공감 마감 시각. 발표 종료 후 10초 [제안] (4-3) */
  empathyClosesAt: Timestamp | null;
}

/** 산타 intent 17개 (5-5) */
export const SANTA_INTENTS = [
  'welcome',
  'card_prompt',
  'rules',
  'call_speaker',
  'speaker_start',
  'time_warning',
  'extend',
  'interrupt',
  'time_up',
  'speaker_done',
  'speaker_pass',
  'silence',
  'next_call',
  'reward_announce',
  'reward_none',
  'closing',
  'wait',
] as const;

export type SantaIntent = (typeof SANTA_INTENTS)[number];

/**
 * 산타 멘트 전달 방식 (5-8)
 * - voice: 자막 + 산타 음성. 'santa:audio'가 오면 재생한다
 * - caption: 자막 + 효과음만. 발표 중 안내(time_warning, extend)
 */
export type SantaDelivery = 'voice' | 'caption';

/** 지금 표시할 산타 멘트. 자막은 TTS 성공 여부와 상관없이 항상 표시한다 (5-8) */
export interface SantaLine {
  /** 멘트 일련번호. 'santa:audio'와 짝을 맞춘다 */
  seq: number;
  /** 이 멘트를 만든 순번 */
  turn: number;
  intent: SantaIntent;
  /** 서버 검증을 통과한 문장 또는 대체 멘트 (5-4, 5-5) */
  text: string;
  delivery: SantaDelivery;
}

export interface ParticipantRef {
  id: ParticipantId;
  nickname: string;
}

/** 마무리 결과. 공감 수와 순위는 마무리에서도 싣지 않는다 (4-3, D-22) */
export interface RoundResult {
  /** 공감왕. 동점이면 전원 공동 1등, 공감이 0개면 빈 배열 (4-3) */
  winners: ParticipantRef[];
  /** 선물 박스에 모인 카드 수. 산타 기본 카드를 포함하므로 1 이상 (4-7) */
  cardCount: number;
}

/** 'room:state'로 방의 모든 접속자에게 보내는 전체 스냅샷 */
export interface PublicState {
  /** 스냅샷 번호. 방마다 1씩 늘고, 받은 것보다 작은 rev는 버린다 */
  rev: number;
  /** 스냅샷을 만든 서버 시각 */
  serverTime: Timestamp;
  mode: RoomMode;
  /** 라이브 방 코드. 서버 환경 변수 ROOM_CODE 하나이고 방도 하나다 (D-15). 체험 방은 null */
  roomCode: string | null;
  phase: Phase;
  /** 현재 발언 순번. 첫 호명 전에는 0. 호명할 때마다 1씩 늘고 방이 살아 있는 동안 줄지 않는다 */
  turn: number;
  voiceFloor: VoiceFloor;
  participants: PublicParticipant[];
  /** 신청 대기열 (최대 5명). 호명은 이 중에서 서버가 랜덤으로 정한다 [제안] */
  queue: ParticipantId[];
  /** calling·speaking·empathy 단계에서만 채운다 */
  stage: Stage | null;
  /** 지금 표시할 산타 멘트. 없으면 null */
  santa: SantaLine | null;
  /** finale 단계부터 채운다 */
  result: RoundResult | null;
}

/** 'self:state'로 본인에게만 보내는 값. 재접속해도 유지된다 (4-3) */
export interface SelfState {
  participantId: ParticipantId;
  /** 재접속할 때 'room:join'에 다시 보낸다 */
  sessionToken: string;
  /** TMI 카드를 냈는지 (4-7) */
  cardSubmitted: boolean;
  /** 이번 회차에 내가 공감을 보낸 발표자 (4-3) */
  empathyGivenTo: ParticipantId[];
  /** 현재 turn에 앵콜을 요청했는지 (4-5) */
  encoreRequested: boolean;
  /** 현재 turn에 "잠깐만요"를 눌렀는지. 본인에게만 보인다 (4-6) */
  stopRequested: boolean;
}

// ─── 일회성 이벤트 페이로드 ─────────────────────────────────────────────

/**
 * 산타 음성. seq와 turn이 지금 화면의 PublicState.santa와 같을 때만 재생한다 (5-8)
 * 이 이벤트가 오지 않으면 자막만 보여 준다 (D-20)
 */
export interface SantaAudio {
  seq: number;
  turn: number;
  /** 재생할 오디오의 서버 주소 하나 (D-20) */
  url: string;
}

/**
 * 음성 송출(LiveKit) 접속 정보. 본인에게만 보낸다 (D-11, D-18)
 * 입장하면 구독 전용 토큰을 받고, 발언권이 바뀔 때마다 새로 받는다.
 * 발언권 부여·회수는 서버가 LiveKit 권한으로 처리하므로 canPublish는 화면 표시와 송출 시작 판단에만 쓴다.
 */
export interface VoiceToken {
  /** LiveKit 서버 주소 */
  url: string;
  /** 본인 전용 접속 토큰. 다른 사람에게 보내거나 저장하지 않는다 */
  token: string;
  /** 발행 권한. 현재 발표자만 true, 관객은 구독 전용 */
  canPublish: boolean;
  /** 이 토큰을 발급한 순번. 현재 turn과 다르면 송출을 시작하지 않는다 */
  turn: number;
}

/** 채팅. 서버는 저장하지 않고 전달만 한다 */
export interface ChatMessage {
  id: string;
  senderId: ParticipantId;
  nickname: string;
  text: string;
  sentAt: Timestamp;
}

/** 리액션 이모지. 집계하지 않고 보낸 사람도 싣지 않는다 (4-4) */
export interface Reaction {
  turn: number;
  /** content/emojis.json의 id 5개 중 하나 (clap, laugh, heart, tree, fire). 목록 밖은 'invalid_input' (D-13) */
  emoji: string;
}

/** TMI 카드. 작성자는 싣지 않는다 (4-7) */
export interface TmiCard {
  id: string;
  text: string;
  /** 참가자 카드, 산타 기본 카드, 혼자 체험 예시 카드 */
  source: 'participant' | 'santa' | 'example';
}

// ─── 요청 페이로드 ───────────────────────────────────────────────────────

/**
 * 입장. sessionToken이 있으면 같은 참가자로 재접속한다 (재접속 토큰은 회차 동안 메모리에만, D-25)
 * operatorKey가 서버 환경 변수 OPERATOR_KEY와 같으면 운영자가 된다 (D-14).
 * 틀린 키는 일반 참가자로 입장시키지 않고 'not_allowed'로 거부한다. 키는 응답·로그·스냅샷에 싣지 않는다.
 */
export type JoinRequest =
  | { mode: 'live'; roomCode: string; sessionToken?: string; operatorKey?: string }
  | { mode: 'solo'; sessionToken?: string };

/** 운영자 명령 (4-10). 운영자가 아니면 'not_allowed' */
export type HostCommand =
  /** 방 열기: 새 회차를 lobby로 준비한다. 이전 회차의 공감, 카드, 대기열은 넘기지 않는다 (3절). 서버 시작 직후 방은 이미 lobby다 (D-16) */
  | { type: 'open_room' }
  /** 회차 시작: lobby에서 첫 호명으로 */
  | { type: 'start_round' }
  /** 강제 음소거: 현재 발표자의 발언권을 즉시 회수한다 (4-2) */
  | { type: 'force_mute'; turn: number }
  /** 메시지 숨김 */
  | { type: 'hide_message'; messageId: string }
  /** 다음 순서 */
  | { type: 'next'; turn: number }
  /** 발표 마감: 남은 신청을 받지 않고 마무리로 */
  | { type: 'close_speeches' }
  /** 회차 종료 */
  | { type: 'end_round' };

// ─── Socket.IO 이벤트 ────────────────────────────────────────────────────

type AckFn<T = null> = (res: Ack<T>) => void;

/** 클라이언트 → 서버. 모든 요청은 ack로 결과를 받는다. */
export interface ClientToServerEvents {
  /** 입장 (4-1). 성공하면 'self:state'와 'room:state'도 곧이어 온다 */
  'room:join': (req: JoinRequest, ack: AckFn<SelfState>) => void;
  /** TMI 카드 제출 (4-7). 건너뛰려면 보내지 않는다 */
  'card:submit': (req: { text: string }, ack: AckFn) => void;
  /** 발표 신청 (3절, 4-1) */
  'queue:apply': (req: EmptyPayload, ack: AckFn) => void;
  /** 호명 수락 (3절) */
  'call:accept': (req: TurnPayload, ack: AckFn) => void;
  /** 호명 패스 (3절) */
  'call:pass': (req: TurnPayload, ack: AckFn) => void;
  /** 주제 다시 뽑기, 1회 [제안] (4-8) */
  'topic:redraw': (req: TurnPayload, ack: AckFn) => void;
  /** 발표 시작. 발표자 본인만, 산타 발화 중에는 불가 (4-2, 5-8) */
  'speech:start': (req: TurnPayload, ack: AckFn) => void;
  /** 발표 종료. 발표자 본인이 언제든 (4-2) */
  'speech:end': (req: TurnPayload, ack: AckFn) => void;
  /** 공감. 발표자 제외, 발표자당 1번, 발표 중부터 공감 마감까지 (4-3) */
  'empathy:send': (req: TurnPayload, ack: AckFn) => void;
  /** 리액션 이모지. 발표자 제외, 발표 중에만 (4-4) */
  'reaction:send': (req: TurnPayload & { emoji: string }, ack: AckFn) => void;
  /** 앵콜 요청. 관객만 (4-5) */
  'encore:request': (req: TurnPayload, ack: AckFn) => void;
  /** 앵콜 거절. 발표자 본인만. 이미 추가된 시간을 회수한다 (4-5, D-19) */
  'encore:decline': (req: TurnPayload, ack: AckFn) => void;
  /** 잠깐만요. 발표자 제외, 발표 중에만, 익명 (4-6) */
  'stop:request': (req: TurnPayload, ack: AckFn) => void;
  /** 채팅 (4-5, 6절) */
  'chat:send': (req: { text: string }, ack: AckFn) => void;
  /** 운영자 명령 (4-10) */
  'host:command': (req: HostCommand, ack: AckFn) => void;
}

/** 서버 → 클라이언트 */
export interface ServerToClientEvents {
  /** 방 전체 공개 상태 스냅샷 */
  'room:state': (state: PublicState) => void;
  /** 본인 상태 */
  'self:state': (self: SelfState) => void;
  /** 산타 음성 (5-8). 늦게 오면 버린다 */
  'santa:audio': (audio: SantaAudio) => void;
  /** 채팅 */
  'chat:message': (message: ChatMessage) => void;
  /** 운영자가 숨긴 채팅 (4-10) */
  'chat:hidden': (payload: { messageId: string }) => void;
  /** 리액션 이모지. 방의 모든 접속자에게 동시에 (4-4) */
  'reaction:show': (reaction: Reaction) => void;
  /** 선물 박스 카드. 공감왕에게만 보낸다. 본인이 쓴 카드는 빠진다 (4-7) */
  'reward:cards': (payload: { cards: TmiCard[] }) => void;
  /** 음성 송출 접속 정보. 본인에게만 (D-18) */
  'voice:token': (payload: VoiceToken) => void;
}
