# 집중 금고 (Focus Deposit)

가상 보증금으로 집중 시간을 약속하고, 친구와 실시간으로 함께 집중하며 손실을 복구하는 Cloudflare Workers 웹앱입니다.

- **라이브 서비스:** https://focus-deposit.agfvrd.workers.dev/
- **기획 문서:** `IDEA.md`, `MVP.md`, `PRD.md`

## 주요 기능
- **화이트 클레이모르피즘 UI:** 밝은 화이트 배경과 입체 클레이 타이머·카드·버튼 디자인, 빠른 프리셋(`25분/50분/90분`) 지원
- **가상 보증금 & 손실 복구:** 30초 일반 이탈 유예, 세션당 1회 3분 긴급 예외권, 중도 종료 비례 차감, 추가 집중 시 `R/5` 속도로 실시간 복구
- **Cloudflare 실시간 친구 스터디룸:** Durable Objects + SQLite + WebSocket Hibernation API 기반 초저지연 동기화
  - 방 만들기 / 6자리 코드 입장 / 초대 링크(`?room=CODE`) 자동 입장
  - 입장 시 닉네임 및 아바타 클레이 컬러 설정
  - 친구 타이머, 예치액, 화면 이탈 상태, 실시간 활동 피드, 1탭 응원/찌르기

## 로컬 실행 및 배포
```bash
npm install
npm run dev      # 로컬 Cloudflare Workers + Durable Object 실행
npm run deploy   # Cloudflare Workers 프로덕션 배포
```
