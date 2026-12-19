import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VoiceToken } from '../src/contract.js';
import { content } from '../src/content/index.js';
import { RoomRegistry } from '../src/room/registry.js';
import type { Room } from '../src/room/room.js';
import { LIVEKIT_ROOM, LiveKitVoice, type LiveKitApi } from '../src/voice/livekit.js';
import { connectClient, startApp } from './helpers.js';

const LK = { url: 'wss://honnaso.livekit.cloud', apiKey: 'test-key', apiSecret: 'test-secret-0123456789abcdef0123456789' };

type Permission = { canSubscribe: boolean; canPublish: boolean; canPublishData: boolean };

function fakeApi(overrides: Partial<LiveKitApi> = {}) {
  const calls: string[] = [];
  const api = {
    updateParticipant: vi.fn(async (_room: string, identity: string, options: { permission: Permission }) => {
      calls.push(`update ${identity} publish=${options.permission.canPublish}`);
    }),
    removeParticipant: vi.fn(async (_room: string, identity: string) => {
      calls.push(`remove ${identity}`);
    }),
    ...overrides,
  };
  return { api, calls };
}

/** JWT 본문 (서명 검증 없이 권한만 본다) */
function claims(token: string) {
  return JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as {
    sub: string;
    video: { room: string; roomJoin: boolean; canPublish: boolean; canPublishData: boolean; canSubscribe: boolean };
  };
}

function setup(api: LiveKitApi) {
  const sent: { to: string; token: VoiceToken }[] = [];
  const logs: string[] = [];
  const voice = new LiveKitVoice({ config: LK, api, send: (to, token) => sent.push({ to, token }), log: (m) => logs.push(m) });
  const rooms = new RoomRegistry({ content, roomCode: 'XMAS', voice });
  const room = rooms.live;
  const h = room.join({ connectionId: 'host', isHost: true });
  if (!h.ok) throw new Error();
  return { rooms, room, voice, sent, logs, host: h.data.participantId };
}

function joinAndStart(room: Room, host: string, n = 2) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = room.join({ connectionId: `c${i}` });
    if (!r.ok) throw new Error();
    ids.push(r.data.participantId);
  }
  room.hostCommand(host, { type: 'start_round' });
  const speaker = room.stage!.speakerId;
  expect(room.startSpeech(speaker, room.turn).ok).toBe(true);
  return { ids, speaker };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('#3 LiveKit 토큰과 송출 권한', () => {
  it('입장·재접속 때 본인에게만 듣기 전용 토큰을 보낸다', async () => {
    const { api, calls } = fakeApi();
    const { room, voice, sent } = setup(api);
    const a = room.join({ connectionId: 'a' });
    if (!a.ok) throw new Error();
    const id = a.data.participantId;
    await voice.settled();

    const mine = sent.filter((s) => s.to === id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.token).toMatchObject({ url: LK.url, canPublish: false, turn: 0 });
    expect(claims(mine[0]!.token.token)).toMatchObject({
      sub: id,
      video: { room: LIVEKIT_ROOM, roomJoin: true, canSubscribe: true, canPublish: false, canPublishData: false },
    });

    room.disconnect(id, 'a');
    room.join({ connectionId: 'a2', sessionToken: a.data.sessionToken });
    await voice.settled();
    expect(sent.filter((s) => s.to === id)).toHaveLength(2);
    expect(calls).toEqual([]);
  });

  it('발표 시작 때 그 사람만 canPublish true로 바꾸고 발행 토큰을 보낸다', async () => {
    const { api, calls } = fakeApi();
    const { room, voice, sent, host } = setup(api);
    const { speaker } = joinAndStart(room, host);
    await voice.settled();

    expect(calls).toEqual([`update ${speaker} publish=true`]);
    expect(api.updateParticipant).toHaveBeenCalledWith(LIVEKIT_ROOM, speaker, {
      permission: { canSubscribe: true, canPublish: true, canPublishData: false },
    });
    const last = sent.at(-1)!;
    expect(last.to).toBe(speaker);
    expect(last.token).toMatchObject({ canPublish: true, turn: 1 });
    expect(claims(last.token.token).video).toMatchObject({ canPublish: true, canPublishData: false });
  });

  it.each([
    ['종료', (r: Room, s: string) => r.endSpeech(s, r.turn)],
    ['시간 초과', () => vi.advanceTimersByTime(5 * 60_000)],
    ['끊김', (r: Room, s: string) => r.disconnect(s, r.member(s)!.connectionId!)],
    ['강제 음소거', (r: Room, _s: string, host: string) => r.hostCommand(host, { type: 'force_mute', turn: r.turn })],
  ] as const)('%s 때 canPublish false로 회수한다', async (_name, end) => {
    const { api, calls } = fakeApi();
    const { room, voice, sent, host } = setup(api);
    const { speaker } = joinAndStart(room, host);
    end(room, speaker, host);
    await voice.settled();

    expect(calls).toEqual([`update ${speaker} publish=true`, `update ${speaker} publish=false`]);
    // 손에 남은 발행 토큰은 듣기 전용으로 바뀐다
    expect(sent.at(-1)).toMatchObject({ to: speaker, token: { canPublish: false } });
  });

  it('회수에 실패하면 removeParticipant로 내보내고, 회차는 계속 진행된다', async () => {
    const { api, calls } = fakeApi({
      updateParticipant: vi.fn(async (_r: string, identity: string, o: { permission: Permission }) => {
        if (!o.permission.canPublish) throw new Error('twirp error');
        calls.push(`update ${identity} publish=true`);
      }),
    });
    const { room, voice, logs, host } = setup(api);
    const { speaker } = joinAndStart(room, host);
    room.endSpeech(speaker, room.turn);
    expect(room.phase).toBe('empathy');
    await voice.settled();

    expect(calls).toEqual([`update ${speaker} publish=true`, `remove ${speaker}`]);
    expect(api.removeParticipant).toHaveBeenCalledWith(LIVEKIT_ROOM, speaker, { revokeTokenTs: expect.any(BigInt) });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('실패');
  });

  it('LiveKit이 모두 실패해도 회차는 멈추지 않고, 실패는 한 줄씩만 남는다', async () => {
    const fail = async () => {
      throw new Error('down');
    };
    const { api } = fakeApi({ updateParticipant: vi.fn(fail), removeParticipant: vi.fn(fail) });
    const { room, voice, logs, sent, host } = setup(api);
    const { speaker } = joinAndStart(room, host);
    expect(room.voiceFloor).toBe('speaker');
    room.endSpeech(speaker, room.turn);
    vi.advanceTimersByTime(10_000);
    expect(room.phase).toBe('calling');
    await voice.settled();
    expect(logs.length).toBeGreaterThanOrEqual(2);
    for (const line of logs) expect(line).toContain('실패');
    // 부여 실패여도 발표자는 발행 토큰으로 접속할 수 있다
    expect(sent.some((s) => s.to === speaker && s.token.canPublish)).toBe(true);
  });

  it('회수가 끝난 뒤에만 다음 발표자에게 권한을 준다', async () => {
    let release: () => void = () => {};
    const { api, calls } = fakeApi({
      updateParticipant: vi.fn(async (_r: string, identity: string, o: { permission: Permission }) => {
        if (!o.permission.canPublish) await new Promise<void>((resolve) => (release = resolve));
        calls.push(`update ${identity} publish=${o.permission.canPublish}`);
      }),
    });
    const { room, voice, host } = setup(api);
    const { speaker: first } = joinAndStart(room, host);
    room.hostCommand(host, { type: 'next', turn: room.turn });
    const second = room.stage!.speakerId;
    expect(room.startSpeech(second, room.turn).ok).toBe(true);

    await vi.waitFor(() => expect(calls).toEqual([`update ${first} publish=true`]));
    await Promise.resolve();
    expect(calls).toEqual([`update ${first} publish=true`]);
    release();
    await voice.settled();
    expect(calls).toEqual([
      `update ${first} publish=true`,
      `update ${first} publish=false`,
      `update ${second} publish=true`,
    ]);
  });

  it('혼자 체험 방은 LiveKit을 한 번도 부르지 않는다', async () => {
    const { api, calls } = fakeApi();
    const { rooms, voice, sent } = setup(api);
    const solo = rooms.openSolo('s1');
    const r = solo.join({ connectionId: 's1' });
    if (!r.ok) throw new Error();
    solo.startRound();
    solo.startSpeech(solo.stage!.speakerId, solo.turn);
    solo.endSpeech(solo.stage!.speakerId, solo.turn);
    await voice.settled();
    expect(calls).toEqual([]);
    expect(sent.filter((s) => s.to === r.data.participantId)).toEqual([]);
  });

  it('로그에 토큰·시크릿이 남지 않는다', async () => {
    const fail = async () => {
      throw new Error(`boom ${LK.apiSecret}`);
    };
    const { api } = fakeApi({ updateParticipant: vi.fn(fail), removeParticipant: vi.fn(fail) });
    const { room, voice, logs, sent, host } = setup(api);
    const { speaker } = joinAndStart(room, host);
    room.endSpeech(speaker, room.turn);
    await voice.settled();
    const all = logs.join('\n');
    expect(all).not.toContain(LK.apiSecret);
    expect(all).not.toContain(LK.apiKey);
    for (const s of sent) expect(all).not.toContain(s.token.token);
  });
});

describe('#3 앱 연결', () => {
  beforeEach(() => vi.useRealTimers());

  it('키가 있으면 "LiveKit: 켜짐", 라이브 입장 시 본인에게 voice:token이 오고 로그에 비밀 값이 없다', async () => {
    const lines: string[] = [];
    const { api } = fakeApi();
    const app = await startApp(
      { livekit: LK, logLevel: 'info' },
      { livekitApi: api, logStream: { write: (l) => lines.push(l) } },
    );
    const user = await connectClient(app.url);
    try {
      const token = new Promise<VoiceToken>((resolve) => user.once('voice:token', resolve));
      const joined = await user.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS' });
      expect(joined.ok).toBe(true);
      const t = await token;
      expect(t).toMatchObject({ url: LK.url, canPublish: false, turn: 0 });
      expect(JSON.stringify(joined)).not.toContain(t.token);

      const log = lines.join('\n');
      expect(log).toContain('LiveKit: 켜짐');
      expect(log).not.toContain(LK.apiSecret);
      expect(log).not.toContain(t.token);
    } finally {
      user.close();
      await app.http.close();
    }
  });

  it('키가 없으면 "LiveKit: 꺼짐"이고 voice:token을 보내지 않는다', async () => {
    const lines: string[] = [];
    const app = await startApp({ logLevel: 'info' }, { logStream: { write: (l) => lines.push(l) } });
    const user = await connectClient(app.url);
    try {
      let got = false;
      user.on('voice:token', () => (got = true));
      await user.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS' });
      await new Promise((r) => setTimeout(r, 100));
      expect(got).toBe(false);
      expect(lines.join('\n')).toContain('LiveKit: 꺼짐');
    } finally {
      user.close();
      await app.http.close();
    }
  });
});

describe('#26 현재 순번 토큰', () => {
  it('호명되면 그 사람에게 새 turn이 찍힌 듣기 전용 토큰이 온다', async () => {
    const { api } = fakeApi();
    const { room, voice, sent, host } = setup(api);
    for (let i = 0; i < 2; i++) room.join({ connectionId: `c${i}` });
    room.hostCommand(host, { type: 'start_round' });
    const called = room.stage!.speakerId;
    await voice.settled();
    expect(sent.at(-1)).toMatchObject({ to: called, token: { canPublish: false, turn: 1 } });
  });

  it('발언권이 바뀌면 이전 발표자의 토큰도 현재 turn으로 바뀌고, 새 발표자는 현재 turn 발행 토큰을 받는다', async () => {
    const { api } = fakeApi();
    const { room, voice, sent, host } = setup(api);
    const { speaker: first } = joinAndStart(room, host, 3);
    room.hostCommand(host, { type: 'next', turn: 1 });
    const second = room.stage!.speakerId;
    room.startSpeech(second, 2);
    await voice.settled();
    expect(sent.filter((s) => s.to === first).at(-1)!.token).toMatchObject({ canPublish: false, turn: 2 });
    expect(sent.filter((s) => s.to === second).at(-1)!.token).toMatchObject({ canPublish: true, turn: 2 });
  });

  it('재접속하면 현재 turn 토큰이 오고, 발표 중인 본인이면 발행 토큰이다', async () => {
    const { api } = fakeApi();
    const { room, voice, sent, host } = setup(api);
    const { speaker } = joinAndStart(room, host, 2);
    const audience = room.members().find((m) => !m.isHost && m.id !== speaker)!;
    room.disconnect(audience.id, audience.connectionId!);
    room.join({ connectionId: 'back', sessionToken: audience.sessionToken });
    // 이전 연결이 살아 있는 채로 발표자가 새 연결로 들어온 경우
    room.join({ connectionId: 'speaker-2', sessionToken: room.member(speaker)!.sessionToken });
    await voice.settled();
    expect(sent.filter((s) => s.to === audience.id).at(-1)!.token).toMatchObject({ canPublish: false, turn: 1 });
    expect(sent.filter((s) => s.to === speaker).at(-1)!.token).toMatchObject({ canPublish: true, turn: 1 });
  });

  it('LiveKit identity는 PublicParticipant.id와 같다', async () => {
    const { api, calls } = fakeApi();
    const { room, voice, sent, host } = setup(api);
    const { speaker } = joinAndStart(room, host, 3);
    await voice.settled();
    const ids = new Set(room.snapshot().participants.map((p) => p.id));
    for (const s of sent) {
      expect(claims(s.token.token).sub).toBe(s.to);
      expect(ids.has(s.to)).toBe(true);
    }
    expect(calls).toEqual([`update ${speaker} publish=true`]);
    expect(ids.has(speaker)).toBe(true);
  });
});

describe('#26 소켓 연결 종료와 토큰 전달', () => {
  it('voice:token은 본인 소켓에만 가고, 발표자 소켓이 끊기면 발행 권한을 회수한다', async () => {
    vi.useRealTimers();
    const { api, calls } = fakeApi();
    const app = await startApp({ livekit: LK }, { livekitApi: api });
    const room = app.rooms.live;
    room.settings.santaMsPerChar = 0;
    room.settings.santaMinMs = 0;
    const host = await connectClient(app.url);
    const a = await connectClient(app.url);
    const b = await connectClient(app.url);
    const got = new Map<string, VoiceToken[]>();
    for (const [name, c] of [['host', host], ['a', a], ['b', b]] as const) {
      got.set(name, []);
      c.on('voice:token', (t) => got.get(name)!.push(t));
    }
    try {
      await host.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS', operatorKey: 'santa-key' });
      const ja = await a.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS' });
      const jb = await b.emitWithAck('room:join', { mode: 'live', roomCode: 'XMAS' });
      if (!ja.ok || !jb.ok) throw new Error();
      await host.emitWithAck('host:command', { type: 'start_round' });
      const speaker = room.stage!.speakerId;
      const [speakerSocket, speakerName] = speaker === ja.data.participantId ? [a, 'a'] : [b, 'b'];
      const otherName = speakerName === 'a' ? 'b' : 'a';
      expect((await speakerSocket.emitWithAck('speech:start', { turn: room.turn })).ok).toBe(true);
      await vi.waitFor(() => expect(got.get(speakerName)!.some((t) => t.canPublish)).toBe(true));

      // 발행 토큰은 발표자 소켓에만
      expect(got.get(otherName)!.every((t) => !t.canPublish)).toBe(true);
      expect(got.get('host')!.every((t) => !t.canPublish)).toBe(true);
      for (const t of got.get(otherName)!) expect(claims(t.token).sub).not.toBe(speaker);

      speakerSocket.close();
      await vi.waitFor(() => expect(calls).toContain(`update ${speaker} publish=false`));
      expect(room.floorHolder).toBeNull();
    } finally {
      host.close();
      a.close();
      b.close();
      await app.http.close();
    }
  });
});
