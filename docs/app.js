(() => {
  "use strict";

  const EVENT_END_EPOCH = Math.floor(new Date("2026-12-31T19:59:59+09:00").getTime() / 1000);
  const LIVE_ENDPOINTS = {
    cute: "https://public-api.showroom-cdn.com/gift_ranking/1381?limit=500",
    cool: "https://public-api.showroom-cdn.com/gift_ranking/1382?limit=500",
  };

  // Distinct, readable member color palette
  const PALETTE = [
    "#f472b6", // pink
    "#38bdf8", // sky
    "#fbbf24", // amber
    "#34d399", // emerald
    "#a78bfa", // violet
    "#fb7185", // rose
    "#2dd4bf", // teal
    "#fb923c", // orange
    "#818cf8", // indigo
    "#a3e635", // lime
    "#e879f9", // fuchsia
    "#94a3b8", // slate
  ];

  const state = {
    division: "cute", // "cute" | "cool"
    mode: "hourly", // "hourly" | "daily" | "quarter" | "cumulative"
    range: "24h",
    chartStyle: "bar", // "bar" | "stacked" | "line"
    breakdownMode: "hourly", // "hourly" | "daily"
    history: null,
    latest: null,
    liveSnapshot: null,
    liveMap: { cute: {}, cool: {} }, // roomId -> { is_live, rank, score }
    selectedByDiv: { cute: null, cool: null }, // Set<string>
    memberColorMap: new Map(),
    chartInstance: null,
    autoRefreshTimer: null,
    isLoading: false,
  };

  // ---- JST Formatting Helpers (timezone-independent via UTC+9 shift) ----
  function jstDateParts(epochSec) {
    const d = new Date((epochSec + 9 * 3600) * 1000);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    const h = String(d.getUTCHours()).padStart(2, "0");
    const min = String(d.getUTCMinutes()).padStart(2, "0");
    return { y, m, day, h, min };
  }

  function fmtDateKey(epochSec) {
    const p = jstDateParts(epochSec);
    return `${p.y}-${p.m}-${p.day}`;
  }

  function fmtHourKey(epochSec) {
    const p = jstDateParts(epochSec);
    return `${p.y}-${p.m}-${p.day} ${p.h}:00`;
  }

  function fmtShortTime(epochSec) {
    const p = jstDateParts(epochSec);
    return `${p.m}/${p.day} ${p.h}:${p.min}`;
  }

  function fmtHourLabel(hourKey) {
    // "2026-12-24 01:00" -> "12/24 01時"
    const [, md, hm] = hourKey.match(/^\d{4}-(\d{2}-\d{2}) (\d{2}):\d{2}$/) || [];
    return md ? `${md.replace("-", "/")} ${hm}時` : hourKey;
  }

  function fmtDayLabel(dateKey) {
    // "2026-12-24" -> "12/24(木)"
    const [y, m, d] = dateKey.split("-").map(Number);
    const dow = ["日", "月", "火", "水", "木", "金", "土"][new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    return `${String(m).padStart(2, "0")}/${String(d).padStart(2, "0")}(${dow})`;
  }

  function fmtNum(n) {
    return Number(n || 0).toLocaleString("ja-JP");
  }

  function fmtDelta(n) {
    const val = Number(n || 0);
    if (val > 0) return `+${fmtNum(val)}`;
    if (val < 0) return `${fmtNum(val)}`;
    return "0";
  }

  function extractShortName(roomName, urlKey) {
    const cleaned = String(roomName || "").replace(/\s*[（(].*?[）)]\s*/g, "").trim();
    if (cleaned) return cleaned;
    if (urlKey) return String(urlKey).split("_")[0];
    return String(roomName || "Unknown");
  }

  function assignColors(members) {
    const ids = Object.keys(members).sort((a, b) => Number(a) - Number(b));
    ids.forEach((id) => {
      if (!state.memberColorMap.has(id)) {
        const idx = state.memberColorMap.size % PALETTE.length;
        state.memberColorMap.set(id, PALETTE[idx]);
      }
    });
  }

  function getColor(rid) {
    if (!state.memberColorMap.has(rid)) {
      state.memberColorMap.set(rid, PALETTE[state.memberColorMap.size % PALETTE.length]);
    }
    return state.memberColorMap.get(rid);
  }

  // ---- Data Loading ----
  async function fetchJsonSafe(url) {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function loadAllData() {
    if (state.isLoading) return;
    state.isLoading = true;
    const refreshBtn = document.getElementById("refreshBtn");
    if (refreshBtn) refreshBtn.disabled = true;

    const bust = `t=${Date.now()}`;
    try {
      const [historyRes, latestRes] = await Promise.allSettled([
        fetchJsonSafe(`data/history.json?${bust}`),
        fetchJsonSafe(`data/latest.json?${bust}`),
      ]);

      if (historyRes.status === "fulfilled") {
        state.history = historyRes.value;
      } else {
        console.warn("history.json unavailable:", historyRes.reason);
        state.history = state.history || { members: {}, snapshots: [] };
      }

      if (latestRes.status === "fulfilled") {
        state.latest = latestRes.value;
      }

      // Also fetch real-time SHOWROOM public API directly in browser
      const [cuteLive, coolLive] = await Promise.allSettled([
        fetchJsonSafe(LIVE_ENDPOINTS.cute),
        fetchJsonSafe(LIVE_ENDPOINTS.cool),
      ]);

      const nowEpoch = Math.floor(Date.now() / 1000);
      if (cuteLive.status === "fulfilled" && coolLive.status === "fulfilled") {
        const members = state.history.members || {};
        const buildDiv = (payload, divName) => {
          const scores = {};
          const liveInfo = {};
          for (const item of payload.ranking_list || []) {
            const room = item.room || {};
            const rid = String(item.room_id || room.id);
            const score = Number(item.score || 0);
            scores[rid] = score;
            liveInfo[rid] = {
              rank: Number(item.rank || 0),
              score,
              is_live: Boolean(room.is_live),
              follower_num: Number(room.follower_num || 0),
            };
            members[rid] = {
              room_id: Number(rid),
              name: room.name || members[rid]?.name || rid,
              short_name: extractShortName(room.name, room.url_key),
              url_key: room.url_key || members[rid]?.url_key || "",
              image_url: room.image_url || members[rid]?.image_url || "",
            };
          }
          state.liveMap[divName] = liveInfo;
          return {
            total: Number(payload.total_score ?? Object.values(scores).reduce((a, b) => a + b, 0)),
            scores,
          };
        };

        state.liveSnapshot = {
          ts: new Date(nowEpoch * 1000).toISOString(),
          epoch: nowEpoch,
          isLivePoint: true,
          cute: buildDiv(cuteLive.value, "cute"),
          cool: buildDiv(coolLive.value, "cool"),
        };
        document.getElementById("liveUpdatedAt").textContent = fmtShortTime(nowEpoch) + " JST";
        document.getElementById("liveDot").classList.remove("offline");
      } else {
        state.liveSnapshot = null;
        document.getElementById("liveUpdatedAt").textContent = "取得待機中";
        document.getElementById("liveDot").classList.add("offline");
      }

      // Fallback liveMap from latest.json if direct LIVE API failed
      if (!state.liveSnapshot && state.latest) {
        for (const div of ["cute", "cool"]) {
          const map = {};
          for (const item of state.latest[div]?.ranking || []) {
            map[String(item.room_id)] = {
              rank: item.rank,
              score: item.score,
              is_live: Boolean(item.is_live),
              follower_num: item.follower_num || 0,
            };
          }
          state.liveMap[div] = map;
        }
      }

      const savedSnaps = state.history?.snapshots || [];
      if (savedSnaps.length > 0) {
        document.getElementById("savedUpdatedAt").textContent =
          fmtShortTime(savedSnaps[savedSnaps.length - 1].epoch) + " JST";
      } else {
        document.getElementById("savedUpdatedAt").textContent = "未記録";
      }

      assignColors(state.history.members || {});
      renderAll();
    } finally {
      state.isLoading = false;
      if (refreshBtn) refreshBtn.disabled = false;
    }
  }

  // ---- Combine saved snapshots + live snapshot ----
  function getEffectiveSnapshots() {
    const saved = (state.history?.snapshots || []).slice().sort((a, b) => a.epoch - b.epoch);
    if (!state.liveSnapshot) return saved;

    if (saved.length === 0) return [state.liveSnapshot];
    const last = saved[saved.length - 1];
    // Append live point if it's newer by at least 20 seconds or has different totals
    const changed =
      state.liveSnapshot.cute.total !== last.cute.total ||
      state.liveSnapshot.cool.total !== last.cool.total;
    if (state.liveSnapshot.epoch - last.epoch >= 20 || changed) {
      return [...saved, state.liveSnapshot];
    }
    return saved;
  }

  function getSortedMembersForDivision(div, snapshots) {
    const members = state.history?.members || {};
    const latestSnap = snapshots[snapshots.length - 1];
    const latestScores = latestSnap?.[div]?.scores || {};

    // Include every member who has appeared in any snapshot for this division
    const idSet = new Set(Object.keys(latestScores));
    for (const s of snapshots) {
      for (const rid of Object.keys(s[div]?.scores || {})) {
        idSet.add(rid);
      }
    }

    const list = Array.from(idSet).map((rid) => {
      const meta = members[rid] || {
        room_id: Number(rid),
        name: rid,
        short_name: rid,
        url_key: "",
        image_url: "",
      };
      const live = state.liveMap[div]?.[rid];
      const score = latestScores[rid] ?? 0;
      return {
        rid,
        ...meta,
        score,
        is_live: live?.is_live || false,
        color: getColor(rid),
      };
    });

    list.sort((a, b) => b.score - a.score || Number(a.rid) - Number(b.rid));
    list.forEach((m, i) => {
      m.rank = i + 1;
    });
    return list;
  }

  function ensureSelection(div, members) {
    if (!state.selectedByDiv[div]) {
      // Default: select top 5 (or all if <= 6)
      const defaultCount = members.length <= 6 ? members.length : 5;
      state.selectedByDiv[div] = new Set(members.slice(0, defaultCount).map((m) => m.rid));
    }
    return state.selectedByDiv[div];
  }

  // ---- Aggregation Engine (Midpoint attribution guarantees exact sum consistency) ----
  function buildAnalytics(div, snapshots, members) {
    const memberIds = members.map((m) => m.rid);
    const intervals = []; // { startEpoch, endEpoch, midEpoch, mins, label, gains: {rid: delta}, totalGain }
    const hourlyMap = new Map(); // hourKey -> { key, label, gains: {}, totalGain }
    const dailyMap = new Map(); // dateKey -> { key, label, gains: {}, totalGain }

    const initBucket = (key, label) => {
      const gains = {};
      memberIds.forEach((id) => (gains[id] = 0));
      return { key, label, gains, totalGain: 0 };
    };

    for (let i = 1; i < snapshots.length; i++) {
      const prev = snapshots[i - 1];
      const curr = snapshots[i];
      const prevScores = prev[div]?.scores || {};
      const currScores = curr[div]?.scores || {};

      const midEpoch = Math.floor((prev.epoch + curr.epoch) / 2);
      const mins = Math.max(1, Math.round((curr.epoch - prev.epoch) / 60));

      const hourKey = fmtHourKey(midEpoch);
      const dateKey = fmtDateKey(midEpoch);

      if (!hourlyMap.has(hourKey)) {
        hourlyMap.set(hourKey, initBucket(hourKey, fmtHourLabel(hourKey)));
      }
      if (!dailyMap.has(dateKey)) {
        dailyMap.set(dateKey, initBucket(dateKey, fmtDayLabel(dateKey)));
      }

      const hBucket = hourlyMap.get(hourKey);
      const dBucket = dailyMap.get(dateKey);

      const intervalGains = {};
      let intervalTotal = 0;

      for (const rid of memberIds) {
        const p = Number(prevScores[rid] || 0);
        const c = Number(currScores[rid] || 0);
        const delta = Math.max(0, c - p);
        intervalGains[rid] = delta;
        intervalTotal += delta;
        hBucket.gains[rid] += delta;
        dBucket.gains[rid] += delta;
      }

      hBucket.totalGain += intervalTotal;
      dBucket.totalGain += intervalTotal;

      intervals.push({
        startEpoch: prev.epoch,
        endEpoch: curr.epoch,
        midEpoch,
        mins,
        isLivePoint: Boolean(curr.isLivePoint),
        label: fmtShortTime(curr.epoch),
        gains: intervalGains,
        totalGain: intervalTotal,
      });
    }

    const hourly = Array.from(hourlyMap.values()).sort((a, b) => a.key.localeCompare(b.key));
    const daily = Array.from(dailyMap.values()).sort((a, b) => a.key.localeCompare(b.key));

    // Recent gains per member (15m, 1h, today)
    const latestEpoch = snapshots.length ? snapshots[snapshots.length - 1].epoch : 0;
    const todayKey = latestEpoch ? fmtDateKey(latestEpoch) : "";
    const todayBucket = dailyMap.get(todayKey);

    const findBaseScoreAt = (targetEpoch) => {
      if (snapshots.length < 2) return null;
      // Pick snapshot closest to targetEpoch (preferring <= targetEpoch)
      let best = snapshots[0];
      for (const s of snapshots) {
        if (s.epoch <= targetEpoch) best = s;
        else break;
      }
      return best;
    };

    const latestSnap = snapshots[snapshots.length - 1];
    const base15m = snapshots.length >= 2 ? findBaseScoreAt(latestEpoch - 15 * 60) : null;
    const base1h = snapshots.length >= 2 ? findBaseScoreAt(latestEpoch - 60 * 60) : null;

    const recentStats = {};
    for (const rid of memberIds) {
      const cur = Number(latestSnap?.[div]?.scores?.[rid] || 0);
      const gain15m = base15m ? Math.max(0, cur - Number(base15m[div]?.scores?.[rid] || 0)) : null;
      const gain1h = base1h ? Math.max(0, cur - Number(base1h[div]?.scores?.[rid] || 0)) : null;
      const gainToday = todayBucket ? todayBucket.gains[rid] : null;
      recentStats[rid] = { gain15m, gain1h, gainToday };
    }

    return {
      intervals,
      hourly,
      daily,
      todayKey,
      todayTotalGain: todayBucket ? todayBucket.totalGain : 0,
      recentStats,
    };
  }

  // ---- Range Selector Options per Mode ----
  function syncRangeOptions() {
    const sel = document.getElementById("rangeSelect");
    const rangeControl = document.getElementById("rangeControl");
    const styleControl = document.getElementById("chartStyleControl");
    let options = [];

    if (state.mode === "hourly") {
      options = [
        { value: "24h", label: "直近24時間" },
        { value: "48h", label: "直近48時間" },
        { value: "all", label: "全期間" },
      ];
      rangeControl.style.display = "inline-flex";
      styleControl.style.display = "inline-flex";
    } else if (state.mode === "daily") {
      options = [{ value: "all", label: "全期間" }];
      rangeControl.style.display = "none";
      styleControl.style.display = "inline-flex";
    } else if (state.mode === "quarter") {
      options = [
        { value: "6h", label: "直近6時間" },
        { value: "12h", label: "直近12時間" },
        { value: "24h", label: "直近24時間" },
        { value: "all", label: "全期間" },
      ];
      rangeControl.style.display = "inline-flex";
      styleControl.style.display = "inline-flex";
    } else {
      options = [
        { value: "24h", label: "直近24時間" },
        { value: "48h", label: "直近48時間" },
        { value: "all", label: "全期間" },
      ];
      rangeControl.style.display = "inline-flex";
      styleControl.style.display = "none";
    }

    const validValues = options.map((o) => o.value);
    if (!validValues.includes(state.range)) {
      state.range = options[0].value;
    }

    sel.innerHTML = options
      .map((o) => `<option value="${o.value}" ${o.value === state.range ? "selected" : ""}>${o.label}</option>`)
      .join("");
  }

  // ---- Rendering ----
  function renderCountdown() {
    const el = document.getElementById("countdownBadge");
    const nowSec = Math.floor(Date.now() / 1000);
    const diff = EVENT_END_EPOCH - nowSec;
    if (diff <= 0) {
      el.textContent = "イベント終了（12/31 19:59）";
      return;
    }
    const days = Math.floor(diff / 86400);
    const hours = Math.floor((diff % 86400) / 3600);
    const mins = Math.floor((diff % 3600) / 60);
    el.textContent = `終了まで あと ${days}日 ${hours}時間 ${mins}分`;
  }

  function renderDivisionPreviews(snapshots) {
    for (const div of ["cute", "cool"]) {
      const members = getSortedMembersForDivision(div, snapshots);
      const previewEl = document.getElementById(`${div}LeaderPreview`);
      if (!members.length) {
        previewEl.textContent = "データなし";
        continue;
      }
      const top = members[0];
      const second = members[1];
      const gap = second ? ` / 2位差 +${fmtNum(top.score - second.score)}` : "";
      previewEl.textContent = `1位 ${top.short_name} ${fmtNum(top.score)}pt${gap}`;
    }
  }

  function renderKpis(div, snapshots, members, analytics) {
    const top = members[0];
    const second = members[1];
    const latestSnap = snapshots[snapshots.length - 1];
    const total = latestSnap?.[div]?.total ?? members.reduce((s, m) => s + m.score, 0);

    document.getElementById("kpiLeaderName").textContent = top ? `👑 ${top.short_name}` : "-";
    document.getElementById("kpiLeaderScore").textContent = top
      ? `${fmtNum(top.score)} pt${top.is_live ? " 🔴 LIVE中" : ""}`
      : "-";

    if (top && second) {
      document.getElementById("kpiLeadGap").textContent = `${fmtNum(top.score - second.score)} pt`;
      document.getElementById("kpiSecondName").textContent = `2位: ${second.short_name} (${fmtNum(second.score)} pt)`;
    } else {
      document.getElementById("kpiLeadGap").textContent = "-";
      document.getElementById("kpiSecondName").textContent = "-";
    }

    document.getElementById("kpiTotalScore").textContent = `${fmtNum(total)} pt`;
    document.getElementById("kpiTodayTotalDelta").textContent =
      snapshots.length >= 2
        ? `本日合計上昇: ${fmtDelta(analytics.todayTotalGain)} pt`
        : "次の更新から本日上昇量を集計";

    const savedCount = state.history?.snapshots?.length || 0;
    document.getElementById("kpiSnapCount").textContent = `${fmtNum(savedCount)} 回`;
    if (snapshots.length > 0) {
      document.getElementById("kpiRecordRange").textContent =
        `記録開始: ${fmtShortTime(snapshots[0].epoch)}`;
    } else {
      document.getElementById("kpiRecordRange").textContent = "記録待機中";
    }
  }

  function renderMemberChips(div, members) {
    const selected = ensureSelection(div, members);
    const container = document.getElementById("memberChips");
    container.innerHTML = members
      .map((m) => {
        const isSel = selected.has(m.rid);
        return `
          <button
            type="button"
            class="member-chip ${isSel ? "selected" : ""}"
            data-rid="${m.rid}"
            style="--chip-color: ${m.color}"
          >
            <span class="chip-swatch"></span>
            <span>${m.rank}. ${m.short_name}</span>
          </button>
        `;
      })
      .join("");

    container.querySelectorAll(".member-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rid = btn.getAttribute("data-rid");
        if (selected.has(rid)) selected.delete(rid);
        else selected.add(rid);
        renderAll();
      });
    });
  }

  function renderChart(div, snapshots, members, analytics) {
    const selected = ensureSelection(div, members);
    const activeMembers = members.filter((m) => selected.has(m.rid));
    const emptyOverlay = document.getElementById("emptyOverlay");
    const emptyMessage = document.getElementById("emptyMessage");
    const chartNote = document.getElementById("chartNote");

    let labels = [];
    let datasets = [];
    let chartType = state.chartStyle === "line" ? "line" : "bar";
    let stacked = state.chartStyle === "stacked";
    let yTitle = "上昇ポイント (pt)";

    const startTimeStr = snapshots.length ? fmtShortTime(snapshots[0].epoch) : "-";

    if (state.mode === "hourly") {
      let rows = analytics.hourly;
      if (state.range === "24h") rows = rows.slice(-24);
      else if (state.range === "48h") rows = rows.slice(-48);

      labels = rows.map((r) => r.label);
      datasets = activeMembers.map((m) => ({
        label: m.short_name,
        data: rows.map((r) => r.gains[m.rid] || 0),
        backgroundColor: chartType === "line" ? m.color + "33" : m.color + "cc",
        borderColor: m.color,
        borderWidth: chartType === "line" ? 2.5 : 1,
        borderRadius: chartType === "bar" ? 4 : 0,
        tension: 0.25,
        pointRadius: chartType === "line" ? 3 : 0,
      }));
      chartNote.textContent = `※ 1時間ごとの増加ポイント（JST）。計測開始（${startTimeStr}）以降のデータを集計しています。`;
    } else if (state.mode === "daily") {
      const rows = analytics.daily;
      labels = rows.map((r) => r.label);
      datasets = activeMembers.map((m) => ({
        label: m.short_name,
        data: rows.map((r) => r.gains[m.rid] || 0),
        backgroundColor: chartType === "line" ? m.color + "33" : m.color + "cc",
        borderColor: m.color,
        borderWidth: chartType === "line" ? 2.5 : 1,
        borderRadius: chartType === "bar" ? 5 : 0,
        tension: 0.2,
        pointRadius: chartType === "line" ? 4 : 0,
      }));
      chartNote.textContent = `※ 日別の増加ポイント（JST 00:00〜24:00基準）。初日は計測開始（${startTimeStr}）以降の増加分です。`;
    } else if (state.mode === "quarter") {
      let rows = analytics.intervals;
      const latestEpoch = snapshots.length ? snapshots[snapshots.length - 1].epoch : 0;
      const hoursMap = { "6h": 6, "12h": 12, "24h": 24 };
      if (hoursMap[state.range]) {
        const cutoff = latestEpoch - hoursMap[state.range] * 3600;
        rows = rows.filter((r) => r.endEpoch >= cutoff);
      }
      labels = rows.map((r) => r.label + (r.isLivePoint ? " (LIVE)" : ""));
      datasets = activeMembers.map((m) => ({
        label: m.short_name,
        data: rows.map((r) => r.gains[m.rid] || 0),
        backgroundColor: chartType === "line" ? m.color + "33" : m.color + "cc",
        borderColor: m.color,
        borderWidth: chartType === "line" ? 2 : 1,
        borderRadius: chartType === "bar" ? 3 : 0,
        tension: 0.2,
        pointRadius: chartType === "line" ? 2.5 : 0,
      }));
      chartNote.textContent = `※ 各取得間隔（約15分ごと）の増加ポイント。配信中の勢いを細かく確認できます。`;
    } else {
      // cumulative
      chartType = "line";
      stacked = false;
      yTitle = "累計ポイント (pt)";
      let snaps = snapshots;
      const latestEpoch = snapshots.length ? snapshots[snapshots.length - 1].epoch : 0;
      if (state.range === "24h") snaps = snapshots.filter((s) => s.epoch >= latestEpoch - 24 * 3600);
      else if (state.range === "48h") snaps = snapshots.filter((s) => s.epoch >= latestEpoch - 48 * 3600);

      labels = snaps.map((s) => fmtShortTime(s.epoch) + (s.isLivePoint ? " (LIVE)" : ""));
      datasets = activeMembers.map((m) => ({
        label: m.short_name,
        data: snaps.map((s) => Number(s[div]?.scores?.[m.rid] || 0)),
        backgroundColor: m.color + "22",
        borderColor: m.color,
        borderWidth: 2.5,
        tension: 0.18,
        pointRadius: snaps.length > 60 ? 0 : 3,
        pointHoverRadius: 5,
      }));
      chartNote.textContent = `※ 累計獲得ポイントの推移（JST）。メンバーチップで比較したいメンバーだけ表示できます。`;
    }

    const hasChartData = labels.length > 0 && datasets.length > 0;
    if (!hasChartData) {
      emptyOverlay.classList.remove("hidden");
      if (activeMembers.length === 0) {
        emptyMessage.textContent = "メンバーが選択されていません。上のチップから表示したいメンバーを選んでください。";
      } else {
        emptyMessage.textContent =
          "記録開始直後のため差分データがまだありません。15分ごとのGitHub Actions更新（または60秒後のLIVE更新）で自動的にグラフが描かれます。";
      }
    } else {
      emptyOverlay.classList.add("hidden");
    }

    const ctx = document.getElementById("mainChart").getContext("2d");
    if (state.chartInstance) {
      state.chartInstance.destroy();
    }

    state.chartInstance = new Chart(ctx, {
      type: chartType,
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          mode: "index",
          intersect: false,
        },
        plugins: {
          legend: {
            position: "bottom",
            labels: {
              color: "#cbd5e1",
              boxWidth: 12,
              padding: 14,
              font: { size: 12, family: "Inter, 'Noto Sans JP', sans-serif" },
            },
          },
          tooltip: {
            backgroundColor: "rgba(15, 17, 24, 0.95)",
            borderColor: "rgba(255, 255, 255, 0.14)",
            borderWidth: 1,
            padding: 12,
            titleColor: "#f8fafc",
            bodyColor: "#e2e8f0",
            callbacks: {
              label(ctxItem) {
                const v = ctxItem.parsed.y ?? 0;
                const prefix = state.mode === "cumulative" ? "" : "+";
                return ` ${ctxItem.dataset.label}: ${prefix}${fmtNum(v)} pt`;
              },
              footer(items) {
                if (state.mode === "cumulative" || items.length <= 1) return "";
                const sum = items.reduce((acc, it) => acc + (it.parsed.y || 0), 0);
                return `選択メンバー合計: +${fmtNum(sum)} pt`;
              },
            },
          },
        },
        scales: {
          x: {
            stacked,
            ticks: {
              color: "#9aa3b8",
              maxRotation: 45,
              autoSkip: true,
              maxTicksLimit: 16,
              font: { size: 11 },
            },
            grid: {
              color: "rgba(255, 255, 255, 0.05)",
            },
          },
          y: {
            stacked,
            beginAtZero: state.mode !== "cumulative",
            title: {
              display: true,
              text: yTitle,
              color: "#9aa3b8",
              font: { size: 11 },
            },
            ticks: {
              color: "#9aa3b8",
              callback: (v) => fmtNum(v),
            },
            grid: {
              color: "rgba(255, 255, 255, 0.07)",
            },
          },
        },
      },
    });
  }

  function renderRankingTable(members, analytics) {
    const tbody = document.getElementById("rankingTbody");
    if (!members.length) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--text-muted)">データがありません</td></tr>`;
      return;
    }

    const topScore = members[0].score;
    const secondScore = members[1]?.score ?? 0;

    tbody.innerHTML = members
      .map((m) => {
        const stats = analytics.recentStats[m.rid] || {};
        const rankClass = m.rank <= 3 ? `rank-${m.rank}` : "";
        const rankLabel = m.rank === 1 ? "👑 1" : String(m.rank);

        let gapHtml = "-";
        if (m.rank === 1 && members.length > 1) {
          gapHtml = `<span class="gap-lead">+${fmtNum(m.score - secondScore)} (リード)</span>`;
        } else if (m.rank > 1) {
          gapHtml = `<span class="gap-behind">-${fmtNum(topScore - m.score)}</span>`;
        }

        const fmtCellDelta = (val) => {
          if (val === null || val === undefined) return `<span class="delta-zero">-</span>`;
          if (val > 0) return `<span class="delta-pos">+${fmtNum(val)}</span>`;
          return `<span class="delta-zero">0</span>`;
        };

        const roomUrl = m.url_key
          ? `https://www.showroom-live.com/r/${encodeURIComponent(m.url_key)}`
          : `https://www.showroom-live.com/room/profile?room_id=${m.room_id}`;

        return `
          <tr>
            <td><span class="rank-pill ${rankClass}">${rankLabel}</span></td>
            <td>
              <div class="member-cell" style="--member-color:${m.color}">
                ${m.image_url ? `<img class="member-avatar" src="${m.image_url}" alt="" loading="lazy" />` : ""}
                <a class="member-link" href="${roomUrl}" target="_blank" rel="noopener noreferrer">${m.short_name}</a>
                ${m.is_live ? `<span class="live-badge">LIVE</span>` : ""}
              </div>
            </td>
            <td class="num score-main">${fmtNum(m.score)} <small style="color:var(--text-muted);font-weight:500">pt</small></td>
            <td class="num">${gapHtml}</td>
            <td class="num">${fmtCellDelta(stats.gain15m)}</td>
            <td class="num">${fmtCellDelta(stats.gain1h)}</td>
            <td class="num">${fmtCellDelta(stats.gainToday)}</td>
          </tr>
        `;
      })
      .join("");
  }

  function renderBreakdownTable(members, analytics) {
    const thead = document.getElementById("breakdownThead");
    const tbody = document.getElementById("breakdownTbody");
    const isHourly = state.breakdownMode === "hourly";
    const rows = (isHourly ? analytics.hourly : analytics.daily).slice().reverse();

    document.getElementById("breakdownTitle").textContent = isHourly
      ? "毎時の上昇量テーブル"
      : "毎日の上昇量テーブル";
    document.getElementById("breakdownDesc").textContent = isHourly
      ? "各時間帯（JST）のメンバー別増加ポイント（新しい順・最大48時間表示）"
      : "各日付（JST）のメンバー別増加ポイント（新しい順）";

    const displayRows = isHourly ? rows.slice(0, 48) : rows;

    thead.innerHTML = `
      <tr>
        <th>${isHourly ? "時間帯 (JST)" : "日付 (JST)"}</th>
        <th class="col-num">合計増加</th>
        ${members
          .map(
            (m) =>
              `<th class="col-num"><span style="color:${m.color}">●</span> ${m.short_name}</th>`
          )
          .join("")}
      </tr>
    `;

    if (!displayRows.length) {
      tbody.innerHTML = `<tr><td colspan="${members.length + 2}" style="text-align:center;color:var(--text-muted);padding:20px;">2点以上のスナップショットが記録されるとここに上昇量テーブルが表示されます</td></tr>`;
      return;
    }

    tbody.innerHTML = displayRows
      .map((r) => {
        const cols = members
          .map((m) => {
            const g = r.gains[m.rid] || 0;
            return `<td class="num ${g > 0 ? "delta-pos" : "delta-zero"}">${g > 0 ? "+" + fmtNum(g) : "0"}</td>`;
          })
          .join("");
        return `
          <tr>
            <td><strong>${r.label}</strong></td>
            <td class="num"><strong>${fmtDelta(r.totalGain)}</strong></td>
            ${cols}
          </tr>
        `;
      })
      .join("");
  }

  function renderAll() {
    document.body.setAttribute("data-theme", state.division);
    renderCountdown();

    const snapshots = getEffectiveSnapshots();
    renderDivisionPreviews(snapshots);

    const members = getSortedMembersForDivision(state.division, snapshots);
    const analytics = buildAnalytics(state.division, snapshots, members);

    syncRangeOptions();
    renderKpis(state.division, snapshots, members, analytics);
    renderMemberChips(state.division, members);
    renderChart(state.division, snapshots, members, analytics);
    renderRankingTable(members, analytics);
    renderBreakdownTable(members, analytics);
  }

  // ---- CSV Export ----
  function exportCsv() {
    const snapshots = getEffectiveSnapshots();
    const members = getSortedMembersForDivision(state.division, snapshots);
    const analytics = buildAnalytics(state.division, snapshots, members);

    let rows = [];
    let header = [];

    if (state.mode === "hourly" || state.mode === "daily") {
      const src = state.mode === "hourly" ? analytics.hourly : analytics.daily;
      header = [state.mode === "hourly" ? "hour_jst" : "date_jst", "total_gain", ...members.map((m) => m.short_name)];
      rows = src.map((r) => [r.key, r.totalGain, ...members.map((m) => r.gains[m.rid] || 0)]);
    } else if (state.mode === "quarter") {
      header = ["end_time_jst", "interval_mins", "total_gain", ...members.map((m) => m.short_name)];
      rows = analytics.intervals.map((r) => [
        fmtShortTime(r.endEpoch),
        r.mins,
        r.totalGain,
        ...members.map((m) => r.gains[m.rid] || 0),
      ]);
    } else {
      header = ["time_jst", "total_score", ...members.map((m) => m.short_name)];
      rows = snapshots.map((s) => [
        fmtShortTime(s.epoch),
        s[state.division]?.total || 0,
        ...members.map((m) => s[state.division]?.scores?.[m.rid] || 0),
      ]);
    }

    const csv =
      "\uFEFF" +
      [header, ...rows]
        .map((cols) => cols.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","))
        .join("\r\n");

    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ws_bis_${state.division}_${state.mode}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ---- Event Listeners ----
  function setupEvents() {
    document.querySelectorAll(".division-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        state.division = tab.getAttribute("data-division");
        document.querySelectorAll(".division-tab").forEach((t) => {
          const active = t === tab;
          t.classList.toggle("active", active);
          t.setAttribute("aria-selected", String(active));
        });
        renderAll();
      });
    });

    document.querySelectorAll(".mode-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        state.mode = tab.getAttribute("data-mode");
        document.querySelectorAll(".mode-tab").forEach((t) => t.classList.toggle("active", t === tab));
        if (state.mode === "hourly" || state.mode === "daily") {
          state.breakdownMode = state.mode;
          document.querySelectorAll(".mini-tab").forEach((t) =>
            t.classList.toggle("active", t.getAttribute("data-breakdown") === state.breakdownMode)
          );
        }
        renderAll();
      });
    });

    document.getElementById("rangeSelect").addEventListener("change", (e) => {
      state.range = e.target.value;
      renderAll();
    });

    document.getElementById("chartStyleSelect").addEventListener("change", (e) => {
      state.chartStyle = e.target.value;
      renderAll();
    });

    document.querySelectorAll(".preset-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = btn.getAttribute("data-preset");
        const snapshots = getEffectiveSnapshots();
        const members = getSortedMembersForDivision(state.division, snapshots);
        if (preset === "top3") {
          state.selectedByDiv[state.division] = new Set(members.slice(0, 3).map((m) => m.rid));
        } else if (preset === "top5") {
          state.selectedByDiv[state.division] = new Set(members.slice(0, 5).map((m) => m.rid));
        } else if (preset === "all") {
          state.selectedByDiv[state.division] = new Set(members.map((m) => m.rid));
        } else {
          state.selectedByDiv[state.division] = new Set();
        }
        renderAll();
      });
    });

    document.querySelectorAll(".mini-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.breakdownMode = btn.getAttribute("data-breakdown");
        document.querySelectorAll(".mini-tab").forEach((t) => t.classList.toggle("active", t === btn));
        renderAll();
      });
    });

    document.getElementById("refreshBtn").addEventListener("click", () => loadAllData());
    document.getElementById("exportCsvBtn").addEventListener("click", exportCsv);

    const autoToggle = document.getElementById("autoRefreshToggle");
    const setupAutoRefresh = () => {
      if (state.autoRefreshTimer) {
        clearInterval(state.autoRefreshTimer);
        state.autoRefreshTimer = null;
      }
      if (autoToggle.checked) {
        state.autoRefreshTimer = setInterval(() => loadAllData(), 60 * 1000);
      }
    };
    autoToggle.addEventListener("change", setupAutoRefresh);
    setupAutoRefresh();

    setInterval(renderCountdown, 30 * 1000);
  }

  setupEvents();
  loadAllData();
})();
