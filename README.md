# 하루숨 (Harusum) — 백색소음기 · 시각 타이머 · 플립 탁상시계

무료 정적 웹툴. `https://koreansumilim.github.io/focus-sleep-timer/`

- **수면 모드** — Web Audio API 실시간 합성 7종(화이트·핑크·브라운·빗소리·파도·심장소리·쉬) + 개별 볼륨 믹서 + 자동 페이드아웃(15/30/60분·계속) + 아기 청력 안전 가이드(공식 출처)
- **시각 타이머** — SVG 원형 게이지가 색과 함께 줄어드는 Time Timer 스타일. 아이 "5분만 더!" 프리셋 · 집중 25/50분 · 직접 입력 · 완료 알림음/화면 깜빡임 · 오늘의 집중 기록(localStorage)
- **플립 탁상시계** — 큰 플립시계 + 날짜 + 초 + 백색소음 ON/OFF 미니 버튼
- **공통** — `i18n.js`(ko 기본 · en), PWA manifest + `sw.js`, Wake Lock, 전체화면, 수익화 슬롯(`config.js`, `enabled: false` 기본)
- 음원 파일 0개, 서버 0개, 외부 요청 0개

## 파일

| 파일 | 역할 |
|---|---|
| `index.html` | 3모드 마크업 · SEO · JSON-LD(WebApplication, FAQPage) |
| `styles.css` | 파스텔 데스크/수면 UI |
| `app.js` | 모드 전환 · 타이머 · 플립시계 · 집중 기록 · Wake Lock |
| `noise.js` | Web Audio 합성 엔진 + 타이머 알림음 |
| `i18n.js` | 한국어/영어 텍스트 사전 |
| `config.js` | 사이트 URL · (꺼져 있는) 수익화/가이드 슬롯 |
| `manifest.webmanifest`, `sw.js`, `icons/` | PWA |
| `tests/verify.py` | 로컬 Playwright 전수 검증 (`python3 tests/verify.py`) |

## 청력 안전 출처

- AAP, *Noise Exposure* (2024-01-11) — https://www.aap.org/en/patient-care/environmental-health/promoting-healthy-environments-for-children/noise/
- HealthyChildren.org (AAP), *How Noise Affects Children* (2023-10-20)
- Balk SJ et al. *Pediatrics* 2023;152(5):e2023063752 — doi:10.1542/peds.2023-063752 (기기 사용 8시간 미만)
- Hugh SC et al. *Pediatrics* 2014;133(4):677–681 — doi:10.1542/peds.2013-3617 (신생아실 권장 50 dBA, 최대 볼륨 30 cm에서 전 제품 초과, 3종 85 dBA 초과)
- Hong SK et al. 2021, PMID 33992973 (침대 밖 최소 30 cm)
- Nationwide Children's Hospital, *Infant Sleep Machines May Damage Hearing*

> 일반 정보이며 의학적 조언이 아닙니다.
