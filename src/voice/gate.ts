import type { ParticipantId } from '../contract.js';

/**
 * 음성 송출 권한의 출구 (D-11). 상태 머신은 발언권을 줄 때 grant, 거둘 때 revoke만 부른다.
 * LiveKit 연동은 이 인터페이스를 구현해 붙인다: grant는 그 참가자의 발행 권한을 켜고 publish 토큰을 보내고,
 * revoke는 발행 권한을 끈다(LiveKit이 트랙을 자동으로 내림). 키가 없으면 noVoice로 송출 없이 진행한다.
 */
export interface VoiceGate {
  /** 입장·재접속·호명. 현재 순번의 토큰(발표 중인 본인이면 발행용, 아니면 듣기 전용)을 본인에게 보낸다 */
  refresh(roomId: string, participantId: ParticipantId, turn: number): void;
  grant(roomId: string, participantId: ParticipantId, turn: number): void;
  revoke(roomId: string, participantId: ParticipantId, turn: number): void;
}

export const noVoice: VoiceGate = {
  refresh() {},
  grant() {},
  revoke() {},
};
