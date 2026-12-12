/* AI 마켓 브리핑: data/latest.json 과 날짜별 아카이브를 읽어 화면을 그립니다. */
(function () {
  "use strict";

  var DATA = "data/";
  var TABS = [
    { id: "home", name: "홈" },
    { id: "stock", name: "주식" },
    { id: "crypto", name: "코인" },
    { id: "economy", name: "경제" },
    { id: "domestic", name: "국내 이슈" },
    { id: "politics", name: "정치" },
  ];
  var CAT_NAMES = {
    stock: "주식", crypto: "코인", economy: "경제", domestic: "국내 이슈",
    politics_kr: "국내 정치", politics_world: "국제 정치",
  };
  var CAT_EMOJI = { stock: "📈", crypto: "🪙", economy: "💹", domestic: "🇰🇷", politics_kr: "🏛️", politics_world: "🌍" };

  var state = { latest: null, archive: null, dates: [], date: null, selectedIndex: "kospi", range: 66, politicsSub: "all" };
  var app = document.getElementById("app");
  var tip = document.getElementById("tooltip");

  // ------------------------------------------------------------ 유틸
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function el(tag, attrs, html) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (html != null) e.innerHTML = html;
    return e;
  }
  function dir(v) { return v > 0.004 ? "up" : v < -0.004 ? "down" : "flat"; }
  function arrow(v) { return v > 0.004 ? "▲" : v < -0.004 ? "▼" : "–"; }
  function fmtNum(v, digits) {
    if (v == null || isNaN(v)) return "-";
    return Number(v).toLocaleString("ko-KR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }
  function autoDigits(v) {
    var a = Math.abs(v);
    return a >= 1000 ? 2 : a >= 10 ? 2 : a >= 1 ? 3 : 4;
  }
  function fmtPrice(item) {
    var p = item.price;
    if (item.id === "usdkrw") return fmtNum(p, 2) + "원";
    if (item.id === "us10y") return fmtNum(p, 3) + "%";
    if (item.unit === "$") return "$" + fmtNum(p, 2);
    return fmtNum(p, 2);
  }
  function fmtPct(v) { return (v > 0 ? "+" : "") + fmtNum(v, 2) + "%"; }
  function fmtKrw(v) {
    if (v == null) return "-";
    if (v >= 1000) return fmtNum(v, 0) + "원";
    return fmtNum(v, v >= 100 ? 1 : 2) + "원";
  }
  function fmtUsd(v) {
    if (v == null) return "-";
    if (v >= 1e12) return "$" + fmtNum(v / 1e12, 2) + "T";
    if (v >= 1e9) return "$" + fmtNum(v / 1e9, 1) + "B";
    return "$" + fmtNum(v, autoDigits(v));
  }
  function timeAgo(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    var mins = Math.round((Date.now() - d.getTime()) / 60000);
    if (mins < 1) return "방금";
    if (mins < 60) return mins + "분 전";
    if (mins < 60 * 24) return Math.round(mins / 60) + "시간 전";
    return Math.round(mins / 1440) + "일 전";
  }
  function fmtDateTime(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    return d.toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" });
  }
  function fmtDateLabel(ymd) {
    var d = new Date(ymd + "T00:00:00+09:00");
    return d.toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric", weekday: "short" });
  }

  // 문장 속 수치를 강조합니다. 부호가 붙은 퍼센트는 상승 빨강/하락 파랑.
  var NUM_RE = /([+\-−]?\$?\d[\d,]*(?:\.\d+)?\s?(?:%p|%|bp|조\s?원|억\s?원|만\s?원|원|달러|조|억|배|만|[KMBT](?![a-zA-Z]))|\$\d[\d,]*(?:\.\d+)?)/g;
  function highlight(text) {
    var safe = esc(text);
    safe = safe.replace(NUM_RE, function (m) {
      var cls = "";
      if (/%/.test(m)) {
        if (/^[+]/.test(m)) cls = " up";
        else if (/^[\-−]/.test(m)) cls = " down";
      }
      return '<mark class="n' + cls + '">' + m + "</mark>";
    });
    // "종목명: 내용" 형식이면 앞부분을 굵게
    var m = safe.match(/^([^:：]{1,28})[:：]\s*(.+)$/);
    if (m && !/<mark/.test(m[1])) safe = '<span class="k">' + m[1] + "</span>: " + m[2];
    return safe;
  }
  function figureClass(f) {
    if (!/%/.test(f)) return "";
    return /^[+]/.test(f) ? " up" : /^[\-−]/.test(f) ? " down" : "";
  }

  // ------------------------------------------------------------ 차트
  function showTip(evt, html) {
    tip.innerHTML = html;
    tip.hidden = false;
    tip.style.left = evt.clientX + "px";
    tip.style.top = evt.clientY + "px";
  }
  function hideTip() { tip.hidden = true; }

  // series: [[라벨, 값], ...] 를 선 그래프로 그립니다. 마우스를 올리면 값이 보입니다.
  function lineChart(series, opts) {
    opts = opts || {};
    var W = opts.width || 600, H = opts.height || 180;
    var padL = opts.axis ? 8 : 2, padR = opts.axis ? 58 : 2, padT = 8, padB = opts.axis ? 22 : 4;
    var svgNS = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 " + W + " " + H);
    svg.setAttribute("class", "chart");
    svg.setAttribute("role", "img");
    if (!series || series.length < 2) return svg;
    var vals = series.map(function (p) { return p[1]; });
    var min = Math.min.apply(null, vals), max = Math.max.apply(null, vals);
    if (opts.ref != null) { min = Math.min(min, opts.ref); max = Math.max(max, opts.ref); }
    if (opts.domain) { min = opts.domain[0]; max = opts.domain[1]; }
    var span = max - min || Math.abs(max) * 0.01 || 1;
    min -= span * 0.06; max += span * 0.06;
    var iw = W - padL - padR, ih = H - padT - padB;
    function x(i) { return padL + (i / (series.length - 1)) * iw; }
    function y(v) { return padT + (1 - (v - min) / (max - min)) * ih; }
    var trend = opts.colorByTrend ? dir(vals[vals.length - 1] - vals[0]) : "";
    var label = opts.label || "";
    svg.setAttribute("aria-label", label + " 추이: 처음 " + vals[0] + ", 마지막 " + vals[vals.length - 1]);

    function add(tag, attrs) {
      var n = document.createElementNS(svgNS, tag);
      Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
      svg.appendChild(n);
      return n;
    }
    if (opts.axis) {
      var ticks = 4;
      for (var t = 0; t <= ticks; t++) {
        var v = min + ((max - min) * t) / ticks;
        var yy = y(v);
        add("line", { x1: padL, x2: W - padR, y1: yy, y2: yy, class: "grid-line" });
        var tx = add("text", { x: W - padR + 6, y: yy + 4, class: "axis-label" });
        tx.textContent = (opts.fmtAxis || function (n) { return fmtNum(n, Math.abs(n) >= 100 ? 0 : 2); })(v);
      }
      var idxs = [0, Math.floor((series.length - 1) / 2), series.length - 1];
      idxs.forEach(function (i, k) {
        var lt = add("text", { x: x(i), y: H - 4, class: "axis-label", "text-anchor": k === 0 ? "start" : k === 2 ? "end" : "middle" });
        lt.textContent = String(series[i][0]).slice(5).replace("-", ".");
      });
    }
    if (opts.ref != null) add("line", { x1: padL, x2: W - padR, y1: y(opts.ref), y2: y(opts.ref), class: "ref-line" });
    var d = series.map(function (p, i) { return (i ? "L" : "M") + x(i).toFixed(1) + " " + y(p[1]).toFixed(1); }).join(" ");
    if (opts.area !== false) add("path", { d: d + " L" + x(series.length - 1).toFixed(1) + " " + (H - padB) + " L" + padL + " " + (H - padB) + " Z", class: "area" });
    add("path", { d: d, class: "series " + trend, "vector-effect": "non-scaling-stroke" });

    var cross = add("line", { x1: 0, x2: 0, y1: padT, y2: H - padB, class: "crosshair", visibility: "hidden" });
    var dot = add("circle", { r: 4, class: "dot", visibility: "hidden", fill: trend === "up" ? "var(--up)" : trend === "down" ? "var(--down)" : "var(--line)" });
    var hit = add("rect", { x: padL, y: 0, width: iw, height: H, fill: "transparent" });
    function move(evt) {
      var r = svg.getBoundingClientRect();
      var px = ((evt.clientX - r.left) / r.width) * W;
      var i = Math.max(0, Math.min(series.length - 1, Math.round(((px - padL) / iw) * (series.length - 1))));
      var p = series[i];
      cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
      dot.setAttribute("cx", x(i)); dot.setAttribute("cy", y(p[1])); dot.setAttribute("visibility", "visible");
      var f = opts.fmtValue || function (n) { return fmtNum(n, autoDigits(n)); };
      showTip(evt, esc(opts.fmtLabel ? opts.fmtLabel(p[0], i) : p[0]) + " · <b>" + esc(f(p[1])) + "</b>");
    }
    function leave() { cross.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); hideTip(); }
    hit.addEventListener("pointermove", move);
    hit.addEventListener("pointerdown", move);
    hit.addEventListener("pointerleave", leave);
    return svg;
  }

  function gauge(value, label) {
    var v = Math.max(0, Math.min(100, value));
    var cx = 84, cy = 84, r = 66;
    function pt(a) { return [cx + r * Math.cos(a), cy - r * Math.sin(a)]; }
    var start = pt(Math.PI), end = pt(Math.PI - (v / 100) * Math.PI);
    var color = v < 25 ? "var(--down)" : v < 45 ? "#6aabf1" : v < 56 ? "var(--flat)" : v < 75 ? "#f18a59" : "var(--up)";
    var large = 0;
    return (
      '<svg class="gauge" viewBox="0 0 168 104" role="img" aria-label="공포·탐욕 지수 ' + v + " " + esc(label) + '">' +
      '<path class="g-track" d="M' + start.join(" ") + " A" + r + " " + r + " 0 0 1 " + pt(0).join(" ") + '" stroke-width="14" fill="none" stroke-linecap="round"/>' +
      '<path d="M' + start.join(" ") + " A" + r + " " + r + " 0 " + large + " 1 " + end.join(" ") + '" stroke="' + color + '" stroke-width="14" fill="none" stroke-linecap="round"/>' +
      '<text x="84" y="78" text-anchor="middle" font-size="30" font-weight="800">' + v + "</text>" +
      '<text x="84" y="98" text-anchor="middle" class="g-sub">' + esc(label) + "</text></svg>"
    );
  }

  var FNG_KO = { "Extreme Fear": "극단적 공포", Fear: "공포", Neutral: "중립", Greed: "탐욕", "Extreme Greed": "극단적 탐욕" };

  // ------------------------------------------------------------ 데이터 접근
  function marketItem(id) {
    var items = (state.latest && state.latest.markets && state.latest.markets.items) || [];
    for (var i = 0; i < items.length; i++) if (items[i].id === id) return items[i];
    return null;
  }
  function currentPosts() {
    if (state.archive) return state.archive.posts || [];
    return (state.latest && state.latest.posts) || [];
  }
  function currentNews(cat) {
    var src = state.archive || state.latest || {};
    return (src.news && src.news[cat]) || [];
  }
  function currentDigest(cat) {
    var src = state.archive || state.latest || {};
    return src.digests && src.digests[cat];
  }
  function postsFor(cat) {
    var posts = currentPosts();
    if (!state.archive && posts.length) {
      // 최신 화면에서는 가장 최근 날짜 위주로 보여 줍니다.
      var newest = posts[0].date;
      var recent = posts.filter(function (p) { return p.category === cat && p.date >= shiftDate(newest, -1); });
      if (recent.length) return recent;
    }
    return posts.filter(function (p) { return p.category === cat; });
  }
  function shiftDate(ymd, days) {
    var d = new Date(ymd + "T12:00:00+09:00");
    d.setDate(d.getDate() + days);
    return d.toISOString().slice(0, 10);
  }

  // ------------------------------------------------------------ 렌더: 공통 조각
  function statCard(item, opts) {
    opts = opts || {};
    var c = el("div", { class: "card stat" + (opts.clickable ? " clickable" : "") + (opts.active ? " active" : "") });
    if (!item) return c;
    var dd = dir(item.change_pct);
    c.innerHTML =
      '<div class="label"><span>' + esc(item.name) + "</span>" + (item.stale ? '<span class="stale-tag">이전 값</span>' : "") + "</div>" +
      '<div class="value num">' + esc(fmtPrice(item)) + "</div>" +
      '<div class="delta ' + dd + '"><span class="num">' + arrow(item.change_pct) + " " + fmtNum(Math.abs(item.change), Math.abs(item.change) >= 100 ? 2 : item.id === "us10y" ? 3 : 2) + " (" + fmtPct(item.change_pct) + ")</span></div>";
    var s = (item.series || []).slice(-22);
    c.appendChild(lineChart(s, { width: 200, height: 46, colorByTrend: true, area: false, label: item.name, fmtValue: function (n) { return fmtPrice({ price: n, id: item.id, unit: item.unit }); } }));
    if (opts.onClick) c.addEventListener("click", opts.onClick);
    if (opts.clickable) { c.setAttribute("role", "button"); c.setAttribute("tabindex", "0"); c.addEventListener("keydown", function (e) { if (e.key === "Enter") opts.onClick(); }); }
    return c;
  }

  function sectionHead(title, sub, more) {
    return el("div", { class: "section-head" }, "<h2>" + esc(title) + "</h2>" + (sub ? "<p>" + esc(sub) + "</p>" : "") + (more || ""));
  }

  function indexChartCard(ids) {
    var wrap = el("div", { class: "section" });
    var grid = el("div", { class: "grid stats" });
    var chartCard = el("div", { class: "card chart-card" });
    if (ids.indexOf(state.selectedIndex) < 0) state.selectedIndex = ids[0];
    function draw() {
      grid.innerHTML = "";
      ids.forEach(function (id) {
        var it = marketItem(id);
        if (!it) return;
        grid.appendChild(statCard(it, { clickable: true, active: id === state.selectedIndex, onClick: function () { state.selectedIndex = id; draw(); } }));
      });
      var it = marketItem(state.selectedIndex);
      chartCard.innerHTML = "";
      if (!it) return;
      var s = it.series.slice(-state.range);
      var first = s[0][1], last = s[s.length - 1][1];
      var chg = ((last - first) / first) * 100;
      var head = el("div", { class: "chart-head" });
      head.innerHTML =
        '<div><div class="title">' + esc(it.name) + " · 최근 " + (state.range >= 60 ? "3개월" : state.range >= 20 ? "1개월" : "1주") + '</div><div class="big num">' + esc(fmtPrice(it)) +
        ' <span class="pill ' + dir(chg) + '">' + arrow(chg) + " " + fmtPct(chg) + "</span></div></div>";
      var seg = el("div", { class: "seg", role: "group", "aria-label": "기간" });
      [[5, "1주"], [22, "1개월"], [66, "3개월"]].forEach(function (r) {
        var b = el("button", { type: "button", "aria-pressed": String(state.range === r[0]) }, r[1]);
        b.addEventListener("click", function () { state.range = r[0]; draw(); });
        seg.appendChild(b);
      });
      head.appendChild(seg);
      chartCard.appendChild(head);
      chartCard.appendChild(lineChart(s, {
        axis: true, height: 220, colorByTrend: true, ref: first, label: it.name,
        fmtValue: function (n) { return fmtPrice({ price: n, id: it.id, unit: it.unit }); },
        fmtAxis: function (n) { return fmtNum(n, Math.abs(n) >= 100 ? 0 : 2); },
      }));
    }
    draw();
    wrap.appendChild(grid);
    var spacer = el("div", { style: "height:12px" });
    wrap.appendChild(spacer);
    wrap.appendChild(chartCard);
    return wrap;
  }

  function cryptoPanel() {
    var c = state.latest.crypto || {};
    var wrap = el("div", { class: "section" });
    wrap.appendChild(sectionHead("코인 시세", "24시간 등락 · 7일 추이 · 김치 프리미엄"));
    var top = el("div", { class: "grid two" });
    var tableCard = el("div", { class: "card" });
    var rows = (c.coins || []).map(function (coin) {
      return coin;
    });
    var table = el("table", { class: "data" });
    table.innerHTML =
      "<thead><tr><th>코인</th><th>업비트 (원)</th><th>24시간</th><th>7일</th><th>김프</th><th>7일 추이</th></tr></thead>";
    var tb = el("tbody");
    rows.forEach(function (coin) {
      var tr = el("tr");
      var ch24 = coin.change_pct_krw != null ? coin.change_pct_krw : coin.change_pct_24h;
      tr.innerHTML =
        '<td class="coin-name"><b>' + esc(coin.name) + "</b><small>" + esc(coin.symbol) + " · " + esc(fmtUsd(coin.price_usd)) + "</small></td>" +
        '<td class="num">' + esc(fmtKrw(coin.price_krw)) + "</td>" +
        '<td class="num ' + dir(ch24) + '">' + arrow(ch24) + " " + fmtPct(ch24) + "</td>" +
        '<td class="num ' + dir(coin.change_pct_7d) + '">' + fmtPct(coin.change_pct_7d) + "</td>" +
        '<td class="num">' + (coin.kimchi_pct != null ? fmtPct(coin.kimchi_pct) : "-") + "</td>";
      var td = el("td", { style: "width:120px" });
      var spark = (coin.spark_7d || []).map(function (v, i, arr) { return [Math.round(((arr.length - 1 - i) / (arr.length - 1)) * 7 * 10) / 10 + "일 전", v]; });
      td.appendChild(lineChart(spark, { width: 120, height: 34, colorByTrend: true, area: false, label: coin.name, fmtValue: fmtUsd }));
      tr.appendChild(td);
      tb.appendChild(tr);
    });
    table.appendChild(tb);
    var tw = el("div", { class: "table-wrap" });
    tw.appendChild(table);
    tableCard.appendChild(tw);
    top.appendChild(tableCard);

    var fng = c.fear_greed;
    var fCard = el("div", { class: "card" });
    if (fng) {
      var ko = FNG_KO[fng.label] || fng.label;
      fCard.innerHTML = '<div class="chart-head"><div><div class="title">코인 공포·탐욕 지수</div><div class="muted" style="font-size:12px">0 = 극단적 공포, 100 = 극단적 탐욕</div></div></div>';
      var gw = el("div", { class: "gauge-wrap" });
      gw.innerHTML = gauge(fng.value, ko);
      var lc = el("div", { style: "flex:1;min-width:180px" });
      lc.appendChild(lineChart(fng.series || [], { height: 110, width: 320, area: true, domain: [0, 100], label: "공포·탐욕 지수 30일", fmtValue: function (n) { return String(n); } }));
      lc.appendChild(el("div", { class: "muted", style: "font-size:12px" }, "최근 30일 추이"));
      gw.appendChild(lc);
      fCard.appendChild(gw);
    } else {
      fCard.innerHTML = '<p class="muted">공포·탐욕 지수를 불러오지 못했습니다.</p>';
    }
    top.appendChild(fCard);
    wrap.appendChild(top);
    return wrap;
  }

  function postCard(post) {
    var c = el("article", { class: "card post" });
    var top = el("div", { class: "post-top" });
    top.innerHTML =
      "<div><h3>" + esc(post.title || "AI 요약") + '</h3><div class="meta"><span class="cat-chip">' + esc(CAT_NAMES[post.category] || "") + "</span><span>" +
      esc(fmtDateTime(post.published_at)) + "</span>" + (post.source_name ? "<span>" + esc(post.source_name) + "</span>" : "") +
      (post.as_of ? "<span>기준 " + esc(post.as_of) + "</span>" : "") +
      (post.chars ? "<span>" + Math.max(1, Math.round(post.chars / 500)) + "분 읽기</span>" : "") + "</div></div>";
    c.appendChild(top);
    if (post.one_liner) c.appendChild(el("p", { class: "one-liner" }, highlight(post.one_liner)));
    if (post.figures && post.figures.length) {
      var figs = el("div", { class: "figures", "aria-label": "본문 속 주요 수치" });
      post.figures.slice(0, 8).forEach(function (f) { figs.appendChild(el("span", { class: "fig" + figureClass(f) }, esc(f))); });
      c.appendChild(figs);
    }
    (post.sections || []).forEach(function (sec, i) {
      var d = el("details", { class: "sec" });
      if (i === 0) d.open = true;
      var items = (sec.bullets || []).concat(sec.text || []);
      var kv = sec.kv || [];
      if (sec.item) { if (i < 3) d.open = true; }
      d.innerHTML = "<summary>" + esc((sec.emoji ? sec.emoji + " " : "") + (sec.heading || "내용")) +
        (sec.item ? "" : ' <span class="count">' + items.length + "</span>") + "</summary>";
      if (kv.length) {
        var dl = el("dl", { class: "kv" });
        kv.forEach(function (pair) {
          dl.appendChild(el("dt", null, esc(pair[0])));
          dl.appendChild(el("dd", null, highlight(pair[1].replace(/\s*\|\s*/g, " · "))));
        });
        d.appendChild(dl);
      }
      if (sec.url && /^https:\/\//.test(sec.url)) {
        d.appendChild(el("a", { class: "src-link", href: sec.url, target: "_blank", rel: "noopener" }, "원문 보기 ↗"));
      }
      var isTickers = /종목|코인\/프로젝트|코인|프로젝트/.test(sec.heading || "") && (sec.bullets || []).length > 0 && sec.bullets.every(function (b) { return /[:：]/.test(b); });
      if (isTickers) {
        var chips = el("div", { class: "chips" });
        sec.bullets.forEach(function (b) {
          var parts = b.split(/[:：]/);
          chips.appendChild(el("span", { class: "chip", title: b }, "<b>" + esc(parts[0].trim()) + "</b>"));
        });
        d.appendChild(chips);
      }
      if (items.length) {
        var ul = el("ul", { class: "bullets" });
        items.forEach(function (b) { ul.appendChild(el("li", null, highlight(b))); });
        d.appendChild(ul);
      }
      c.appendChild(d);
    });
    var foot = el("div", { class: "post-foot" });
    var isAi = (post.sections || []).some(function (x) { return !x.item; });
    var links = "";
    if (post.source_url && /^https:\/\//.test(post.source_url)) {
      links += '<a href="' + esc(post.source_url) + '" target="_blank" rel="noopener">' + (/youtube\.com|youtu\.be/.test(post.source_url) ? "영상 보기" : "원본 보기") + " ↗</a>";
    }
    if (post.url) links += '<a href="' + esc(post.url) + '" target="_blank" rel="noopener">텔레그램 ↗</a>';
    foot.innerHTML = "<span>" + (isAi ? "AI 요약 · 원문과 다를 수 있음" : "공시 정리 · 투자 권유 아님") + "</span><span class=\"links\">" + links + "</span>";
    c.appendChild(foot);
    return c;
  }

  function newsBlock(cat, title) {
    var items = currentNews(cat);
    var digest = currentDigest(cat);
    var kw = (!state.archive && state.latest.keywords && state.latest.keywords[cat]) || keywordCounts(items);
    var wrap = el("div", { class: "section" });
    wrap.appendChild(sectionHead(title || CAT_NAMES[cat] + " 뉴스", items.length ? "최근 " + items.length + "건" : ""));
    if (!items.length && !digest) {
      wrap.appendChild(el("div", { class: "card empty" }, "아직 모인 기사가 없습니다."));
      return wrap;
    }
    var grid = el("div", { class: "grid two" });
    var left = el("div", { class: "card digest" });
    if (digest) {
      left.innerHTML =
        "<h3>" + esc(digest.headline || "오늘의 흐름") + '</h3><div class="ai-tag">AI 요약 · ' + esc(timeAgo(digest.created_at)) + "</div>";
      var ul = el("ul", { class: "bullets" });
      digest.bullets.forEach(function (b) { ul.appendChild(el("li", null, highlight(b))); });
      left.appendChild(ul);
      if (digest.one_liner) left.appendChild(el("p", { class: "one-liner", style: "margin-top:10px" }, highlight(digest.one_liner)));
    } else {
      left.innerHTML = "<h3>주요 헤드라인</h3>";
    }
    var list = el("ol", { class: "headlines" });
    items.slice(0, digest ? 6 : 10).forEach(function (it, i) {
      var li = el("li");
      li.innerHTML =
        '<span class="rank">' + (i + 1) + '</span><a href="' + esc(it.link) + '" target="_blank" rel="noopener">' + esc(it.title) + "</a>" +
        '<span class="src">' + esc(it.source || "") + (it.published_at ? " · " + esc(timeAgo(it.published_at)) : "") + "</span>";
      list.appendChild(li);
    });
    if (digest) { var h = el("h3", { style: "margin-top:14px;font-size:14px" }, "관련 기사"); left.appendChild(h); }
    left.appendChild(list);
    grid.appendChild(left);

    var right = el("div", { class: "card" });
    right.innerHTML = '<div class="chart-head"><div><div class="title">많이 나온 키워드</div><div class="muted" style="font-size:12px">기사 제목에 나온 기사 수</div></div></div>';
    if (kw && kw.length) {
      var maxc = kw[0][1];
      var bars = el("div", { class: "bars", role: "list" });
      kw.forEach(function (k) {
        var row = el("div", { class: "bar-row", role: "listitem", title: k[0] + ": 기사 " + k[1] + "건" });
        row.innerHTML = '<span class="bar-label">' + esc(k[0]) + '</span><span class="bar-track"><span class="bar-fill" style="width:' + Math.max(6, (k[1] / maxc) * 100) + '%"></span></span><span class="bar-val">' + k[1] + "</span>";
        row.addEventListener("pointermove", function (e) { showTip(e, esc(k[0]) + " · <b>" + k[1] + "건</b>"); });
        row.addEventListener("pointerleave", hideTip);
        bars.appendChild(row);
      });
      right.appendChild(bars);
    } else {
      right.appendChild(el("p", { class: "muted" }, "키워드를 셀 만큼 기사가 모이지 않았습니다."));
    }
    grid.appendChild(right);
    wrap.appendChild(grid);
    return wrap;
  }

  // 아카이브 화면에서 키워드를 다시 셉니다(최신 화면은 서버에서 계산).
  function keywordCounts(items) {
    var stop = /^(속보|단독|종합|사진|영상|오늘|내일|어제|이번|지난|관련|위해|대한|통해|올해|내년|기자|뉴스)$/;
    var counts = {};
    items.forEach(function (it) {
      var seen = {};
      (it.title.replace(/\[[^\]]*\]/g, " ").match(/[0-9A-Za-z가-힣·&]+/g) || []).forEach(function (w) {
        w = w.replace(/(에서|으로|은|는|이|가|을|를|의|에|도|로|와|과)$/, "");
        if (w.length < 2 || stop.test(w) || /^\d+$/.test(w) || seen[w]) return;
        seen[w] = 1;
        counts[w] = (counts[w] || 0) + 1;
      });
    });
    return Object.keys(counts).map(function (k) { return [k, counts[k]]; }).filter(function (p) { return p[1] >= 2; })
      .sort(function (a, b) { return b[1] - a[1]; }).slice(0, 10);
  }

  function postsSection(cat, title) {
    var posts = postsFor(cat);
    var wrap = el("div", { class: "section" });
    wrap.appendChild(sectionHead(title || "AI 요약", posts.length ? posts.length + "개" : ""));
    if (!posts.length) {
      wrap.appendChild(el("div", { class: "card empty" }, "이 분야의 AI 요약이 아직 없습니다."));
      return wrap;
    }
    var grid = el("div", { class: "grid three" });
    posts.slice(0, 12).forEach(function (p) { grid.appendChild(postCard(p)); });
    wrap.appendChild(grid);
    return wrap;
  }

  // ------------------------------------------------------------ 렌더: 화면
  function renderTicker() {
    var t = document.getElementById("ticker");
    t.innerHTML = "";
    ["kospi", "kosdaq", "sp500", "nasdaq", "usdkrw", "us10y", "wti"].forEach(function (id) {
      var it = marketItem(id);
      if (!it) return;
      t.appendChild(el("span", { class: "tk" }, "<b>" + esc(it.name) + '</b><span class="num">' + esc(fmtPrice(it)) + '</span><span class="num ' + dir(it.change_pct) + '">' + arrow(it.change_pct) + fmtPct(it.change_pct) + "</span>"));
    });
    ((state.latest.crypto && state.latest.crypto.coins) || []).slice(0, 2).forEach(function (coin) {
      var ch = coin.change_pct_krw != null ? coin.change_pct_krw : coin.change_pct_24h;
      t.appendChild(el("span", { class: "tk" }, "<b>" + esc(coin.symbol) + '</b><span class="num">' + esc(coin.price_krw ? fmtKrw(coin.price_krw) : fmtUsd(coin.price_usd)) + '</span><span class="num ' + dir(ch) + '">' + arrow(ch) + fmtPct(ch) + "</span>"));
    });
  }

  function renderTabs(route) {
    var nav = document.getElementById("tabs");
    nav.innerHTML = "";
    TABS.forEach(function (t) {
      var a = el("a", { class: "tab", href: "#" + t.id }, esc(t.name));
      if (t.id === route) a.setAttribute("aria-current", "page");
      nav.appendChild(a);
    });
  }

  function catSummaryCard(cat) {
    var c = el("div", { class: "card cat-card" });
    var tabId = cat.indexOf("politics") === 0 ? "politics" : cat;
    var digest = currentDigest(cat);
    var post = postsFor(cat)[0];
    var lead = "", bullets = [];
    if (post) {
      lead = post.one_liner || post.title;
      bullets = ((post.sections[0] || {}).bullets || []).slice(0, 3);
    } else if (digest) {
      lead = digest.headline || digest.one_liner;
      bullets = digest.bullets.slice(0, 3);
    } else {
      var news = currentNews(cat);
      bullets = news.slice(0, 3).map(function (n) { return n.title; });
    }
    c.innerHTML = '<h3><span aria-hidden="true">' + CAT_EMOJI[cat] + '</span><a href="#' + tabId + '">' + esc(CAT_NAMES[cat]) + "</a></h3>" + (lead ? '<p class="lead">' + highlight(lead) + "</p>" : "");
    var ul = el("ul", { class: "bullets" });
    bullets.forEach(function (b) { ul.appendChild(el("li", null, highlight(b))); });
    c.appendChild(ul);
    c.appendChild(el("a", { href: "#" + tabId, style: "font-size:13px;margin-top:auto" }, "더 보기 →"));
    return c;
  }

  function renderHome() {
    app.innerHTML = "";
    var dateNote = state.archive ? fmtDateLabel(state.date) + " 기록" : "최근 3일";
    app.appendChild(sectionHead("오늘의 시장", "카드를 누르면 아래 그래프가 바뀝니다"));
    app.appendChild(indexChartCard(["kospi", "kosdaq", "sp500", "nasdaq"]));

    var macro = el("div", { class: "section" });
    macro.appendChild(sectionHead("환율 · 금리 · 원자재", ""));
    var g = el("div", { class: "grid stats" });
    ["usdkrw", "us10y", "dxy", "gold", "wti", "vix"].forEach(function (id) { var it = marketItem(id); if (it) g.appendChild(statCard(it)); });
    var coins = (state.latest.crypto && state.latest.crypto.coins) || [];
    coins.slice(0, 2).forEach(function (coin) {
      var ch = coin.change_pct_krw != null ? coin.change_pct_krw : coin.change_pct_24h;
      var spark = (coin.spark_7d || []).map(function (v, i) { return [i, v]; });
      var item = { id: coin.id, name: coin.name, price: coin.price_krw || coin.price_usd, change_pct: ch, change: 0, series: spark };
      var c = el("div", { class: "card stat" });
      c.innerHTML = '<div class="label"><span>' + esc(coin.name) + '</span></div><div class="value num">' + esc(coin.price_krw ? fmtKrw(coin.price_krw) : fmtUsd(coin.price_usd)) +
        '</div><div class="delta ' + dir(ch) + '"><span class="num">' + arrow(ch) + " " + fmtPct(ch) + " (24시간)</span></div>";
      c.appendChild(lineChart(spark, { width: 200, height: 46, colorByTrend: true, area: false, label: coin.name, fmtLabel: function () { return "7일 추이"; }, fmtValue: fmtUsd }));
      g.appendChild(c);
      void item;
    });
    macro.appendChild(g);
    app.appendChild(macro);

    var cats = el("div", { class: "section" });
    cats.appendChild(sectionHead("분야별 한눈에", dateNote));
    var cg = el("div", { class: "grid three" });
    ["stock", "crypto", "economy", "domestic", "politics_kr", "politics_world"].forEach(function (cat) { cg.appendChild(catSummaryCard(cat)); });
    cats.appendChild(cg);
    app.appendChild(cats);
  }

  function renderStock() {
    app.innerHTML = "";
    app.appendChild(sectionHead("주가지수", "카드를 누르면 그래프가 바뀝니다"));
    app.appendChild(indexChartCard(["kospi", "kosdaq", "sp500", "nasdaq", "dow", "nikkei"]));
    app.appendChild(postsSection("stock", "AI 주식 요약"));
    app.appendChild(newsBlock("stock", "증시 뉴스"));
  }
  function renderCrypto() {
    app.innerHTML = "";
    app.appendChild(cryptoPanel());
    app.appendChild(postsSection("crypto", "AI 코인 요약"));
    app.appendChild(newsBlock("crypto", "코인 뉴스"));
  }
  function renderEconomy() {
    app.innerHTML = "";
    app.appendChild(sectionHead("환율 · 금리 · 원자재", "카드를 누르면 그래프가 바뀝니다"));
    app.appendChild(indexChartCard(["usdkrw", "us10y", "dxy", "gold", "wti", "vix"]));
    app.appendChild(newsBlock("economy", "경제 뉴스"));
    if (postsFor("economy").length) app.appendChild(postsSection("economy", "AI 경제 요약"));
  }
  function renderDomestic() {
    app.innerHTML = "";
    app.appendChild(newsBlock("domestic", "국내 이슈"));
    if (postsFor("domestic").length) app.appendChild(postsSection("domestic", "AI 요약"));
  }
  function renderPolitics() {
    app.innerHTML = "";
    var sub = el("div", { class: "seg subtabs", role: "group", "aria-label": "정치 분야" });
    [["all", "전체"], ["kr", "국내"], ["world", "국제"]].forEach(function (s) {
      var b = el("button", { type: "button", "aria-pressed": String(state.politicsSub === s[0]) }, s[1]);
      b.addEventListener("click", function () { state.politicsSub = s[0]; renderPolitics(); });
      sub.appendChild(b);
    });
    app.appendChild(sub);
    if (state.politicsSub !== "world") {
      app.appendChild(newsBlock("politics_kr", "국내 정치"));
      if (postsFor("politics_kr").length) app.appendChild(postsSection("politics_kr", "AI 국내 정치 요약"));
    }
    if (state.politicsSub !== "kr") {
      app.appendChild(newsBlock("politics_world", "국제 정치"));
      app.appendChild(postsSection("politics_world", "AI 국제·지정학 요약"));
    }
  }

  function route() {
    var r = (location.hash || "#home").slice(1);
    if (!TABS.some(function (t) { return t.id === r; })) r = "home";
    renderTabs(r);
    if (!state.latest) return;
    hideTip();
    ({ home: renderHome, stock: renderStock, crypto: renderCrypto, economy: renderEconomy, domestic: renderDomestic, politics: renderPolitics }[r])();
    window.scrollTo({ top: 0 });
  }

  // ------------------------------------------------------------ 시작
  function fetchJSON(path) {
    return fetch(DATA + path + "?v=" + Math.floor(Date.now() / 300000)).then(function (r) {
      if (!r.ok) throw new Error(r.status);
      return r.json();
    });
  }

  function setupDates() {
    var sel = document.getElementById("dateSelect");
    sel.innerHTML = '<option value="">최신</option>';
    state.dates.forEach(function (d) {
      var o = el("option", { value: d.date }, esc(fmtDateLabel(d.date)) + (d.posts ? " · 요약 " + d.posts : ""));
      sel.appendChild(o);
    });
    sel.addEventListener("change", function () {
      var v = sel.value;
      if (!v) { state.archive = null; state.date = null; route(); return; }
      fetchJSON("archive/" + v + ".json").then(function (a) { state.archive = a; state.date = v; route(); })
        .catch(function () { alert("이 날짜의 기록을 불러오지 못했습니다."); });
    });
  }

  function setupTheme() {
    document.getElementById("themeToggle").addEventListener("click", function () {
      var cur = document.documentElement.getAttribute("data-theme");
      var dark = cur ? cur === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
      var next = dark ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      localStorage.setItem("theme", next);
    });
  }

  setupTheme();
  window.addEventListener("hashchange", route);
  window.addEventListener("scroll", hideTip, { passive: true });
  renderTabs((location.hash || "#home").slice(1));

  fetchJSON("latest.json").then(function (latest) {
    state.latest = latest;
    document.getElementById("updated").textContent = "업데이트 " + fmtDateTime(latest.updated_at);
    if (latest.telegram_channel) document.getElementById("tgLink").href = "https://t.me/" + encodeURIComponent(latest.telegram_channel);
    renderTicker();
    route();
    return fetchJSON("archive/index.json").then(function (idx) { state.dates = idx.dates || []; setupDates(); }).catch(function () { setupDates(); });
  }).catch(function () {
    app.innerHTML = '<div class="empty">데이터를 아직 만들지 못했습니다. 잠시 뒤 다시 열어 주세요.</div>';
  });
})();
