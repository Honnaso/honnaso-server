import { createHash, timingSafeEqual } from 'node:crypto';
import type { Ack, ErrorCode, HostCommand, JoinRequest, ParticipantId } from '../contract.js';
import type { Room } from '../room/room.js';

/** socket.data에 붙는 입장 정보 */
export interface SocketData {
  session?: { room: Room; participantId: ParticipantId };
  /** 호출 제한용 클라이언트 IP */
  ip?: string;
}

type AckFn<T> = (res: Ack<T>) => void;

/** 클라이언트가 ack 콜백을 안 보내도 서버가 죽지 않게 한다 */
export function safeAck<T>(ack: unknown): AckFn<T> {
  return typeof ack === 'function' ? (ack as AckFn<T>) : () => {};
}

export const reject = (error: ErrorCode) => ({ ok: false as const, error });

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
const optString = (x: unknown) => x === undefined || typeof x === 'string';

export function isJoinRequest(x: unknown): x is JoinRequest {
  if (!isObject(x) || !optString(x.sessionToken)) return false;
  if (x.mode === 'solo') return true;
  return x.mode === 'live' && typeof x.roomCode === 'string' && optString(x.operatorKey);
}

export function isTextPayload(x: unknown): x is { text: string } {
  return isObject(x) && typeof x.text === 'string';
}

export function isTurnPayload(x: unknown): x is { turn: number } {
  return isObject(x) && Number.isInteger(x.turn);
}

const HOST_COMMANDS = new Set(['open_room', 'start_round', 'force_mute', 'hide_message', 'next', 'close_speeches', 'end_round']);

export function isHostCommand(x: unknown): x is HostCommand {
  if (!isObject(x) || typeof x.type !== 'string' || !HOST_COMMANDS.has(x.type)) return false;
  if (x.type === 'force_mute' || x.type === 'next') return Number.isInteger(x.turn);
  if (x.type === 'hide_message') return typeof x.messageId === 'string';
  return true;
}

/** 방 코드는 앞뒤 공백과 대소문자를 무시하고 비교한다 */
export function roomCodeMatches(input: string, roomCode: string | null): boolean {
  return roomCode !== null && input.trim().toUpperCase() === roomCode.trim().toUpperCase();
}

/** 운영자 키 비교. 길이 차이로 정보가 새지 않게 해시를 비교한다 */
export function operatorKeyMatches(input: string, operatorKey: string | null): boolean {
  if (operatorKey === null) return false;
  const a = createHash('sha256').update(input).digest();
  const b = createHash('sha256').update(operatorKey).digest();
  return timingSafeEqual(a, b);
}
