/* ==========================================================================
   하루숨 (Harusum) — config.js
   --------------------------------------------------------------------------
   One file to edit. No build step: GitHub Pages serves these files as-is.

   1) siteUrl        — canonical · og:url · share links
   2) monetization   — OPTIONAL info-card slot at the bottom of the timer page.
                       Off by default (enabled: false). While it is off the
                       page renders nothing at all — no ad-looking blocks.
   3) guideSlot      — OPTIONAL extension-guide card (same rules: off by
                       default). Use it when a paid or partner guide exists.
   ========================================================================== */
window.HARUSUM_CONFIG = {
  siteName: '하루숨',
  siteNameEn: 'Harusum',
  publisher: 'KJI Studio',
  siteUrl: 'https://koreansumilim.github.io/focus-sleep-timer/',
  updated: '2026-12-24',

  /* ------------------------------------------------------------------------
     OPTIONAL monetization slot (off by default).
     Example when you have a Coupang Partners link:
       enabled: true,
       url: 'https://link.coupang.com/a/xxxxxxx',
       title: '아이 방에 하나쯤 — 수면등·무선 백색소음기 고르는 법',
       description: '볼륨 조절이 세밀한 제품, 타이머가 있는 제품을 기준으로 골라봤어요.',
       ctaLabel: '고르는 법 보기',
       disclosure: '이 링크는 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 받을 수 있어요.'
     Keep the card calm and editorial — no popups, no blinking, no ads above
     the fold. When enabled is false nothing is inserted into the DOM.
     ------------------------------------------------------------------------ */
  monetization: {
    enabled: false,
    tag: '정보',
    title: '',
    description: '',
    ctaLabel: '',
    url: '',
    disclosure: '',
    rel: 'noopener sponsored'
  },

  /* OPTIONAL guide / product extension slot (off by default). */
  guideSlot: {
    enabled: false,
    tag: '가이드',
    title: '',
    description: '',
    ctaLabel: '',
    url: '',
    disclosure: '',
    rel: 'noopener sponsored'
  }
};
