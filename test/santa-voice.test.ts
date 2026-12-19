import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { content } from '../src/content/index.js';
import type { SantaIntent } from '../src/contract.js';
import { Room, SANTA_TIMING, type RoomInit } from '../src/room/room.js';
import { drawTopic } from '../src/topics/draw.js';
import { recordingOutput } from './helpers.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

class TestRoom extends Room {
  speak(intent: SantaIntent) {
    this.say(intent);
  }
}

function setup(init: Partial<RoomInit> = {}) {
  const room = new TestRoom({
    id: 'r',
    mode: 'live',
    roomCode: 'XMAS',
    content,
    drawTopic: (used) => drawTopic(content.topics, used, Math.random),
    settings: { ...SANTA_TIMING },
    ...init,
  });
  const h = room.join({ connectionId: 'h', isHost: true });
  const a = room.join({ connectionId: 'a' });
  if (!h.ok || !a.ok) throw new Error();
  const id = a.data.participantId;
  room.apply(id);
  return { room, host: h.data.participantId, id };
}

describe('#10 산타 음성과 발언권', () => {
  it('산타가 말하는 동안 발표자 마이크를 열지 않는다', () => {
    const { room, host, id } = setup();
    vi.runOnlyPendingTimers();
    vi.advanceTimersByTime(60_000);
    room.hostCommand(host, { type: 'start_round' });
    room.acceptCall(id, 1);
    expect(room.voiceFloor).toBe('santa');
    expect(room.snapshot().santa?.intent).toBe('call_speaker');
    expect(room.startSpeech(id, 1)).toEqual({ ok: false, error: 'wrong_phase' });

    vi.advanceTimersByTime(30_000);
    expect(room.snapshot().santa?.intent).toBe('speaker_start');
    expect(room.voiceFloor).toBeNull();
    expect(room.startSpeech(id, 1).ok).toBe(true);
    expect(room.voiceFloor).toBe('speaker');
  });

  it('멘트는 한 번에 하나씩 순서대로 나간다', () => {
    const rec = recordingOutput();
    const { room } = setup({ output: rec.output });
    const order: string[] = [];
    let last = 0;
    for (let i = 0; i < 20; i++) {
      const s = room.snapshot().santa;
      if (s && s.seq !== last) {
        order.push(s.intent);
        last = s.seq;
      }
      vi.advanceTimersByTime(1_000);
    }
    expect(order).toEqual(['welcome', 'rules', 'card_prompt']);
  });

  it('발표자가 말하는 동안 산타 음성은 기다리고, 발표 중 안내는 자막 전용으로만 나간다', () => {
    const { room, host, id } = setup({ settings: { ...SANTA_TIMING, speechMs: 2 * 60_000 } });
    vi.advanceTimersByTime(60_000);
    room.hostCommand(host, { type: 'start_round' });
    room.acceptCall(id, 1);
    vi.advanceTimersByTime(30_000);
    room.startSpeech(id, 1);
    const seqBefore = room.snapshot().santa!.seq;

    room.speak('speaker_done');
    expect(room.snapshot().santa!.seq).toBe(seqBefore);
    expect(room.voiceFloor).toBe('speaker');

    vi.advanceTimersByTime(60_000);
    expect(room.snapshot().santa).toMatchObject({ intent: 'time_warning', delivery: 'caption' });
    expect(room.voiceFloor).toBe('speaker');

    room.endSpeech(id, 1);
    expect(room.voiceFloor).toBe('santa');
    expect(room.snapshot().santa?.delivery).toBe('voice');
  });

  it('늦게 도착한 오디오는 seq·turn 확인 후 버린다 (TTS 없음: 자막만으로 진행)', () => {
    const rec = recordingOutput();
    const { room, host } = setup({ output: rec.output });
    const welcome = room.snapshot().santa!;
    expect(room.sendSantaAudio(welcome.seq, 'https://x/welcome.mp3')).toBe(true);
    expect(rec.broadcasts.at(-1)).toEqual({
      event: 'santa:audio',
      args: [{ seq: welcome.seq, turn: 0, url: 'https://x/welcome.mp3' }],
    });

    vi.advanceTimersByTime(60_000);
    room.hostCommand(host, { type: 'start_round' });
    const before = rec.broadcasts.length;
    expect(room.sendSantaAudio(welcome.seq, 'https://x/late.mp3')).toBe(false);
    expect(rec.broadcasts.length).toBe(before);
  });

  it('TTS 없이 자막과 읽기 시간 어림만으로 한 회차가 마무리까지 진행된다', () => {
    const { room, host, id } = setup();
    vi.advanceTimersByTime(60_000);
    room.hostCommand(host, { type: 'start_round' });
    room.acceptCall(id, 1);
    vi.advanceTimersByTime(30_000);
    expect(room.startSpeech(id, 1).ok).toBe(true);
    room.endSpeech(id, 1);
    vi.advanceTimersByTime(60_000);
    expect(room.phase).toBe('finale');
    expect(room.snapshot().santa?.intent).toBe('closing');
    expect(room.voiceFloor).toBeNull();
  });
});
