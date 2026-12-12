# AI 비서실 대시보드 (Public · GitHub Pages)

피클 AI · 메타 뮤즈와 한 화면에서 대화하는 정적 웹 대시보드입니다.
빌드 도구 없이 `index.html` + `app.js` + `styles.css` + `config.js` 만으로 동작합니다.

- 대시보드 주소: `https://kim006z.github.io/ai-office-web/`
- 서버: 별도 저장소 `ai-office-relay` (Render Free $0/month)

## 화면

| 탭 | 내용 |
| --- | --- |
| **비서실 지시** | 대상(메타 뮤즈/피클 AI) 선택 → 1회 질문 → 25초 폴링. 답변이 화면에 뜨면 즉시 `ack` 를 호출해 확인 처리합니다. |
| **에이전트 채팅방** | 28초마다 `/api/agent-chat/feed` 동기화. 말풍선 대화, 회의 배지, '정리·되돌리기'(화면에서만 동작). |

## 말풍선 규칙

- **나**: 오른쪽 노란 말풍선 `#FEE500`
- **피클AI**: 왼쪽 민트 아바타 · 이름표 · 말풍선
- **메타 뮤즈**: 왼쪽 연보라 아바타 · 이름표 · 말풍선
- 1턴 머리말(`[자동 회의 n/m] 주제:`)은 떼고 **주제 원문만** 노란 말풍선으로 표시
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지
  `🤝 회의 2/4 · 피클AI에게 전달 중` (펼치기 없이 간결하게)

## 설정 — `config.js`

```js
window.AIO_CONFIG = {
  GOOGLE_CLIENT_ID: "<Google OAuth 웹 클라이언트 ID>",
  RELAY_BASE_URL: "https://<Render 서비스>.onrender.com",
  DEV_MODE: false
};
```

- `GOOGLE_CLIENT_ID` 는 Render 의 `GOOGLE_CLIENT_ID` 와 **같은 값**이어야 합니다.
- Google Cloud Console → API 및 서비스 → 사용자 인증 정보 → OAuth 클라이언트 ID(웹 애플리케이션)
  → **승인된 JavaScript 원본**에 `https://kim006z.github.io` 와 `http://localhost:8000` 을 추가하세요.
- 비밀값(공용 키·세션 시크릿)은 이 저장소에 절대 넣지 않습니다. 세션 토큰은 `sessionStorage` 에만 보관하고,
  API 가 `401` 을 주면 곧바로 로그아웃 화면으로 돌아갑니다.

## 입력창

- `💬 1회 질문` / `🤝 자동 회의` 토글
- 회의를 켜면 `4턴` / `6턴` / `8턴` 알약(기본 4턴)이 뜨고 고른 값이 `meeting_turns` 로 전송됩니다.
- 선택은 `sessionStorage` 에 저장되고 안내 문구·placeholder 가 턴 수에 맞춰 바뀝니다.
- 메시지마다 `회의 n/N` 배지, 상태줄에는 '다음 답변을 기다려요' 가 표시됩니다.

## 로컬 확인

```bash
python3 -m http.server 8000
# http://localhost:8000
```

레이아웃만 볼 때는 `config.js` 의 `DEV_MODE` 를 잠시 `true` 로 두면 샘플 데이터로 화면이 뜹니다
(서버 통신 없음, 배포 시에는 `false`).

## GitHub Pages

저장소 Settings → Pages → Source: `Deploy from a branch` → Branch `main` / `(root)`.
`.nojekyll` 파일이 있어 정적 파일이 그대로 배포됩니다.
