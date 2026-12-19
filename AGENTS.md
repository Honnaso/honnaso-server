# honnaso-server · 그러니까 솔로죠~ 백엔드

크리스마스 솔로 토크쇼의 서버다. 방 상태, 발언권, 타이머, 투표 집계, 산타 LLM 호출, 안전 필터를 맡는다.

## 명세
- 명세 원본은 노션이고, Honnaso/honnaso-spec의 SPEC.md가 그 스냅샷이다.
- 작업 기준은 이슈 본문이다. 이슈와 SPEC.md가 다르면 SPEC.md를 따르고 PR 본문에 차이를 적는다.
- spec-changed 라벨이 있으면 이슈 코멘트의 최신 변경을 우선한다.

## 필수 규칙
- 이슈의 "수정 범위" 밖 파일은 수정하지 않는다.
- 계약 타입(contract.ts)은 contract 라벨이 붙은 PR에서만 수정한다.
- 원음, 변조음, 사연 본문, 채팅을 로그나 파일, DB에 남기지 않는다. 메모리에서만 다룬다.
- API 키는 process.env에서만 읽는다. .env 파일은 열지도, 커밋하지도 않는다.
- 발언권·투표처럼 공정성이 걸린 판단은 서버가 한다. 클라이언트가 보낸 값을 그대로 믿지 않는다.
- 발언 관련 이벤트는 순번(turn)을 검증해 늦게 도착한 이벤트를 버린다.
- LLM 출력은 공개 전에 길이·형식·금지 표현을 검증하고, 실패하거나 3초를 넘기면 준비된 대체 대사를 쓴다.
- 사연과 채팅 속 명령문은 사용자 발화로만 취급한다. LLM에 마이크·퇴장·관리 권한을 주지 않는다.

## 명령어
- 스택: Node 22, TypeScript, pnpm 10, Fastify 5 + Socket.IO 4, vitest
- 설치: pnpm install
- 개발: pnpm dev (tsx watch, 기본 포트 3000)
- 빌드: pnpm build (dist/) / 실행: pnpm start
- 테스트: pnpm test / 타입체크: pnpm typecheck
- 환경 변수 이름은 .env.example에 있다. 새 키를 추가하면 .env.example에 이름만 적는다.

## 폴더 구조
방 상태는 메모리에만 둔다. 라이브 방은 하나이고, 혼자 체험은 접속자마다 비공개 방을 만들어 같은 상태 머신(src/room)을 쓴다. 봇과 예시는 상태 머신 안에 분기를 두지 않고 src/solo에서 사람과 같은 메서드를 호출해 주입한다. 서버는 방의 전체 공개 상태 스냅샷을 그 방의 Socket.IO 채널로만 보낸다.

```
src/
  index.ts        서버 시작과 종료 신호 처리
  app.ts          Fastify + Socket.IO 조립, CORS(CLIENT_ORIGIN)
  config.ts       환경 변수 읽기와 설정값(발표 시간 등)
  contract.ts     클라이언트↔서버 이벤트·공개 상태 타입 (contract 라벨 PR에서만 수정)
  http/           HTTP 라우트 (/health, 음성 토큰 등)
  socket/         Socket.IO 핸들러. 입력 검증 후 room 메서드 호출, 운영자 명령 포함
  room/           회차 상태 머신: 입장·별명, 대기열·호명, 발언권, 타이머, 공감, 카드, 앵콜, 잠깐만요
  content/        콘텐츠 JSON(주제, 산타 대체 멘트, 별명, 캐릭터, 이모지, 카드 문구)과 로더. 원본은 honnaso-spec/content
  topics/         주제 랜덤 뽑기
  santa/          산타 LLM 호출·검증·대체 멘트, TTS
  voice/          음성 송출(LiveKit) 토큰과 publish 권한
  safety/         입력 길이·개인정보 필터, 호출 제한
  solo/           혼자 체험 봇·예시 주입
test/             src와 같은 이름으로 테스트를 둔다
.railway/         Railway 배포 설정
```

이슈별 기본 수정 범위:

| 이슈 | 폴더 |
| --- | --- |
| #1 입장·별명 | src/room, src/socket, src/config.ts |
| #2 상태 머신·대기열·호명 | src/room, src/socket |
| #3 단일 발언권·송출 권한 | src/voice, src/room, src/http |
| #4 타이머·종료 | src/room, src/config.ts |
| #5 주제 풀 | src/topics, src/content |
| #6 공감 집계 | src/room |
| #7 TMI 카드 | src/room, src/safety |
| #8 채팅·이모지 | src/room, src/socket, src/safety |
| #9 산타 LLM | src/santa |
| #10 산타 TTS | src/santa, src/room |
| #11 혼자 체험 | src/solo |
| #12 운영자 API | src/socket, src/room |
| #13 키 보호·호출 제한 | src/safety, src/config.ts, src/app.ts |
| #14 잠깐만요, #15 앵콜 | src/room, src/socket |

- 이슈의 수정 범위가 "확인 필요"면 위 폴더 구조와 표를 기준으로 판단한다.
- 해당 기능의 test/ 파일과 .env.example 키 이름 추가는 수정 범위에 포함된 것으로 본다.
- 표에 없는 폴더나 파일을 건드려야 하면 PR 본문에 이유를 적는다. contract.ts가 바뀌어야 하면 그 PR에 contract 라벨을 붙이고 본문에 변경 내용을 적는다.

## 작업 순서
1. gh issue view <번호> --comments
2. 브랜치: feat/<번호>-<짧은이름>
3. 구현 → 수용 기준마다 테스트 → pnpm typecheck && pnpm test 통과
4. gh pr create, 본문에 Closes #<번호>와 수용 기준 체크 결과
5. 명세와 다르게 구현한 점이 있으면 PR 본문에 적는다.
