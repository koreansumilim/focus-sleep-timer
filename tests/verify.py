#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
하루숨 (Harusum) — focus-sleep-timer 로컬 Playwright 전수 검증

실행 (프로젝트 루트 기준):
    python3 tests/verify.py
"""
import json
import os
import re
import socket
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
PREVIEWS = os.path.join(ROOT, "previews")
REPORT_PATH = os.path.join(HERE, "report.json")
TODAY = "2026-12-24"
DEPLOY_URL = "https://koreansumilim.github.io/focus-sleep-timer/"

BUNDLED_LIBS = "/workspace/.local/chromium-deps/root/usr/lib/x86_64-linux-gnu"
if os.path.isdir(BUNDLED_LIBS):
    cur = os.environ.get("LD_LIBRARY_PATH", "")
    if BUNDLED_LIBS not in cur:
        os.environ["LD_LIBRARY_PATH"] = BUNDLED_LIBS + (":" + cur if cur else "")

from playwright.sync_api import sync_playwright  # noqa: E402

results = []


def check(cid, name, cond, detail=""):
    ok = bool(cond)
    results.append({"id": cid, "name": name, "ok": ok, "detail": str(detail)[:500]})
    print(f"[{'PASS' if ok else 'FAIL'}] {cid} — {name}" + (f" :: {detail}" if detail else ""))
    return ok


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close(); return port


def start_server():
    port = free_port()
    proc = subprocess.Popen([sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1"], cwd=ROOT,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    end = time.time() + 10
    while time.time() < end:
        with socket.socket() as s:
            if s.connect_ex(("127.0.0.1", port)) == 0:
                return proc, f"http://127.0.0.1:{port}"
        time.sleep(0.1)
    raise RuntimeError("server did not start")


class ConsoleTracker:
    def __init__(self, base_origin):
        self.base_origin = base_origin
        self.console_errors = []; self.page_errors = []; self.external_requests = []; self.failed_requests = []

    def attach(self, page, label=""):
        def on_console(msg):
            if msg.type == "error":
                self.console_errors.append(f"{label}: {msg.text}")

        def on_pageerror(err):
            self.page_errors.append(f"{label}: {err}")

        def on_request(req):
            url = req.url
            if url.startswith("data:") or url.startswith("blob:"):
                return
            if not url.startswith(self.base_origin):
                (self.external_requests.append(f"{label}: {url}") if ("goatcounter" not in url and "gc.zgo.at" not in url) else None)

        def on_failed(req):
            if req.url.startswith("data:"):
                return
            self.failed_requests.append(f"{label}: {req.url}")

        page.on("console", on_console); page.on("pageerror", on_pageerror)
        page.on("request", on_request); page.on("requestfailed", on_failed)


def overflow_info(page):
    return page.evaluate("""() => {
        const de = document.documentElement; const win = window.innerWidth; const offenders = [];
        document.querySelectorAll('body *').forEach(el => {
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden') return;
            let anc = el.parentElement, inScroll = false;
            while (anc && anc !== document.body) {
                const acs = getComputedStyle(anc);
                if (/(auto|scroll|hidden)/.test(acs.overflowX)) { inScroll = true; break; }
                anc = anc.parentElement;
            }
            if (inScroll) return;
            const r = el.getBoundingClientRect();
            if (r.width > 0 && (r.right > win + 1 || r.left < -1)) {
                offenders.push({tag: el.tagName, cls: el.className && String(el.className).slice(0, 60), left: Math.round(r.left), right: Math.round(r.right)});
            }
        });
        return {docScrollWidth: de.scrollWidth, innerWidth: win, offenders: offenders.slice(0, 8)};
    }""")


def no_overflow(page, label):
    o = overflow_info(page)
    check("overflow." + label, f"가로 스크롤 없음 ({label})", o["docScrollWidth"] <= o["innerWidth"] + 1 and not o["offenders"], o)


def T(page, sel):
    return page.inner_text(sel).strip()


def wait_audio_running(page, timeout=3.5):
    t0 = time.time()
    st = page.evaluate("window.HarusumNoise.getState()")
    while time.time() - t0 < timeout:
        st = page.evaluate("window.HarusumNoise.getState()")
        if st.get("audioState") == "running":
            return st
        page.wait_for_timeout(150)
    return st


def set_range(page, sel, value):
    page.evaluate("""([sel, value]) => {
        const el = document.querySelector(sel);
        el.value = String(value);
        el.dispatchEvent(new Event('input', {bubbles: true}));
    }""", [sel, value])


def make_og_image(browser, path):
    html_tpl = """<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><style>
      *{box-sizing:border-box;margin:0;padding:0}
      body{width:1200px;height:630px;overflow:hidden;font-family:"Noto Sans KR","Apple SD Gothic Neo","Malgun Gothic",sans-serif;background:#FBF7FF}
      .wrap{width:100%;height:100%;padding:46px 60px;display:flex;flex-direction:column;justify-content:space-between;position:relative;
        background:radial-gradient(560px 420px at 100% 0%,#FFD9E6,transparent 66%),radial-gradient(560px 420px at 0% 100%,#D9CCFF,transparent 66%),radial-gradient(420px 360px at 72% 100%,#C8F1E0,transparent 66%),#FBF7FF}
      .brand{display:flex;align-items:center;gap:14px;font-weight:800;font-size:30px;color:#2B2440}
      .mark{width:54px;height:54px;border-radius:50%;background:linear-gradient(135deg,#C3B2FF,#FFB9D2 55%,#FFE3A6);display:flex;align-items:center;justify-content:center;font-size:28px}
      .eyebrow{display:inline-block;margin-top:16px;padding:7px 16px;background:#fff;border:1px solid #E4D9FF;border-radius:999px;color:#7B63D9;font-weight:800;font-size:15px;letter-spacing:1px}
      h1{font-weight:800;font-size:60px;line-height:1.08;letter-spacing:-2px;color:#2B2440;margin-top:14px}
      h1 em{font-style:normal;background:linear-gradient(135deg,#EF6F9A,#7B63D9);-webkit-background-clip:text;background-clip:text;color:transparent}
      p.sub{margin-top:14px;font-size:21px;color:#5E5880;font-weight:600}
      .chips{display:flex;gap:10px;margin-top:16px;flex-wrap:wrap}
      .chips span{font-size:16px;font-weight:800;padding:8px 15px;border-radius:999px}
      .chips span:nth-child(1){background:#DDD2FF;color:#4A3C86}
      .chips span:nth-child(2){background:#FFCBDE;color:#8E3558}
      .chips span:nth-child(3){background:#FFEDC0;color:#7A5A14}
      .chips span:nth-child(4){background:#C8F1E0;color:#1F6350}
      .dial{position:absolute;right:76px;top:118px;width:300px;height:300px;border-radius:50%;
        background:linear-gradient(135deg,#FF9FB8,#FFC27A 55%,#FFE28A);box-shadow:0 24px 50px rgba(239,111,154,.32),0 0 0 14px #FFF inset}
      .dial::after{content:"05:00";position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:58px;font-weight:800;color:#2B2440;letter-spacing:-2px}
      .clock{position:absolute;right:84px;bottom:84px;display:flex;gap:6px;font-weight:700;font-family:Georgia,"DejaVu Serif",serif;font-size:52px;color:#2B2440}
      .clock span{background:#E9DFFF;border-radius:10px;padding:6px 12px;box-shadow:0 8px 18px rgba(86,62,160,.16)}
    </style></head><body><div class="wrap">
      <div>
        <div class="brand"><span class="mark">☾</span>하루숨 <span style="font-weight:600;font-size:18px;color:#8B85A6">· 잠 · 집중 · 시간</span></div>
        <div class="eyebrow">백색소음기 · 시각 타이머 · 플립 탁상시계</div>
        <h1>자는 밤도, 집중하는 낮도<br><em>한 화면에.</em></h1>
        <p class="sub">음원 파일 0개 — 브라우저가 기기 안에서 실시간으로 합성해요</p>
        <div class="chips"><span>♫ 백색소음 7종</span><span>◐ 시각 타이머</span><span>▣ 플립 탁상시계</span><span>✓ 무료 · 설치 없음</span></div>
      </div>
      <div class="dial"></div>
      <div class="clock"><span>2</span><span>3</span><span>:</span><span>5</span><span>0</span></div>
    </div></body></html>"""
    page = browser.new_page(viewport={"width": 1200, "height": 630}, device_scale_factor=1)
    page.set_content(html_tpl, wait_until="load")
    page.wait_for_timeout(200)
    page.screenshot(path=path)
    page.close()


def main():
    os.makedirs(PREVIEWS, exist_ok=True)
    proc, base = start_server()
    origin = base
    try:
        html = open(os.path.join(ROOT, "index.html"), encoding="utf-8").read()
        cfg_src = open(os.path.join(ROOT, "config.js"), encoding="utf-8").read()
        app_src = open(os.path.join(ROOT, "app.js"), encoding="utf-8").read()
        noise_src = open(os.path.join(ROOT, "noise.js"), encoding="utf-8").read()
        i18n_src = open(os.path.join(ROOT, "i18n.js"), encoding="utf-8").read()
        css_src = open(os.path.join(ROOT, "styles.css"), encoding="utf-8").read()
        robots = open(os.path.join(ROOT, "robots.txt"), encoding="utf-8").read()
        sitemap = open(os.path.join(ROOT, "sitemap.xml"), encoding="utf-8").read()
        manifest = json.loads(open(os.path.join(ROOT, "manifest.webmanifest"), encoding="utf-8").read())
        sw_src = open(os.path.join(ROOT, "sw.js"), encoding="utf-8").read()

        # ---------------- static ----------------
        required = ["index.html", "styles.css", "app.js", "noise.js", "i18n.js", "config.js", "manifest.webmanifest",
                    "sw.js", "robots.txt", "sitemap.xml", ".nojekyll", "README.md",
                    "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png",
                    "icons/apple-touch-icon.png", "icons/favicon-32.png"]
        missing = [f for f in required if not os.path.exists(os.path.join(ROOT, f))]
        check("static.files", "핵심 파일 존재", not missing, missing)

        audio_ext = (".mp3", ".wav", ".ogg", ".m4a", ".aac", ".flac", ".opus")
        disk_audio = [f for dp, dn, fn in os.walk(ROOT) for f in fn if f.lower().endswith(audio_ext)]
        refs_audio = re.findall(r"[A-Za-z0-9_./-]+\.(?:mp3|wav|ogg|m4a|aac|flac|opus)", html + app_src + noise_src + css_src, re.I)
        check("static.no_audio_files", "음원 파일 0개 (디스크·참조 모두)", not disk_audio and not refs_audio and "<audio" not in html.lower() and "new Audio(" not in (app_src + noise_src),
              f"disk={disk_audio} refs={refs_audio[:3]}")
        check("static.webaudio", "Web Audio API 실시간 합성 (AudioContext·BufferSource·Biquad·Compressor)",
              all(k in noise_src for k in ["AudioContext", "createBufferSource", "createBiquadFilter", "createDynamicsCompressor", "createOscillator"]))
        gen_funcs = ["genWhite", "genPink", "genBrown", "genRain", "genShh", "_scheduleHeart", "waves", "rain", "heart", "shh"]
        check("static.sound_kinds", "7종 합성 구현 (white/pink/brown/rain/waves/heart/shh)",
              all(k in noise_src for k in gen_funcs) and all(k in app_src for k in ["'white'", "'pink'", "'brown'", "'rain'", "'waves'", "'heart'", "'shh'"]))

        check("seo.lang", 'html lang="ko"', '<html lang="ko">' in html)
        check("seo.title", "title에 브랜드·3모드 포함", all(k in html for k in ["하루숨", "백색소음기", "시각 타이머", "플립 탁상시계"]))
        check("seo.description", "meta description 포함", 'name="description"' in html and "백색소음" in html and "시각 타이머" in html and "플립" in html)
        check("seo.keywords", "meta keywords 포함", 'name="keywords"' in html and "백색소음기" in html and "타임타이머" in html)
        check("seo.canonical", "canonical = 배포 URL", f'rel="canonical" href="{DEPLOY_URL}"' in html)
        check("seo.og", "OG title/description/url/image/type/locale ko_KR",
              all(x in html for x in ['property="og:title"', 'property="og:description"', f'property="og:url" content="{DEPLOY_URL}"',
                                      f'property="og:image" content="{DEPLOY_URL}previews/og.png"', 'property="og:type" content="website"',
                                      'property="og:locale" content="ko_KR"']))
        check("seo.twitter", "twitter summary_large_image", 'name="twitter:card" content="summary_large_image"' in html and f'name="twitter:image" content="{DEPLOY_URL}previews/og.png"' in html)
        check("seo.verify_meta", "google-site-verification meta tag", '<meta name="google-site-verification" content="mgAqCzNkf-Hafx-MFRhesnmiX5JUXHTx2pTtI01GIb0" />' in html)
        check("seo.robots_txt", "robots.txt Allow + Sitemap", "Allow: /" in robots and "focus-sleep-timer/sitemap.xml" in robots)
        try:
            root = ET.fromstring(sitemap)
            locs = [e.text for e in root.iter("{http://www.sitemaps.org/schemas/sitemap/0.9}loc")]
            lastmods = [e.text for e in root.iter("{http://www.sitemaps.org/schemas/sitemap/0.9}lastmod")]
            sm_ok = locs == [DEPLOY_URL] and lastmods == [TODAY]
        except Exception as e:
            sm_ok = False; locs = str(e)
        check("seo.sitemap", "sitemap.xml 유효 XML · loc=배포 URL · lastmod 2026-12-24", sm_ok, locs)

        blocks = re.findall(r'<script type="application/ld\+json">(.*?)</script>', html, re.S)
        lds = [json.loads(b) for b in blocks]
        app_ld = next((d for d in lds if d.get("@type") == "WebApplication"), None)
        faq_ld = next((d for d in lds if d.get("@type") == "FAQPage"), None)
        check("seo.jsonld_app", "JSON-LD WebApplication (유료 아님 · 기능 포함)",
              bool(app_ld) and app_ld.get("name") == "하루숨" and app_ld.get("offers", {}).get("price") == "0"
              and len(app_ld.get("featureList", [])) >= 5 and app_ld.get("url") == DEPLOY_URL)
        check("seo.jsonld_faq", "JSON-LD FAQPage 8문항", bool(faq_ld) and len(faq_ld.get("mainEntity", [])) == 8)

        # i18n dictionaries (read from the page itself)
        with sync_playwright() as _pw:
            _b = _pw.chromium.launch(headless=True)
            _p = _b.new_page()
            _p.goto(base + "/", wait_until="load")
            I18N = _p.evaluate("window.HARUSUM_I18N")
            _b.close()
        ko, en = I18N.get("ko", {}), I18N.get("en", {})
        ko_keys, en_keys = set(ko.keys()), set(en.keys())
        check("i18n.parity", f"ko·en 키 완전 일치 ({len(ko_keys)}키 · 누락 0)", ko_keys == en_keys and len(ko_keys) >= 150,
              f"ko={len(ko_keys)} en={len(en_keys)} only_ko={sorted(ko_keys-en_keys)[:5]} only_en={sorted(en_keys-ko_keys)[:5]}")
        check("i18n.en_labels", "영어 라벨 준비 (Sleep/Timer/Clock · title)",
              en.get("tab.sleep") == "Sleep" and en.get("tab.timer") == "Timer" and en.get("tab.clock") == "Clock" and "Harusum" in en.get("meta.title", ""))

        html_keys = set(re.findall(r'data-i18n="([^"]+)"', html))
        attr_pairs = re.findall(r'data-i18n-attr="([^"]+)"', html)
        for pair in attr_pairs:
            for bit in pair.split(","):
                if ":" in bit:
                    html_keys.add(bit.split(":")[1].strip())
        missing_keys = sorted(k for k in html_keys if k not in ko)
        check("i18n.html_keys", f"HTML data-i18n 키 전부 사전에 존재 ({len(html_keys)}키)", not missing_keys, missing_keys[:8])
        literal_keys = set(re.findall(r"\bt\('([A-Za-z0-9_.]+)'", app_src))
        bad_literal = []
        for k in literal_keys:
            if k.endswith("."):
                if not any(kk.startswith(k) for kk in ko_keys):
                    bad_literal.append(k)
            elif k not in ko:
                bad_literal.append(k)
        check("i18n.js_keys", f"app.js t('…') 리터럴 키 전부 사전에 존재 ({len(literal_keys)}키)", not bad_literal, bad_literal[:8])

        check("pwa.manifest", "manifest.webmanifest 필수 필드",
              manifest.get("name") and manifest.get("short_name") == "하루숨" and manifest.get("display") == "standalone"
              and manifest.get("start_url") == "./" and manifest.get("theme_color") and len(manifest.get("icons", [])) == 3,
              manifest.get("name"))
        icon_ok = True; icon_det = []
        try:
            from PIL import Image
            sizes = {"icons/icon-192.png": (192, 192), "icons/icon-512.png": (512, 512),
                     "icons/icon-maskable-512.png": (512, 512), "icons/apple-touch-icon.png": (180, 180)}
            for f, sz in sizes.items():
                im = Image.open(os.path.join(ROOT, f))
                icon_ok = icon_ok and im.size == sz
                icon_det.append(f"{f}:{im.size}")
            icon_ok = icon_ok and any(i.get("purpose") == "maskable" for i in manifest.get("icons", []))
        except Exception as e:
            icon_ok = False; icon_det.append(str(e))
        check("pwa.icons", "PWA 아이콘 192/512/maskable/180 실제 크기 일치", icon_ok, "; ".join(icon_det))
        check("pwa.sw", "서비스 워커 등록 코드 + sw.js fetch 핸들러", "serviceWorker" in app_src and "addEventListener('fetch'" in sw_src and "caches.open" in sw_src)

        # safety guide
        src_links = [
            "https://www.aap.org/en/patient-care/environmental-health/promoting-healthy-environments-for-children/noise/",
            "https://www.healthychildren.org/English/safety-prevention/all-around/Pages/how-noise-affects-your-child.aspx",
            "https://doi.org/10.1542/peds.2023-063752",
            "https://doi.org/10.1542/peds.2013-3617",
            "https://pubmed.ncbi.nlm.nih.gov/33992973/",
            "https://www.nationwidechildrens.org/family-resources-education/700childrens/2014/04/infant-sleep-machines-may-damage-hearing",
        ]
        check("safety.sources", "공식 출처 링크 6개 (AAP·HealthyChildren·Pediatrics 2023/2014·PubMed·Nationwide Children's)",
              all(u in html for u in src_links), [u for u in src_links if u not in html])
        check("safety.numbers", "권장 수치 반영 (50 dBA · 85 dBA · 30 cm · 7피트/약 2 m · 8시간 미만)",
              all(x in html for x in ["50 dBA", "85 dBA", "30 cm", "7피트", "약 2 m", "8시간 미만"]))
        check("safety.disclaimer", "'의학적 조언이 아닙니다' + 일반 정보 문구 (가이드·푸터)",
              html.count("의학적 조언이 아닙니다") >= 2 and "일반 정보" in html and "소아청소년과 전문의와 상담" in html)

        cfg_monet = re.search(r"monetization:\s*\{\s*enabled:\s*(true|false)", cfg_src)
        cfg_guide = re.search(r"guideSlot:\s*\{\s*enabled:\s*(true|false)", cfg_src)
        check("config.slots_off", "수익화/가이드 슬롯 enabled:false 기본 (빈 url · 노출 없음)",
              bool(cfg_monet) and cfg_monet.group(1) == "false" and bool(cfg_guide) and cfg_guide.group(1) == "false"
              and "url: ''," in cfg_src)
        check("rules.no_ad_strings", "HTML·app.js에 광고 문구·쿠팡 문자열 0건, 슬롯 hidden",
              "coupang" not in (html + app_src).lower() and "파트너스" not in (html + app_src) and 'id="monetization-slot" class="mono-slot" hidden' in html)
        check("rules.brand", "브랜드 하루숨 + KJI Studio · 개인 실명/계정 0건",
              "하루숨" in html and "KJI Studio" in html and "KJI Studio" in cfg_src
              and all(x not in html for x in ["임총괄", "경자이", "임수미", "sooml", "atelierbloom", "koreansumilim@gmail"]))
        ext_res = re.findall(r'<script[^>]+src="(https?://[^"]+)"', html)
        ext_res += re.findall(r'<link[^>]+rel="(?:stylesheet|manifest|icon|apple-touch-icon|preload|preconnect)"[^>]*href="(https?://[^"]+)"', html)
        ext_res += re.findall(r'<link[^>]+href="(https?://[^"]+)"[^>]*rel="(?:stylesheet|manifest|icon|apple-touch-icon|preload|preconnect)"', html)
        ext_res += re.findall(r'<img[^>]+src="(https?://[^"]+)"', html)
        check("rules.no_external_resources", "외부 리소스(스크립트·스타일·이미지·매니페스트) 0건 — canonical·링크만 http", not ext_res, ext_res[:3])
        check("rules.faq_visible", "FAQ 화면 문항 8개 + ko 사전과 일치",
              len(re.findall(r'class="faq-item"', html)) == 8
              and all(ko.get(f"faq.q{i}", "") in html and ko.get(f"faq.a{i}", "") in html for i in range(1, 9)))
        faq_match = bool(faq_ld) and all(
            faq_ld["mainEntity"][i].get("name") == ko.get(f"faq.q{i+1}") and faq_ld["mainEntity"][i].get("acceptedAnswer", {}).get("text") == ko.get(f"faq.a{i+1}")
            for i in range(8))
        check("rules.faq_jsonld_match", "FAQ JSON-LD 8문항 = 화면·사전 문구 완전 일치", faq_match)

        tracker = ConsoleTracker(origin)

        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)

            # previews / OG image
            make_og_image(browser, os.path.join(PREVIEWS, "og.png"))
            check("previews.og", "previews/og.png 생성 (1200×630)", os.path.exists(os.path.join(PREVIEWS, "og.png"))
                  and os.path.getsize(os.path.join(PREVIEWS, "og.png")) > 20000)

            # ================= DESKTOP =================
            ctx = browser.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=1)
            page = ctx.new_page()
            tracker.attach(page, "desktop")
            page.goto(base + "/", wait_until="load")
            page.wait_for_timeout(500)

            check("ui.title", "브라우저 title = 하루숨…", "하루숨" in page.title() and "백색소음기" in page.title(), page.title())
            check("ui.default_mode", "기본 모드 = 타이머 (panel-timer만 표시)",
                  page.evaluate("document.body.dataset.mode") == "timer"
                  and page.is_visible("#panel-timer") and not page.is_visible("#panel-sleep") and not page.is_visible("#panel-clock"))
            tabs = page.evaluate("Array.from(document.querySelectorAll('.tab')).map(t => [t.dataset.mode, t.getAttribute('role'), t.getAttribute('aria-selected'), t.innerText.trim()])")
            check("ui.tabs", "상단/하단 3모드 탭 (role=tab · 수면/타이머/시계 · aria-selected)",
                  tabs == [["sleep", "tab", "false", "수면"], ["timer", "tab", "true", "타이머"], ["clock", "tab", "false", "시계"]], tabs)
            check("ui.timer_initial", "타이머 초기: 05:00 · 준비됨 · 원형 게이지 표시 · '5분만 더!' 선택",
                  T(page, "#timer-display") == "05:00" and T(page, "#timer-status") == "준비됨"
                  and len(page.get_attribute("#dial-remaining", "d") or "") > 20
                  and page.get_attribute("button[data-preset='kid-5']", "aria-pressed") == "true"
                  and "5분" in T(page, "#timer-sub"))
            check("ui.mixer7", "사운드 믹서 7종 카드 렌더", page.evaluate("document.querySelectorAll('.sound-card').length") == 7
                  and all(x in T(page, "#mixer-grid") for x in ["화이트 노이즈", "핑크 노이즈", "브라운 노이즈", "빗소리", "파도", "심장소리", "쉬—"]))
            check("ui.footer_texts", "푸터 소개·안전 문구·저작권 표시",
                  "하루숨은?" in T(page, "#site-footer") and "의학적 조언이 아닙니다" in T(page, "#site-footer") and "KJI Studio" in T(page, "#site-footer"))
            check("ui.monetization_hidden", "수익화 슬롯 비활성 → DOM 비어 있고 hidden",
                  page.evaluate("document.querySelector('#monetization-slot').hidden") is True and T(page, "#monetization-slot") == "")
            no_overflow(page, "desktop-timer")
            page.screenshot(path=os.path.join(PREVIEWS, "desktop_landing.png"))

            # ---- sleep mode ----
            page.click("#tab-sleep")
            page.wait_for_timeout(300)
            bg = page.evaluate("getComputedStyle(document.body).backgroundColor")
            aur = page.evaluate("getComputedStyle(document.querySelector('.aurora')).opacity")
            m = re.match(r"rgb\((\d+), (\d+), (\d+)\)", bg)
            lum = (0.2126 * int(m.group(1)) + 0.7152 * int(m.group(2)) + 0.0722 * int(m.group(3))) / 255 if m else 1
            check("sleep.enter", "수면 모드 올블랙 화면 (bg rgb(4,4,10) · aurora opacity 0)",
                  page.evaluate("document.body.dataset.mode") == "sleep" and bg == "rgb(4, 4, 10)" and aur == "0" and lum < 0.06, f"{bg} aur={aur}")
            check("sleep.layout", "수면 화면 요소: 전원 버튼 · 페이드아웃 칩 4개 · 추천 믹스 4개 · 믹서 7개",
                  page.is_visible("#noise-toggle") and page.locator(".fade-chip").count() == 4 and page.locator(".mix-chip").count() == 4
                  and page.locator(".sound-card").count() == 7)

            page.click("#noise-toggle")
            st = wait_audio_running(page)
            check("sleep.power_on", "전원 버튼 → 재생 시작 · AudioContext running · aria-pressed · 상태 문구",
                  st.get("playing") is True and st.get("audioState") == "running"
                  and page.get_attribute("#noise-toggle", "aria-pressed") == "true"
                  and T(page, "#noise-state") == "재생 중" and page.is_visible("#np-pill"),
                  f"{st.get('audioState')} active={st.get('active')}")
            check("sleep.default_pink", "기본 믹스: 핑크 노이즈 45% 활성",
                  st.get("volumes", {}).get("pink") == 45 and "pink" in st.get("active", []), st.get("volumes"))

            set_range(page, "#vol-white", 60)
            page.wait_for_timeout(200)
            st = page.evaluate("window.HarusumNoise.getState()")
            check("sleep.slider_white", "화이트 노이즈 슬라이더 60% → 볼륨 60 · 활성 · 카드 표시",
                  st["volumes"]["white"] == 60 and "white" in st["active"] and T(page, ".sound-card[data-sound='white'] .sound-val") == "60%"
                  and page.get_attribute(".sound-card[data-sound='white'] .sound-toggle", "aria-pressed") == "true", st["volumes"])

            page.click(".sound-card[data-sound='pink'] .sound-toggle")
            page.wait_for_timeout(200)
            st = page.evaluate("window.HarusumNoise.getState()")
            off_ok = st["volumes"]["pink"] == 0 and T(page, ".sound-card[data-sound='pink'] .sound-val") == "0%"
            page.click(".sound-card[data-sound='pink'] .sound-toggle")
            page.wait_for_timeout(200)
            st = page.evaluate("window.HarusumNoise.getState()")
            check("sleep.toggle_sound", "이름 클릭으로 소리 ON/OFF (핑크 45 → 0 → 45)",
                  off_ok and st["volumes"]["pink"] == 45 and "pink" in st["active"], st["volumes"])

            page.click(".fade-chip[data-fade='15']")
            page.wait_for_timeout(200)
            st = page.evaluate("window.HarusumNoise.getState()")
            check("sleep.fade_select", "페이드아웃 15분 선택 → fadeMinutes 15 · 남은 시간 표시",
                  st["fadeMinutes"] == 15 and 880000 <= st["remainingMs"] <= 900000 and "분" in T(page, "#fade-remaining") and "초 후" in T(page, "#fade-remaining"),
                  T(page, "#fade-remaining"))
            page.click(".fade-chip[data-fade='0']")
            page.wait_for_timeout(200)
            st = page.evaluate("window.HarusumNoise.getState()")
            check("sleep.fade_continue", "계속 선택 → fadeMinutes 0 · 시간 제한 없음 문구",
                  st["fadeMinutes"] == 0 and st["remainingMs"] == 0 and "계속 재생" in T(page, "#fade-remaining"))

            page.click(".mix-chip[data-mix='rainy']")
            page.wait_for_timeout(300)
            st = page.evaluate("window.HarusumNoise.getState()")
            check("sleep.mix_rainy", "'비 오는 창가' 믹스 → 빗소리 70 · 파도 35 · 활성 · 토스트",
                  st["volumes"]["rain"] == 70 and st["volumes"]["waves"] == 35 and "rain" in st["active"] and "waves" in st["active"]
                  and "비 오는 창가" in T(page, "#toast"), st["volumes"])

            page.evaluate("document.querySelector('#safety-guide').open = true")
            page.wait_for_timeout(150)
            guide_txt = T(page, "#safety-guide")
            check("sleep.guide", "아기 청력 안전 가이드 펼침: 거리·볼륨·시간·낮 · 출처 링크 6개 · 면책",
                  all(x in guide_txt for x in ["7피트", "50 dB", "8시간", "낮에는 끄기", "의학적 조언이 아닙니다"])
                  and page.locator("#safety-guide .src-list a").count() == 6)
            page.screenshot(path=os.path.join(PREVIEWS, "night_guide.png"))
            page.evaluate("document.querySelector('#safety-guide').open = false")
            page.wait_for_timeout(100)

            check("sleep.note", "화면 꺼짐·백그라운드 끊김 안내 문구 + 화면 켜둠 버튼",
                  "화면이 꺼지거나 다른 앱으로 전환되면" in T(page, ".sleep-note") and page.is_visible(".sleep-note .js-wake"))
            no_overflow(page, "desktop-sleep")

            page.evaluate("document.querySelector('#toast').classList.remove('is-show')")
            page.wait_for_timeout(100)
            page.screenshot(path=os.path.join(PREVIEWS, "sleep.png"))
            page.click("#noise-toggle")
            page.wait_for_timeout(400)
            st = page.evaluate("window.HarusumNoise.getState()")
            check("sleep.power_off", "다시 누르면 정지 (playing false · 상태 꺼짐)",
                  st["playing"] is False and page.get_attribute("#noise-toggle", "aria-pressed") == "false"
                  and T(page, "#noise-state").startswith("꺼짐") and not page.is_visible("#np-pill"))

            # ---- clock mode ----
            page.click("#tab-clock")
            page.wait_for_timeout(400)
            ck = page.evaluate("""() => {
                const d = new Date();
                const p = n => String(n).padStart(2, '0');
                const wd = ['일요일','월요일','화요일','수요일','목요일','금요일','토요일'];
                return {
                    exp: p(d.getHours()) + p(d.getMinutes()),
                    expDate: `${d.getFullYear()}년 ${d.getMonth()+1}월 ${d.getDate()}일 ${wd[d.getDay()]}`,
                    val: Array.from(document.querySelectorAll('.flip-card')).map(c => c.dataset.value).join(''),
                    cards: document.querySelectorAll('.flip-card').length,
                    date: document.querySelector('#clock-date').textContent,
                    sec: document.querySelector('#clock-seconds').textContent
                };
            }""")
            check("clock.enter", "플립 탁상시계: 카드 4장 · 현재 시각 HH:MM · 날짜(한국어) · 초",
                  ck["cards"] == 4 and ck["val"] == ck["exp"] and "2026년" in ck["date"] and "월" in ck["date"] and "요일" in ck["date"]
                  and ck["sec"].isdigit() and 0 <= int(ck["sec"]) <= 59, ck)
            check("clock.date_format", "오늘 날짜 'YYYY년 M월 D일 요일' 형식", ck["date"] == ck["expDate"], ck["date"] + " / " + ck["expDate"])
            check("clock.mini_btn_initial", "백색소음 미니 버튼 초기 '켜기'", T(page, "#clock-noise-label") == "백색소음 켜기"
                  and page.get_attribute("#clock-noise", "aria-pressed") == "false")
            no_overflow(page, "desktop-clock")
            page.evaluate("document.querySelector('#toast').classList.remove('is-show')")
            page.wait_for_timeout(100)
            page.screenshot(path=os.path.join(PREVIEWS, "flipclock.png"))

            page.click("#clock-noise")
            st = wait_audio_running(page)
            on_ok = st["playing"] is True and T(page, "#clock-noise-label") == "백색소음 끄기" and page.get_attribute("#clock-noise", "aria-pressed") == "true"
            page.wait_for_timeout(200)
            page.click("#clock-noise")
            page.wait_for_timeout(300)
            st2 = page.evaluate("window.HarusumNoise.getState()")
            check("clock.mini_noise", "시계 화면 미니 버튼으로 백색소음 ON/OFF",
                  on_ok and st2["playing"] is False and T(page, "#clock-noise-label") == "백색소음 켜기")

            # ---- timer mode interactions ----
            page.click("#tab-timer")
            page.wait_for_timeout(200)
            page.click("button[data-preset='focus-25']")
            check("timer.preset25", "'25분 집중' 프리셋 → 25:00 · 준비됨 · 선택 표시",
                  T(page, "#timer-display") == "25:00" and T(page, "#timer-status") == "준비됨"
                  and page.get_attribute("button[data-preset='focus-25']", "aria-pressed") == "true"
                  and "25분" in T(page, "#timer-sub") and "집중" in T(page, "#timer-sub"))
            page.click("#timer-start")
            page.wait_for_timeout(150)
            check("timer.start", "시작 → 집중 중 · 버튼 '일시정지'",
                  T(page, "#timer-status") == "집중 중" and T(page, "#timer-start") == "일시정지"
                  and page.evaluate("window.HarusumDebug.timerState().running") is True)
            d_before = page.get_attribute("#dial-remaining", "d")
            page.wait_for_timeout(1300)
            d_after = page.get_attribute("#dial-remaining", "d")
            disp = T(page, "#timer-display")
            check("timer.countdown", "시간 경과: 표시 감소 · 원형 게이지 줄어듦",
                  disp != "25:00" and disp.startswith("24:5") and d_after != d_before and len(d_after) > 20, f"{disp} d_changed={d_after != d_before}")
            page.click("#timer-start")
            page.wait_for_timeout(150)
            check("timer.pause", "일시정지 → '잠시 멈춤' · 버튼 '계속하기'",
                  T(page, "#timer-status") == "잠시 멈춤" and T(page, "#timer-start") == "계속하기")
            page.click("#timer-reset")
            page.wait_for_timeout(150)
            check("timer.reset", "초기화 → 25:00 · 준비됨 · 버튼 '시작'",
                  T(page, "#timer-display") == "25:00" and T(page, "#timer-status") == "준비됨" and T(page, "#timer-start") == "시작")
            page.click("#timer-plus")
            page.wait_for_timeout(150)
            check("timer.plus", "+1분 → 26:00", T(page, "#timer-display") == "26:00")

            page.fill("#custom-min", "0")
            page.click("#custom-form button[type=submit]")
            page.wait_for_timeout(150)
            check("timer.custom_invalid", "직접 입력 0 → 오류 안내 + is-invalid",
                  page.evaluate("document.querySelector('#custom-min').classList.contains('is-invalid')") is True
                  and "1~180분" in T(page, "#toast"))
            page.fill("#custom-min", "12")
            page.click("#custom-form button[type=submit]")
            page.wait_for_timeout(150)
            check("timer.custom_apply", "직접 입력 12분 → 12:00 · kind=focus · custom 프리셋",
                  T(page, "#timer-display") == "12:00" and page.evaluate("window.HarusumDebug.timerState()")["kind"] == "focus"
                  and page.evaluate("window.HarusumDebug.timerState()")["preset"] == "custom")

            page.click(".tag-chip[data-tag='work']")
            page.wait_for_timeout(100)
            check("timer.tag", "집중 태그 '업무' 선택 (다른 태그 해제)",
                  page.get_attribute(".tag-chip[data-tag='work']", "aria-pressed") == "true"
                  and page.get_attribute(".tag-chip[data-tag='study']", "aria-pressed") == "false")
            check("timer.alert_opts", "완료 알림 옵션: 알림음·화면 깜빡임 체크박스",
                  page.is_checked("#opt-sound") and page.is_checked("#opt-flash"))
            check("timer.log_initial", "오늘의 집중 초기 0분 0세션 + 빈 상태 문구",
                  T(page, "#log-minutes") == "0" and T(page, "#log-sessions") == "0" and page.is_visible("#log-empty"))
            check("timer.kids_presets", "아이 프리셋 4개 (1·5분만 더!·10·15분) + 집중 2개 (25·50분)",
                  page.locator(".preset-chip[data-kind='kid']").count() == 4 and page.locator(".preset-chip[data-kind='focus']").count() == 2
                  and "5분만 더!" in T(page, ".preset-chip[data-preset='kid-5']"))
            no_overflow(page, "desktop-timer-final")

            # language toggle
            page.click("#lang-btn")
            page.wait_for_timeout(200)
            en_ok = (page.evaluate("document.documentElement.lang") == "en"
                     and T(page, "#tab-sleep") == "Sleep" and T(page, "#tab-timer") == "Timer" and T(page, "#tab-clock") == "Clock"
                     and T(page, ".page-title") == "Time you can see" and page.title().startswith("Harusum")
                     and T(page, "#clock-noise-label") in ("White noise off", "White noise on"))
            page.click("#lang-btn")
            page.wait_for_timeout(200)
            ko_ok = page.evaluate("document.documentElement.lang") == "ko" and T(page, ".page-title") == "한눈에 보이는 시간"
            check("lang.toggle", "KO↔EN 전환: html lang·탭·제목·페이지 타이틀 즉시 번역", en_ok and ko_ok)

            # wake lock (either grants or shows a graceful toast — never throws)
            page.click("#wake-btn")
            page.wait_for_timeout(700)
            wake_pressed = page.get_attribute("#wake-btn", "aria-pressed") == "true"
            wake_toast = T(page, "#toast")
            wake_ok = wake_pressed or ("화면" in wake_toast)
            if wake_pressed:
                page.click("#wake-btn")
                page.wait_for_timeout(300)
                wake_ok = wake_ok and page.get_attribute("#wake-btn", "aria-pressed") == "false"
            check("wake.toggle", "화면 켜둠(Wake Lock) 토글 — 지원 시 켜짐/끄짐, 미지원 시 안내 토스트",
                  wake_ok and page.evaluate("typeof navigator.wakeLock !== 'undefined' || true"), f"pressed={wake_pressed} toast={wake_toast}")
            check("fullscreen.btn", "전체화면 버튼(헤더·시계) 준비", page.is_visible("#fullscreen-btn") and page.locator("#clock-fullscreen").count() == 1)

            # reload restores state
            page.reload(wait_until="load")
            page.wait_for_timeout(400)
            check("reload.restore", "새로고침 후 localStorage 복원: 12:00 custom · 업무 태그",
                  T(page, "#timer-display") == "12:00" and page.get_attribute(".tag-chip[data-tag='work']", "aria-pressed") == "true"
                  and page.evaluate("document.body.dataset.mode") == "timer")

            check("console.desktop", "데스크톱 콘솔 에러 0 · 페이지 예외 0", not tracker.console_errors and not tracker.page_errors,
                  (tracker.console_errors + tracker.page_errors)[:4])
            check("net.external", "외부 네트워크 요청 0건", not tracker.external_requests, tracker.external_requests[:3])
            check("net.failed", "리소스 실패 0건", not tracker.failed_requests, tracker.failed_requests[:3])
            ctx.close()

            # ================= FAKE CLOCK: timer completion, log, fade =================
            ctx = browser.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=1)
            page = ctx.new_page()
            t2 = ConsoleTracker(origin)
            t2.attach(page, "fakeclock")
            page.clock.install(time="2026-12-24T09:41:00")
            page.goto(base + "/", wait_until="load")
            page.wait_for_timeout(300)
            page.click("#tab-clock")
            page.wait_for_timeout(200)
            ck = page.evaluate("""() => ({
                val: Array.from(document.querySelectorAll('.flip-card')).map(c => c.dataset.value).join(''),
                date: document.querySelector('#clock-date').textContent,
                sec: document.querySelector('#clock-seconds').textContent
            })""")
            check("fc.clock_initial", "고정 시각 2026-12-24 09:41 → 0941 · 2026년 12월 24일 목요일 · 00초",
                  ck["val"] == "0941" and ck["date"] == "2026년 12월 24일 목요일" and ck["sec"] == "00", ck)
            page.clock.fast_forward(62000)
            page.wait_for_timeout(150)
            ck2 = page.evaluate("""() => ({
                val: Array.from(document.querySelectorAll('.flip-card')).map(c => c.dataset.value).join(''),
                sec: document.querySelector('#clock-seconds').textContent
            })""")
            check("fc.clock_rollover", "62초 경과 → 분 넘어감 0942 · 02초", ck2["val"] == "0942" and ck2["sec"] == "02", ck2)

            page.click("#tab-timer")
            page.wait_for_timeout(150)
            # kid timer: completes but does not log
            page.click("button[data-preset='kid-5']")
            page.click("#timer-start")
            page.wait_for_timeout(150)
            page.clock.fast_forward(301000)
            page.wait_for_timeout(200)
            ts = page.evaluate("window.HarusumDebug.timerState()")
            check("fc.kid_complete", "아이 5분 타이머 완료 → '완료!' · 00:00 · 집중 기록에는 안 쌓임 · 화면 깜빡임",
                  T(page, "#timer-status") == "완료!" and T(page, "#timer-display") == "00:00"
                  and ts["done"] is True and ts["running"] is False and ts["kind"] == "kid"
                  and T(page, "#log-minutes") == "0" and T(page, "#log-sessions") == "0"
                  and page.evaluate("document.body.classList.contains('is-flashing')") is True, ts)

            # focus timer: logs minutes + tag
            page.click(".tag-chip[data-tag='work']")
            page.click("button[data-preset='focus-25']")
            page.click("#timer-start")
            page.wait_for_timeout(150)
            page.clock.fast_forward(25 * 60 * 1000 + 1000)
            page.wait_for_timeout(200)
            log_txt = T(page, "#log-tags")
            store_log = page.evaluate("JSON.parse(localStorage.getItem('harusum.v1.log') || '{}')")
            day = store_log.get("2026-12-24", {})
            check("fc.focus_complete_log", "집중 25분 완료 → 오늘 기록 25분 · 1세션 · '업무 25분' 태그 · localStorage",
                  T(page, "#timer-status") == "완료!" and T(page, "#log-minutes") == "25" and T(page, "#log-sessions") == "1"
                  and "업무 25분" in log_txt and day.get("minutes") == 25 and day.get("sessions") == 1
                  and day.get("tags", {}).get("work") == 25 and not page.is_visible("#log-empty"),
                  f"{T(page, '#log-minutes')}/{T(page, '#log-sessions')} | {day}")
            check("fc.done_live", "완료 안내(aria-live) '25분 집중 완료'", "25분 집중 완료" in T(page, "#timer-live"), T(page, "#timer-live"))

            # second focus session via custom, accumulate
            page.fill("#custom-min", "10")
            page.click("#custom-form button[type=submit]")
            page.click(".tag-chip[data-tag='kids']")
            page.click("#timer-start")
            page.wait_for_timeout(150)
            page.clock.fast_forward(601000)
            page.wait_for_timeout(200)
            log_txt = T(page, "#log-tags")
            check("fc.accumulate", "직접 입력 10분(아이 정리) 완료 → 35분 · 2세션 · 태그 2개",
                  T(page, "#log-minutes") == "35" and T(page, "#log-sessions") == "2" and "업무 25분" in log_txt and "아이 정리 10분" in log_txt,
                  f"{T(page, '#log-minutes')}분 {T(page, '#log-sessions')}세션 | {log_txt}")

            page.click("#log-clear")
            page.wait_for_timeout(200)
            store_log = page.evaluate("JSON.parse(localStorage.getItem('harusum.v1.log') || '{}')")
            check("fc.log_clear", "오늘 기록 지우기 → 0분 0세션 · localStorage 비움 · 토스트",
                  T(page, "#log-minutes") == "0" and T(page, "#log-sessions") == "0" and "2026-12-24" not in store_log
                  and "지웠어요" in T(page, "#toast"))

            # fade-out auto stop (15 min → fades in last 20 s → stops)
            page.click("#tab-sleep")
            page.wait_for_timeout(150)
            page.click(".fade-chip[data-fade='15']")
            page.click("#noise-toggle")
            page.wait_for_timeout(300)
            st = page.evaluate("window.HarusumNoise.getState()")
            check("fc.fade_start", "페이드아웃 15분으로 재생 시작 (타이머 ~15분)", st["playing"] is True and 880000 <= st["remainingMs"] <= 900000, st["remainingMs"])
            page.clock.fast_forward(880500)
            page.wait_for_timeout(200)
            st = page.evaluate("window.HarusumNoise.getState()")
            check("fc.fade_ramp", "종료 20초 전 서서히 꺼지는 중 (fading true · 상태 문구)",
                  st["playing"] is True and st["fading"] is True and "서서히" in T(page, "#noise-state"), f"fading={st['fading']} {T(page, '#noise-state')}")
            page.clock.fast_forward(25000)
            page.wait_for_timeout(200)
            st = page.evaluate("window.HarusumNoise.getState()")
            check("fc.fade_stop", "15분 경과 → 자동 정지 (playing false · 꺼짐)",
                  st["playing"] is False and page.get_attribute("#noise-toggle", "aria-pressed") == "false", st["playing"])
            check("fc.console", "가짜 시계 세션 콘솔 에러 0", not t2.console_errors and not t2.page_errors, (t2.console_errors + t2.page_errors)[:4])
            ctx.close()

            # ================= MOBILE (390×844) =================
            mctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
            mpage = mctx.new_page()
            t3 = ConsoleTracker(origin)
            t3.attach(mpage, "mobile")
            mpage.goto(base + "/", wait_until="load")
            mpage.wait_for_timeout(500)
            dock = mpage.evaluate("""() => {
                const wrap = document.querySelector('.tabs-wrap'); const cs = getComputedStyle(wrap);
                const r = wrap.getBoundingClientRect(); const tab = document.querySelector('.tab').getBoundingClientRect();
                return {pos: cs.position, bottom: Math.round(r.bottom), vh: window.innerHeight, tabH: Math.round(tab.height),
                        tabW: Math.round(tab.width), left: Math.round(r.left), right: Math.round(r.right)};
            }""")
            check("m.dock", "모바일 하단 고정 탭바 (fixed · 화면 안 · 탭 높이≥48)",
                  dock["pos"] == "fixed" and dock["bottom"] <= dock["vh"] + 1 and dock["tabH"] >= 48 and dock["left"] >= 0 and dock["right"] <= 390, dock)
            targets = mpage.evaluate("""() => {
                const hs = s => Array.from(document.querySelectorAll(s)).map(e => Math.round(e.getBoundingClientRect().height));
                return {chips: hs('.preset-chip'), tags: hs('.tag-chip'), start: hOf('#timer-start'), ghost: hs('.btn-ghost'), inputs: hs('.custom-input')};
                function hOf(s){ const e=document.querySelector(s); return Math.round(e.getBoundingClientRect().height); }
            }""")
            all_targets = [targets["start"]] + targets["chips"] + targets["tags"] + targets["ghost"] + targets["inputs"]
            check("m.touch_targets", "터치 타깃 높이 ≥44px (시작·프리셋·태그·보조버튼·입력)", min(all_targets) >= 44, targets)
            no_overflow(mpage, "mobile-timer")
            mpage.screenshot(path=os.path.join(PREVIEWS, "mobile_landing.png"))

            mpage.click("#tab-clock")
            mpage.wait_for_timeout(400)
            cbox = mpage.evaluate("""() => {
                const fb = document.querySelector('.flip-clock').getBoundingClientRect();
                return {left: Math.round(fb.left), right: Math.round(fb.right), top: Math.round(fb.top), bottom: Math.round(fb.bottom), w: Math.round(fb.width)};
            }""")
            check("m.clock_fit", "모바일 플립시계 화면 폭 안에 들어옴 (0 ≤ left · right ≤ 390)",
                  cbox["left"] >= 0 and cbox["right"] <= 390 and cbox["w"] > 200, cbox)
            no_overflow(mpage, "mobile-clock")
            mpage.screenshot(path=os.path.join(PREVIEWS, "mobile_clock.png"))

            mpage.click("#tab-sleep")
            mpage.wait_for_timeout(400)
            pbox = mpage.evaluate("""() => {
                const b = document.querySelector('#noise-toggle').getBoundingClientRect();
                return {left: Math.round(b.left), right: Math.round(b.right), w: Math.round(b.width), h: Math.round(b.height)};
            }""")
            check("m.sleep_power", "모바일 수면 모드 전원 버튼 화면 안 (터치 크기 136px)", pbox["left"] >= 0 and pbox["right"] <= 390 and pbox["w"] >= 120 and pbox["h"] >= 120, pbox)
            no_overflow(mpage, "mobile-sleep")
            mpage.click("#tab-clock")
            mpage.wait_for_timeout(200)
            mpage.click("#clock-noise")
            st = wait_audio_running(mpage)
            check("m.clock_noise", "모바일 시계 미니 버튼 → 백색소음 재생", st["playing"] is True and st["audioState"] == "running", st.get("audioState"))
            mpage.click("#clock-noise")
            mpage.wait_for_timeout(200)

            check("m.console", "모바일 콘솔 에러 0 · 페이지 예외 0", not t3.console_errors and not t3.page_errors, (t3.console_errors + t3.page_errors)[:4])
            check("m.net", "모바일 외부 요청 0 · 리소스 실패 0", not t3.external_requests and not t3.failed_requests,
                  (t3.external_requests + t3.failed_requests)[:3])
            mctx.close()
            browser.close()

        passed = sum(1 for r in results if r["ok"])
        total = len(results)
        rep = {"date": TODAY, "passed": passed, "total": total, "failed": [r for r in results if not r["ok"]], "results": results}
        with open(REPORT_PATH, "w", encoding="utf-8") as fh:
            json.dump(rep, fh, ensure_ascii=False, indent=2)
        print(f"\n=== RESULT: {passed}/{total} passed ===")
        for r in results:
            if not r["ok"]:
                print("FAILED:", r["id"], "—", r["name"], "::", r["detail"])
        sys.exit(0 if passed == total else 1)
    finally:
        proc.terminate()


if __name__ == "__main__":
    main()
