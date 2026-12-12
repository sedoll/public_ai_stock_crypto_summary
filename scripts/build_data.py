# 뉴스 사이트에 쓸 시장 지표, 텔레그램 AI 요약, 분야별 뉴스를 모아 JSON으로 저장합니다.
"""사용법: python scripts/build_data.py --out public

- 시장 지표: 네이버 증권(예비: Yahoo Finance), CoinGecko, Upbit, alternative.me(공포·탐욕 지수)
- AI 요약: 봇이 발행하는 텔레그램 공개 채널(t.me/s/...) 미리보기 페이지
- 분야별 뉴스: 연합뉴스 RSS(실패 시 Google 뉴스 RSS)
- GEMINI_API_KEY 환경 변수가 있으면 분야별 뉴스를 AI로 한 번 더 요약합니다.
외부 패키지 없이 표준 라이브러리만 사용합니다.
"""
import argparse
import hashlib
import html
import json
import os
import re
import unicodedata
import sys
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import Counter
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

KST = timezone(timedelta(hours=9))
UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)
TELEGRAM_CHANNEL = os.getenv("TELEGRAM_CHANNEL", "ai_stock_crypto_summary_news")
TELEGRAM_PAGES = int(os.getenv("TELEGRAM_PAGES", "6"))
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "").strip() or "gemma-4-31b-it"
GEMINI_API_HOST = "https://generativelanguage.googleapis.com/v1beta"
AI_REFRESH_HOURS = float(os.getenv("AI_REFRESH_HOURS", "3"))
ARCHIVE_DAYS = int(os.getenv("ARCHIVE_DAYS", "60"))

CATEGORIES = [
    {"id": "stock", "name": "주식", "emoji": "📈"},
    {"id": "crypto", "name": "코인", "emoji": "🪙"},
    {"id": "economy", "name": "경제", "emoji": "💹"},
    {"id": "domestic", "name": "국내 이슈", "emoji": "🇰🇷"},
    {"id": "politics_kr", "name": "국내 정치", "emoji": "🏛️"},
    {"id": "politics_world", "name": "국제 정치", "emoji": "🌍"},
]

MARKET_SYMBOLS = [
    # (id, 이름, 네이버 증권 경로, Yahoo 심볼(예비), 그룹, 단위)
    ("kospi", "코스피", "m:index/KOSPI", "^KS11", "index", ""),
    ("kosdaq", "코스닥", "m:index/KOSDAQ", "^KQ11", "index", ""),
    ("sp500", "S&P 500", "w:index/.INX", "^GSPC", "index", ""),
    ("nasdaq", "나스닥", "w:index/.IXIC", "^IXIC", "index", ""),
    ("dow", "다우존스", "w:index/.DJI", "^DJI", "index", ""),
    ("nikkei", "닛케이 225", "w:index/.N225", "^N225", "index", ""),
    ("usdkrw", "원/달러", "w:marketindex/exchange/FX_USDKRW", "KRW=X", "macro", "원"),
    ("us10y", "미 국채 10년", "w:marketindex/bond/US10YT=RR", "^TNX", "macro", "%"),
    ("vix", "VIX 변동성", "w:index/.VIX", "^VIX", "macro", ""),
    ("gold", "금 (온스)", "w:marketindex/metals/GCcv1", "GC=F", "macro", "$"),
    ("wti", "WTI 유가", "w:marketindex/energy/CLcv1", "CL=F", "macro", "$"),
    ("dxy", "달러 인덱스", "w:marketindex/exchange/.DXY", "DX-Y.NYB", "macro", ""),
]

COINS = [
    ("bitcoin", "비트코인", "BTC", "KRW-BTC"),
    ("ethereum", "이더리움", "ETH", "KRW-ETH"),
    ("ripple", "리플", "XRP", "KRW-XRP"),
    ("solana", "솔라나", "SOL", "KRW-SOL"),
    ("dogecoin", "도지코인", "DOGE", "KRW-DOGE"),
]

NEWS_FEEDS = {
    "economy": [
        "https://www.yna.co.kr/rss/economy.xml",
        "https://www.yna.co.kr/rss/market.xml",
        "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=ko&gl=KR&ceid=KR:ko",
    ],
    "domestic": [
        "https://www.yna.co.kr/rss/society.xml",
        "https://news.google.com/rss/headlines/section/topic/NATION?hl=ko&gl=KR&ceid=KR:ko",
    ],
    "politics_kr": [
        "https://www.yna.co.kr/rss/politics.xml",
        "https://news.google.com/rss/search?q=%EA%B5%AD%ED%9A%8C+OR+%EB%8C%80%ED%86%B5%EB%A0%B9%EC%8B%A4+OR+%EC%97%AC%EC%95%BC+when:1d&hl=ko&gl=KR&ceid=KR:ko",
    ],
    "politics_world": [
        "https://www.yna.co.kr/rss/international.xml",
        "https://news.google.com/rss/headlines/section/topic/WORLD?hl=ko&gl=KR&ceid=KR:ko",
    ],
    "stock": [
        "https://www.yna.co.kr/rss/market.xml",
    ],
    "crypto": [
        "https://news.google.com/rss/search?q=%EB%B9%84%ED%8A%B8%EC%BD%94%EC%9D%B8+OR+%EA%B0%80%EC%83%81%EC%9E%90%EC%82%B0+when:1d&hl=ko&gl=KR&ceid=KR:ko",
    ],
}

STOPWORDS = set(
    """
    속보 단독 종합 사진 영상 포토 오늘 내일 어제 이번 지난 관련 위해 대한 통해
    올해 내년 기자 뉴스 연합뉴스 경우 이후 전망 발표 진행 확인 가능 예정 등 및
    것 수 더 또 중 첫 개 명 건 만 억 조 원 달러 등의 위한 있는 없는 했다 한다
    """.split()
)
PARTICLES = (
    "에서는", "으로는", "에게서", "까지는", "에서", "으로", "에게", "까지", "부터",
    "보다", "처럼", "마저", "조차", "이나", "이란", "라는", "에는", "와의", "과의",
    "은", "는", "이", "가", "을", "를", "의", "에", "도", "로", "와", "과", "만", "서",
)


def log(*args):
    """진행 상황을 표준 오류로 출력합니다."""
    print(*args, file=sys.stderr, flush=True)


def http_get(url, timeout=25, accept=None):
    """URL을 GET 요청해 본문 문자열을 돌려줍니다."""
    headers = {"User-Agent": UA, "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.6"}
    if accept:
        headers["Accept"] = accept
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        charset = resp.headers.get_content_charset() or "utf-8"
    return raw.decode(charset, errors="replace")


def http_json(url, timeout=25):
    """URL을 GET 요청해 JSON으로 해석합니다."""
    return json.loads(http_get(url, timeout=timeout, accept="application/json"))


def load_json(path, default):
    """JSON 파일을 읽고 없거나 깨졌으면 기본값을 돌려줍니다."""
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return default


def save_json(path, data):
    """JSON 파일을 UTF-8로 저장합니다."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(data, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )


def now_kst():
    """현재 한국 시간을 돌려줍니다."""
    return datetime.now(KST)


# ---------------------------------------------------------------- 시장 지표


def fetch_yahoo(symbol):
    """Yahoo Finance 차트 API에서 최근 3개월 일봉과 현재가를 가져옵니다."""
    url = (
        "https://query1.finance.yahoo.com/v8/finance/chart/"
        + urllib.parse.quote(symbol, safe="")
        + "?range=3mo&interval=1d"
    )
    data = http_json(url)
    result = data["chart"]["result"][0]
    meta = result.get("meta", {})
    stamps = result.get("timestamp") or []
    closes = result["indicators"]["quote"][0].get("close") or []
    series = []
    for ts, close in zip(stamps, closes):
        if close is None:
            continue
        day = datetime.fromtimestamp(ts, KST).strftime("%Y-%m-%d")
        if series and series[-1][0] == day:
            series[-1] = [day, round(close, 4)]
        else:
            series.append([day, round(close, 4)])
    price = meta.get("regularMarketPrice") or (series[-1][1] if series else None)
    if price is None or len(series) < 2:
        raise ValueError("시세 데이터가 부족합니다")
    if series[-1][1] != price:
        series[-1][1] = round(price, 4)
    prev = series[-2][1]
    return {
        "price": round(price, 4),
        "prev": prev,
        "change": round(price - prev, 4),
        "change_pct": round((price - prev) / prev * 100, 2) if prev else 0,
        "series": series[-66:],
        "market_time": meta.get("regularMarketTime"),
    }


def to_float(value):
    """'5,064.32' 같은 문자열을 숫자로 바꿉니다."""
    if value is None:
        return None
    try:
        return float(str(value).replace(",", "").replace("+", "").strip())
    except ValueError:
        return None


def fetch_naver(path):
    """네이버 증권 API에서 최근 일별 시세(최대 60일)와 전일 대비 등락을 가져옵니다."""
    host, rest = path.split(":", 1)
    if host == "m":
        base = f"https://m.stock.naver.com/api/{rest}/price"
    elif rest.startswith("marketindex/"):
        base = f"https://api.stock.naver.com/{rest}/prices"
    else:
        base = f"https://api.stock.naver.com/{rest}/price"
    rows = None
    last_exc = None
    for size in (60, 30, 10):
        try:
            rows = http_json(f"{base}?page=1&pageSize={size}")
            if isinstance(rows, list) and rows:
                break
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            rows = None
    if not rows:
        raise last_exc or ValueError("빈 응답")
    series = []
    for row in reversed(rows):
        close = to_float(row.get("closePrice"))
        day = str(row.get("localTradedAt") or "")[:10]
        if close is None or not day:
            continue
        if series and series[-1][0] == day:
            series[-1] = [day, close]
        else:
            series.append([day, close])
    if len(series) < 2:
        raise ValueError("시세 데이터가 부족합니다")
    latest = rows[0]
    price = series[-1][1]
    change = to_float(latest.get("compareToPreviousClosePrice") or latest.get("fluctuations"))
    pct = to_float(latest.get("fluctuationsRatio"))
    prev = series[-2][1]
    if change is None:
        change = price - prev
    else:
        prev = price - change
    if pct is None:
        pct = change / prev * 100 if prev else 0
    return {
        "price": round(price, 4),
        "prev": round(prev, 4),
        "change": round(change, 4),
        "change_pct": round(pct, 2),
        "series": series,
        "as_of": latest.get("localTradedAt"),
    }


def fetch_markets(previous):
    """주가지수, 환율, 금리, 원자재 지표를 모읍니다. 네이버 → Yahoo → 이전 값 순서로 씁니다."""
    prev_map = {item["id"]: item for item in previous.get("items", [])}
    items = []
    yahoo_blocked = False
    for item_id, name, naver_path, symbol, group, unit in MARKET_SYMBOLS:
        base = {"id": item_id, "name": name, "group": group, "unit": unit}
        data = None
        try:
            data = fetch_naver(naver_path)
            data["source"] = "naver"
        except Exception as exc:  # noqa: BLE001
            log(f"[market] 네이버 {naver_path} 실패: {exc}")
            if not yahoo_blocked:
                try:
                    data = fetch_yahoo(symbol)
                    data["source"] = "yahoo"
                except Exception as exc2:  # noqa: BLE001
                    log(f"[market] Yahoo {symbol} 실패: {exc2}")
                    yahoo_blocked = "429" in str(exc2)
        if data:
            base.update(data)
            base["stale"] = False
        elif item_id in prev_map:
            base = dict(prev_map[item_id], stale=True)
        else:
            continue
        items.append(base)
        time.sleep(0.3)
    log(f"[market] 지표 {len(items)}개")
    return {"items": items}


def fetch_crypto(previous, usdkrw):
    """CoinGecko 시세와 7일 차트, 업비트 원화 시세(김치 프리미엄)를 모읍니다."""
    prev_map = {c["id"]: c for c in previous.get("coins", [])}
    coins = []
    try:
        ids = ",".join(c[0] for c in COINS)
        markets = http_json(
            "https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd"
            f"&ids={ids}&sparkline=true&price_change_percentage=24h,7d"
        )
        by_id = {m["id"]: m for m in markets}
    except Exception as exc:  # noqa: BLE001
        log(f"[crypto] coingecko 실패: {exc}")
        by_id = {}
    try:
        markets_q = ",".join(c[3] for c in COINS)
        upbit = http_json(f"https://api.upbit.com/v1/ticker?markets={markets_q}")
        upbit_map = {u["market"]: u for u in upbit}
    except Exception as exc:  # noqa: BLE001
        log(f"[crypto] upbit 실패: {exc}")
        upbit_map = {}

    for coin_id, name, symbol, upbit_market in COINS:
        m = by_id.get(coin_id)
        if not m:
            if coin_id in prev_map:
                coins.append(dict(prev_map[coin_id], stale=True))
            continue
        spark = (m.get("sparkline_in_7d") or {}).get("price") or []
        step = max(1, len(spark) // 56)
        spark = [round(v, 6) for v in spark[::step]]
        coin = {
            "id": coin_id,
            "name": name,
            "symbol": symbol,
            "price_usd": m.get("current_price"),
            "change_pct_24h": round(m.get("price_change_percentage_24h_in_currency") or m.get("price_change_percentage_24h") or 0, 2),
            "change_pct_7d": round(m.get("price_change_percentage_7d_in_currency") or 0, 2),
            "market_cap_usd": m.get("market_cap"),
            "volume_usd": m.get("total_volume"),
            "spark_7d": spark,
            "stale": False,
        }
        u = upbit_map.get(upbit_market)
        if u:
            coin["price_krw"] = u.get("trade_price")
            coin["change_pct_krw"] = round((u.get("signed_change_rate") or 0) * 100, 2)
            if usdkrw and coin["price_usd"]:
                global_krw = coin["price_usd"] * usdkrw
                coin["kimchi_pct"] = round((u["trade_price"] / global_krw - 1) * 100, 2)
        coins.append(coin)

    fng = previous.get("fear_greed")
    try:
        data = http_json("https://api.alternative.me/fng/?limit=30")
        rows = data.get("data") or []
        if rows:
            fng = {
                "value": int(rows[0]["value"]),
                "label": rows[0].get("value_classification"),
                "series": [
                    [
                        datetime.fromtimestamp(int(r["timestamp"]), KST).strftime("%Y-%m-%d"),
                        int(r["value"]),
                    ]
                    for r in reversed(rows)
                ],
            }
    except Exception as exc:  # noqa: BLE001
        log(f"[crypto] fear&greed 실패: {exc}")
    return {"coins": coins, "fear_greed": fng}


# ---------------------------------------------------------------- 텔레그램 AI 요약


MSG_RE = re.compile(
    r'<div class="tgme_widget_message_wrap[^"]*"[^>]*>(.*?)(?=<div class="tgme_widget_message_wrap|\Z)',
    re.S,
)
POST_RE = re.compile(r'data-post="([^"/]+)/(\d+)"')
TEXT_RE = re.compile(r'<div class="tgme_widget_message_text js-message_text[^"]*"[^>]*>(.*?)</div>', re.S)
EMOJI_RE = re.compile(r'<(i|tg-emoji)[^>]*class="emoji"[^>]*>(.*?)</\1>', re.S)
TIME_RE = re.compile(r'<time[^>]*datetime="([^"]+)"')
BOLD_LINE_RE = re.compile(r"^\s*<b>(.*?)</b>\s*$", re.S)


def html_to_lines(fragment):
    """텔레그램 메시지 HTML을 굵은 글씨 표시가 남은 줄 목록으로 바꿉니다."""
    text = EMOJI_RE.sub(lambda m: re.sub(r"<[^>]+>", "", m.group(2)), fragment)
    text = re.sub(r"<br\s*/?>", "\n", text)
    text = re.sub(r"</?(?:strong)>", lambda m: m.group(0).replace("strong", "b"), text)
    text = re.sub(r"<(?!/?b>)[^>]+>", "", text)
    lines = []
    for raw in text.split("\n"):
        line = html.unescape(raw).strip()
        if line:
            lines.append(line)
    return lines


def strip_tags(text):
    """남은 태그를 지우고 공백을 정리합니다."""
    return re.sub(r"\s+", " ", re.sub(r"</?b>", "", text)).strip()


HEADING_WORDS = ("핵심", "종목", "코인", "프로젝트", "지역별", "세부", "포인트", "주의", "루머", "분위기", "관점", "요약", "이슈", "뉴스", "전망", "흐름", "리스크", "일정", "내용", "체크")
KV_RE = re.compile(r"^([가-힣A-Za-z][가-힣A-Za-z0-9 /]{0,9})\s*[:：]\s*(.+)$")
ITEM_RE = re.compile(r"^(\d{1,2})\.\s+(\S.{0,48})$")
URL_RE = re.compile(r"^https://\S+$")


def is_emoji_start(text):
    """줄이 이모지(그림 문자)로 시작하는지 봅니다."""
    if not text:
        return False
    ch = text[0]
    return ord(ch) >= 0x2190 and unicodedata.category(ch) in ("So", "Sk", "Sm") or 0x1F000 <= ord(ch) <= 0x1FAFF


def split_heading(plain):
    """'🔥 핵심 이슈' 같은 섹션 제목이면 (이모지, 제목)을, 아니면 None을 돌려줍니다."""
    if not is_emoji_start(plain) or len(plain) > 32:
        return None
    m = re.match(r"^(\S+?)\s*([가-힣A-Za-z].*)$", plain)
    if not m:
        return None
    emoji, heading = m.group(1), m.group(2).strip()
    if heading.endswith((".", "다", "요")) or len(heading) > 24:
        return None
    return emoji, heading


PARSER_VERSION = 2  # 요약 정리 방식이 바뀌면 올려서 예전 방식으로 저장된 글을 버립니다.


def is_current(post):
    """지금 정리 방식으로 만든 글인지 봅니다."""
    return post.get("v", 0) >= PARSER_VERSION


def parse_summary(lines):
    """요약 줄 목록을 제목, 출처, 섹션(제목+글머리표+항목), 한줄 요약으로 나눕니다.

    실제 채널 글은 '채널명 / 채널 이름 / 날짜 AI 요약 / 📅 날짜 / 이름 요약 / 🔥 핵심 이슈 / • ...'
    처럼 굵은 글씨 없이 줄 단위로 오고, 공시 글은 '1. 회사 · 종류'와 '공시: ...' 같은 줄로 옵니다.
    """
    post = {"title": "", "date_label": "", "sections": [], "one_liner": "", "source_name": "",
            "source_url": "", "as_of": "", "tags": []}
    current = None
    expect = None
    seen_title = set()
    for line in lines:
        bold = BOLD_LINE_RE.match(line)
        plain = strip_tags(line)
        if not plain:
            continue
        if "n8n" in plain and ("자동" in plain or "Automated" in plain or "sent" in plain.lower()):
            continue
        if expect:
            target, expect = expect, None
            if target == "source_name" and not URL_RE.match(plain):
                post["source_name"] = plain
                continue
            if target == "url" and URL_RE.match(plain):
                post["source_url"] = plain
                continue
        if plain in ("채널명", "채널 명"):
            expect = "source_name"
            continue
        if plain in ("원본 주소", "원문 주소", "영상 URL:", "영상 URL", "원본"):
            expect = "url"
            continue
        if URL_RE.match(plain):
            if current is not None and not current.get("url"):
                current["url"] = plain
            elif not post["source_url"]:
                post["source_url"] = plain
            continue
        if re.match(r"^\d{4}-\d{2}-\d{2}\s*AI\s*요약$", plain) or plain.startswith("채널:"):
            continue
        if plain.startswith("📅"):
            post["date_label"] = plain.lstrip("📅").strip()
            continue
        if plain.startswith("📺"):
            channel = plain.lstrip("📺").strip()
            if post["source_name"] and post["source_name"] != channel and not post["title"]:
                post["title"] = post["source_name"]
                seen_title.add(post["source_name"])
            post["source_name"] = channel
            continue
        if "투자 권유가 아닙니다" in plain or plain.startswith("본 콘텐츠는") or plain.startswith("※"):
            continue
        if all(tok.startswith("#") for tok in plain.split()):
            post["tags"].extend(tok.lstrip("#") for tok in plain.split())
            continue
        if plain.startswith("기준:") and not post["sections"]:
            post["as_of"] = plain.split(":", 1)[1].strip()
            continue
        if post["source_name"] and plain in (post["source_name"], post["source_name"] + " 요약"):
            continue
        if plain in seen_title:
            continue
        heading = split_heading(plain)
        if heading is None and bold and post["title"]:
            m = re.match(r"^([^\w\s(\[]{1,3})\s*(.+)$", plain)
            heading = (m.group(1).strip(), m.group(2).strip()) if m else ("", plain)
        if heading:
            current = {"emoji": heading[0], "heading": heading[1], "bullets": [], "text": [], "kv": []}
            post["sections"].append(current)
            continue
        item = ITEM_RE.match(plain)
        if item and ("·" in plain or "(" in plain):
            current = {"emoji": "", "heading": item.group(2).strip(), "bullets": [], "text": [], "kv": [], "item": True}
            post["sections"].append(current)
            continue
        is_bullet = bool(re.match(r"^[•\-·▪●◦]\s*", plain))
        body = re.sub(r"^[•\-·▪●◦]\s*", "", plain)
        if current is None and not is_bullet and not post["title"]:
            post["title"] = plain
            seen_title.add(plain)
            continue
        if current is None:
            current = {"emoji": "", "heading": "", "bullets": [], "text": [], "kv": []}
            post["sections"].append(current)
        kv = KV_RE.match(body)
        if current.get("item") and kv:
            key, value = kv.group(1).strip(), kv.group(2).strip()
            if key in ("원문", "링크", "URL") and URL_RE.match(value):
                current["url"] = value
            else:
                current["kv"].append([key, value])
            continue
        if is_bullet:
            current["bullets"].append(body)
        else:
            current["text"].append(body)
    for sec in list(post["sections"]):
        if "한줄" in sec["heading"] or "한 줄" in sec["heading"]:
            post["one_liner"] = " ".join(sec["text"] + sec["bullets"]).strip()
            post["sections"].remove(sec)
        elif not (sec["bullets"] or sec["text"] or sec["kv"]):
            post["sections"].remove(sec)
    if not post["title"]:
        post["title"] = (post["source_name"] + " 요약") if post["source_name"] else ""
    elif post["title"].endswith(" 요약") and not post["source_name"]:
        post["source_name"] = post["title"][:-3].strip()
    return post


CRYPTO_WORDS = ("코인", "비트코인", "이더리움", "가상자산", "암호화폐", "크립토", "알트", "BTC", "ETH", "업비트", "바이낸스", "온체인", "스테이블")
STOCK_WORDS = ("주식", "종목", "증시", "코스피", "코스닥", "나스닥", "S&P", "실적", "공시", "내부자", "어닝", "DART", "SEC", "Form 4", "주가", "ETF", "상장")
ECON_WORDS = ("금리", "환율", "물가", "연준", "Fed", "CPI", "GDP", "고용", "경기", "한은", "한국은행", "국채", "인플레", "무역", "관세")
POLITICS_WORDS = ("대통령", "국회", "여당", "야당", "선거", "정부", "외교", "전쟁", "휴전", "제재", "정상회담", "지정학", "우크라이나", "러시아", "이스라엘", "중국", "북한")


def categorize_post(post, full_text):
    """요약의 섹션 구성과 단어로 분야를 고릅니다."""
    headings = " ".join(s["heading"] for s in post["sections"])
    title = post["title"]
    if "주요 코인" in headings or any(w in title for w in ("코인", "크립토", "Crypto", "crypto", "비트")):
        return "crypto"
    if "많이 언급된 종목" in headings or any(w in title for w in ("DART", "SEC", "실적", "어닝", "공시", "내부자", "주식")):
        return "stock"
    if "지역별 흐름" in headings:
        kr = sum(full_text.count(w) for w in ("국회", "여당", "야당", "대통령실", "국민의힘", "민주당"))
        return "politics_kr" if kr >= 4 else "politics_world"
    scores = {
        "crypto": sum(full_text.count(w) for w in CRYPTO_WORDS),
        "stock": sum(full_text.count(w) for w in STOCK_WORDS),
        "economy": sum(full_text.count(w) for w in ECON_WORDS),
        "politics_world": sum(full_text.count(w) for w in POLITICS_WORDS),
    }
    best = max(scores, key=scores.get)
    return best if scores[best] > 0 else "economy"


def extract_figures(text):
    """글머리표 문장에서 퍼센트·금액 같은 수치를 뽑아 강조용 목록을 만듭니다."""
    pattern = re.compile(
        r"[+\-−]?\$?\d[\d,]*(?:\.\d+)?\s?(?:%p|%|bp|조\s?원|억\s?원|만\s?원|원|달러|조|억|배|bp)"
        r"|\$\d[\d,]*(?:\.\d+)?[KMBT]?"
    )
    return [m.group(0).strip() for m in pattern.finditer(text)][:12]


def fetch_telegram_posts():
    """텔레그램 공개 채널 미리보기에서 최근 요약 글을 여러 페이지 가져옵니다."""
    posts = {}
    before = None
    for _ in range(TELEGRAM_PAGES):
        url = f"https://t.me/s/{TELEGRAM_CHANNEL}"
        if before:
            url += f"?before={before}"
        try:
            page = http_get(url, timeout=30)
        except Exception as exc:  # noqa: BLE001
            log(f"[telegram] {url} 실패: {exc}")
            break
        found_ids = []
        for block in MSG_RE.findall(page):
            pm = POST_RE.search(block)
            if not pm:
                continue
            msg_id = int(pm.group(2))
            found_ids.append(msg_id)
            tm = TEXT_RE.search(block)
            if not tm:
                continue
            lines = html_to_lines(tm.group(1))
            if not lines:
                continue
            full_text = " ".join(strip_tags(l) for l in lines)
            if "투자 유의사항" in full_text[:40]:
                continue
            dm = TIME_RE.search(block)
            published = None
            if dm:
                try:
                    published = datetime.fromisoformat(dm.group(1)).astimezone(KST)
                except ValueError:
                    published = None
            post = parse_summary(lines)
            if not post["sections"] and not post["one_liner"]:
                continue
            post["v"] = PARSER_VERSION
            post["id"] = f"tg-{msg_id}"
            post["msg_id"] = msg_id
            post["url"] = f"https://t.me/{TELEGRAM_CHANNEL}/{msg_id}"
            post["published_at"] = published.isoformat() if published else None
            post["date"] = (published or now_kst()).strftime("%Y-%m-%d")
            post["category"] = categorize_post(post, full_text)
            post["figures"] = extract_figures(full_text)
            post["chars"] = len(full_text)
            posts[post["id"]] = post
        if not found_ids:
            break
        before = min(found_ids)
        time.sleep(1.0)
    log(f"[telegram] 요약 글 {len(posts)}개")
    return list(posts.values())


# ---------------------------------------------------------------- 분야별 뉴스


def parse_rss(xml_text, feed_url):
    """RSS XML에서 제목, 링크, 언론사, 발행 시각, 설명을 뽑습니다."""
    root = ET.fromstring(xml_text)
    items = []
    for it in root.iter("item"):
        title = (it.findtext("title") or "").strip()
        link = (it.findtext("link") or "").strip()
        if not title or not link.startswith("http"):
            continue
        source = (it.findtext("source") or "").strip()
        if "news.google.com" in feed_url and " - " in title:
            title, tail = title.rsplit(" - ", 1)
            source = source or tail
        if not source and "yna.co.kr" in feed_url:
            source = "연합뉴스"
        desc = re.sub(r"<[^>]+>", " ", html.unescape(it.findtext("description") or ""))
        desc = re.sub(r"\s+", " ", desc).strip()
        if "news.google.com" in feed_url:
            desc = ""
        published = None
        pub = it.findtext("pubDate")
        if pub:
            try:
                published = parsedate_to_datetime(pub).astimezone(KST)
            except (TypeError, ValueError):
                published = None
        items.append(
            {
                "title": html.unescape(title),
                "link": link,
                "source": source,
                "published_at": published.isoformat() if published else None,
                "desc": desc[:220],
            }
        )
    return items


def normalize_title(title):
    """중복 기사 판별을 위해 제목을 단순화합니다."""
    return re.sub(r"[\W_]+", "", re.sub(r"\[[^\]]*\]|\([^)]*\)", "", title))[:28]


def fetch_news():
    """분야별 RSS를 모아 최근 기사 순으로 정리합니다."""
    result = {}
    cutoff = now_kst() - timedelta(hours=36)
    for cat, feeds in NEWS_FEEDS.items():
        seen = set()
        items = []
        for feed in feeds:
            try:
                parsed = parse_rss(http_get(feed, timeout=25), feed)
            except Exception as exc:  # noqa: BLE001
                log(f"[news] {feed} 실패: {exc}")
                continue
            for item in parsed:
                key = normalize_title(item["title"])
                if key in seen:
                    continue
                if item["published_at"] and datetime.fromisoformat(item["published_at"]) < cutoff:
                    continue
                seen.add(key)
                items.append(item)
            if len(items) >= 25:
                break
            time.sleep(0.5)
        items.sort(key=lambda x: x["published_at"] or "", reverse=True)
        result[cat] = items[:30]
        log(f"[news] {cat}: {len(result[cat])}건")
    return result


def keyword_counts(items, limit=10):
    """기사 제목에서 자주 나온 단어를 세어 그래프용 목록을 만듭니다."""
    counter = Counter()
    for item in items:
        words = set()
        for token in re.findall(r"[0-9A-Za-z가-힣·&]+", re.sub(r"\[[^\]]*\]", " ", item["title"])):
            for p in PARTICLES:
                if len(token) > len(p) + 1 and token.endswith(p):
                    token = token[: -len(p)]
                    break
            if len(token) < 2 or token in STOPWORDS or token.isdigit():
                continue
            words.add(token)
        counter.update(words)
    return [[w, c] for w, c in counter.most_common(limit) if c >= 2]


def gemini_digest(cat_name, items):
    """Gemini/Gemma로 분야별 기사 목록을 핵심 글머리표와 한줄 요약(JSON)으로 만듭니다."""
    lines = []
    for i, item in enumerate(items[:20], 1):
        extra = f" — {item['desc']}" if item.get("desc") else ""
        lines.append(f"{i}. {item['title']} ({item.get('source') or ''}){extra}")
    prompt = (
        f"너는 한국어 뉴스 에디터다. 아래는 최근 하루 동안의 '{cat_name}' 분야 기사 제목 목록이다.\n"
        "중복을 합치고 중요한 흐름 위주로 정리해라. 기사 목록에 없는 사실이나 수치를 만들지 마라.\n"
        "수치(%, 금액, 날짜)가 제목에 있으면 그대로 살려라.\n"
        "반드시 아래 JSON 하나만 출력해라. 마크다운 코드블록 금지.\n"
        '{"headline": "오늘의 핵심을 25자 안팎으로", "bullets": ["핵심 흐름 1문장", "... 5~7개"], '
        '"one_liner": "한 문장 요약"}\n\n기사 목록:\n' + "\n".join(lines)
    )
    body = json.dumps({"contents": [{"parts": [{"text": prompt}]}]}).encode("utf-8")
    req = urllib.request.Request(
        f"{GEMINI_API_HOST}/models/{GEMINI_MODEL}:generateContent",
        data=body,
        headers={"Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY},
    )
    with urllib.request.urlopen(req, timeout=120) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    parts = data.get("candidates", [{}])[0].get("content", {}).get("parts", [])
    text = "\n".join(p["text"] for p in parts if p.get("text") and not p.get("thought")).strip()
    m = re.search(r"\{.*\}", text, re.S)
    if not m:
        raise ValueError("JSON 응답이 없습니다")
    parsed = json.loads(m.group(0))
    bullets = [str(b).strip() for b in parsed.get("bullets", []) if str(b).strip()][:8]
    if not bullets:
        raise ValueError("요약 글머리표가 비었습니다")
    return {
        "headline": str(parsed.get("headline", "")).strip()[:60],
        "bullets": bullets,
        "one_liner": str(parsed.get("one_liner", "")).strip()[:200],
        "model": data.get("modelVersion") or GEMINI_MODEL,
    }


def build_digests(news, previous_digests):
    """분야별 AI 요약을 만들거나, 기사 목록이 비슷하면 이전 요약을 재사용합니다."""
    digests = {}
    names = {c["id"]: c["name"] for c in CATEGORIES}
    for cat, items in news.items():
        if cat in ("stock", "crypto") or not items:
            continue
        fingerprint = hashlib.sha1("|".join(i["title"] for i in items[:12]).encode()).hexdigest()[:12]
        prev = previous_digests.get(cat)
        if prev:
            try:
                age_h = (now_kst() - datetime.fromisoformat(prev["created_at"])).total_seconds() / 3600
            except Exception:  # noqa: BLE001
                age_h = 999
            if prev.get("fingerprint") == fingerprint or age_h < AI_REFRESH_HOURS:
                digests[cat] = prev
                continue
        if not GEMINI_API_KEY:
            continue
        try:
            digest = gemini_digest(names[cat], items)
            digest["fingerprint"] = fingerprint
            digest["created_at"] = now_kst().isoformat()
            digests[cat] = digest
            log(f"[ai] {cat} 요약 완료")
            time.sleep(2)
        except Exception as exc:  # noqa: BLE001
            log(f"[ai] {cat} 실패: {exc}")
            if prev:
                digests[cat] = prev
    return digests


# ---------------------------------------------------------------- 저장


def merge_archive(out_dir, posts, news, digests, today):
    """날짜별 아카이브 파일에 요약 글을 합쳐 저장하고 날짜 목록을 갱신합니다."""
    archive_dir = out_dir / "data" / "archive"
    by_date = {}
    for post in posts:
        by_date.setdefault(post["date"], []).append(post)
    for date, day_posts in by_date.items():
        path = archive_dir / f"{date}.json"
        existing = load_json(path, {"date": date, "posts": [], "news": {}, "digests": {}})
        merged = {p["id"]: p for p in existing.get("posts", []) if is_current(p)}
        for p in day_posts:
            merged[p["id"]] = p
        existing["posts"] = sorted(merged.values(), key=lambda p: p.get("published_at") or "", reverse=True)
        save_json(path, existing)
    # 오늘 날짜 파일에는 분야별 뉴스와 AI 요약도 함께 남깁니다.
    path = archive_dir / f"{today}.json"
    existing = load_json(path, {"date": today, "posts": [], "news": {}, "digests": {}})
    existing["news"] = news
    existing["digests"] = digests
    save_json(path, existing)

    cutoff = (now_kst() - timedelta(days=ARCHIVE_DAYS)).strftime("%Y-%m-%d")
    dates = []
    for f in sorted(archive_dir.glob("*.json")):
        if f.stem == "index":
            continue
        if f.stem < cutoff:
            f.unlink()
            continue
        day = load_json(f, {})
        if any(not is_current(p) for p in day.get("posts", [])):
            day["posts"] = [p for p in day["posts"] if is_current(p)]
            save_json(f, day)
        counts = Counter(p.get("category") for p in day.get("posts", []))
        dates.append({"date": f.stem, "posts": sum(counts.values()), "by_category": dict(counts)})
    dates.sort(key=lambda d: d["date"], reverse=True)
    save_json(archive_dir / "index.json", {"dates": dates})


def main():
    """모든 데이터를 모아 latest.json과 아카이브를 저장합니다."""
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default="public")
    parser.add_argument("--skip-network", action="store_true", help="테스트용: 이전 데이터만으로 다시 저장")
    args = parser.parse_args()
    out_dir = Path(args.out)
    previous = load_json(out_dir / "data" / "latest.json", {})
    today = now_kst().strftime("%Y-%m-%d")

    if args.skip_network:
        markets = previous.get("markets", {"items": []})
        crypto = previous.get("crypto", {"coins": []})
        posts, news = [], previous.get("news", {})
    else:
        markets = fetch_markets(previous.get("markets", {}))
        usdkrw = next((i["price"] for i in markets["items"] if i["id"] == "usdkrw"), None)
        crypto = fetch_crypto(previous.get("crypto", {}), usdkrw)
        posts = fetch_telegram_posts()
        news = fetch_news()
    digests = build_digests(news, previous.get("digests", {}))

    # 최근 요약 글: 이번에 가져온 글 + 아카이브에 있던 최근 3일 글
    recent = {p["id"]: p for p in previous.get("posts", []) if is_current(p)}
    for p in posts:
        recent[p["id"]] = p
    cutoff = (now_kst() - timedelta(days=3)).strftime("%Y-%m-%d")
    recent_posts = sorted(
        (p for p in recent.values() if p.get("date", "") >= cutoff),
        key=lambda p: p.get("published_at") or "",
        reverse=True,
    )

    latest = {
        "updated_at": now_kst().isoformat(timespec="seconds"),
        "categories": CATEGORIES,
        "markets": markets,
        "crypto": crypto,
        "posts": recent_posts,
        "news": news,
        "keywords": {cat: keyword_counts(items) for cat, items in news.items()},
        "digests": digests,
        "telegram_channel": TELEGRAM_CHANNEL,
        "ai_enabled": bool(GEMINI_API_KEY),
    }
    save_json(out_dir / "data" / "latest.json", latest)
    merge_archive(out_dir, posts, news, digests, today)
    log(
        f"[done] 지표 {len(markets['items'])}개, 코인 {len(crypto.get('coins', []))}개, "
        f"요약 {len(recent_posts)}개, AI 요약 {len(digests)}개"
    )


if __name__ == "__main__":
    main()
