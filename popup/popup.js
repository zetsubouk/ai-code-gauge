// 弹窗逻辑：渲染多供应商用量（GLM 智谱大陆 / OpenCode Go），额度卡片分段展示（用量一行、重置时间独立一行）；
// 每次打开强刷；错误显式暴露。

import { nf, fmtTime, fmtRemain, pctColor, pctState, clampPct, daysLeft, fmtDate } from "../shared/format.js";
import { LEVEL_NAMES, classifyWindow, isCreditLimit, THRESHOLDS } from "../shared/constants.js";
import { PROVIDER_MAP, orderedProviders, spanTargetId } from "../shared/providers.js";
import { lastDays, describeTrend, mergeHistory } from "../shared/history.js";
import { validateSettingsImport, validateHistoryImport } from "../shared/io.js";

const $ = (id) => document.getElementById(id);

const els = {
  setup: $("setup"), panel: $("panel"), provList: $("prov-list"),
  glmOn: $("f-glm-on"), glmKey: $("f-glm-key"), glmExpiry: $("f-glm-expiry"),
  goOn: $("f-go-on"), goKey: $("f-go-key"),
  dsOn: $("f-ds-on"), dsKey: $("f-ds-key"),
  mmOn: $("f-mm-on"), mmKey: $("f-mm-key"),
  fRefresh: $("f-refresh"), fCycle: $("f-cycle"), fNotify: $("f-notify"), btnSave: $("btn-save"), setupMsg: $("setup-msg"),
  btnExport: $("btn-export"), btnImport: $("btn-import"), fImport: $("f-import"), fExportKeys: $("f-export-keys"),
  planBadge: $("plan-badge"), planExpiry: $("plan-expiry"), goExpiry: $("go-expiry"), lastUpdated: $("last-updated"),
  statusBar: $("status-bar"), planErr: $("plan-err"),
  panes: $("panes"), paneGlm: $("pane-glm"), paneGo: $("pane-go"), paneDs: $("pane-ds"), paneMm: $("pane-mm"),
  glmStale: $("glm-stale"), goStale: $("go-stale"), dsStale: $("ds-stale"), mmStale: $("mm-stale"),
  limits: $("limits"), mcp: $("mcp-wrap"), goLimits: $("go-limits"), mmLimits: $("mm-limits"),
  dsCards: $("ds-cards"), dsState: $("ds-state"),
  btnSettings: $("btn-settings"), btnRefresh: $("btn-refresh"), btnBack: $("btn-back"),
  glmOpen: $("btn-glm-open"), goOpen: $("btn-go-open"), dsOpen: $("btn-ds-open"), mmOpen: $("btn-mm-open"),
  footRefresh: $("foot-refresh"),
};

// 面板顺序由设置 providerOrder 决定（分栏排列与徽章循环同源）；
// 设置页 ↑↓ 的调整先暂存于内存（stagedOrder），点「保存并查询」才落盘生效，返回面板或重进设置即丢弃
let stagedOrder = null;
async function getOrder() {
  if (stagedOrder) return stagedOrder.slice();
  const { providerOrder } = await chrome.storage.local.get(["providerOrder"]);
  return orderedProviders(providerOrder).map((p) => p.id);
}

function shortError(e) { return e && e.message ? e.message : (e || "未知错误"); }

// 刷新失败降级提示：该供应商本次拉取失败，展示的是上次成功数据（stale）
function setStaleNote(el, prov) {
  el.hidden = !(prov && prov.stale);
  if (prov && prov.stale) {
    const at = Number(prov.fetchedAt);
    el.textContent = at
      ? `本次刷新失败，显示 ${fmtTime(at)} 拉取的数据`
      : "本次刷新失败，显示上次成功拉取的数据";
  }
}

/* ---------- 额度卡片构建：动态文本一律 textContent/DOM 构建，仅静态 SVG 图标用 innerHTML ---------- */
const CLOCK_SVG = '<svg class="ic" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
const ACTIVITY_SVG = '<svg class="ic" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 8-6-16-3 8H2"/></svg>';

// 趋势行数值节点：文本为已格式化字符串，pct 数值仅用于 ≥warn/≥bad 变色（与进度条同口径）
function pctNode(text, pct) {
  const b = document.createElement("b");
  b.textContent = text;
  if (pct >= THRESHOLDS.bad) b.classList.add("bad");
  else if (pct >= THRESHOLDS.warn) b.classList.add("warn");
  return b;
}

// 用量行的一个分段：pre<strong>strong</strong>post
function metaSeg(pre, strong, post = "") {
  const span = document.createElement("span");
  if (pre) span.append(pre);
  if (strong) {
    const b = document.createElement("b");
    b.textContent = strong;
    span.appendChild(b);
  }
  if (post) span.append(post);
  return span;
}

// 卡片结构：名称+数值 / 进度条（带 aria）/ 用量行 / 重置行 / 近 7 日趋势
// value 提供时大数字显示该文本（如 ¥56.21）而非百分比；trend.money 为真时趋势行按金额渲染
function buildCard({ name, pct, value = null, money = false, metaSegs, resetText, trend = null }) {
  const pctInt = Math.round(pct);
  const state = pctState(pct);

  const top = document.createElement("div");
  top.className = "limit-top";
  const nameEl = document.createElement("span");
  nameEl.className = "limit-name";
  nameEl.textContent = name;
  const pctEl = document.createElement("span");
  if (value !== null) {
    pctEl.className = "limit-pct" + (money ? " money" : "") + state;
    pctEl.textContent = value;
  } else {
    pctEl.className = "limit-pct" + state;
    pctEl.append(String(pctInt));
    const small = document.createElement("small");
    small.textContent = "%";
    pctEl.appendChild(small);
  }
  top.append(nameEl, pctEl);

  const track = document.createElement("div");
  track.className = "limit-track";
  track.setAttribute("role", "progressbar");
  track.setAttribute("aria-valuemin", "0");
  track.setAttribute("aria-valuemax", "100");
  track.setAttribute("aria-valuenow", String(pctInt));
  track.setAttribute("aria-label", `${name}已用 ${pctInt}%`);
  const fill = document.createElement("div");
  fill.className = "limit-fill" + state;
  fill.style.width = pct + "%";
  track.appendChild(fill);

  const meta = document.createElement("div");
  meta.className = "limit-meta";
  metaSegs.forEach((seg, i) => {
    if (i) {
      const sep = document.createElement("span");
      sep.className = "sep";
      sep.textContent = "·";
      meta.appendChild(sep);
    }
    meta.appendChild(seg);
  });

  const reset = document.createElement("div");
  reset.className = "limit-reset";
  reset.innerHTML = CLOCK_SVG; // 静态图标常量
  const resetTextEl = document.createElement("span");
  resetTextEl.textContent = resetText;
  reset.appendChild(resetTextEl);

  const el = document.createElement("div");
  el.className = "limit";
  el.append(top, track);
  // 用量行无可展示内容时不追加，避免留下空行
  if (metaSegs.length) el.append(meta);
  el.append(reset);

  // 近 N 日趋势文字行（与重置行同构；无数据时整行隐藏）；money 模式按金额渲染（数值单位为分）
  if (trend) {
    const trendEl = document.createElement("div");
    trendEl.className = "limit-trend";
    trendEl.setAttribute("aria-hidden", "true");
    trendEl.innerHTML = ACTIVITY_SVG; // 静态图标常量
    const text = document.createElement("span");
    const unitText = (v) => (trend.money ? `${trend.symbol || "¥"}${(v / 100).toFixed(2)}` : `${v}%`);
    const colorPct = trend.money ? trend.colorPct : trend.today;
    if (trend.avg === null) {
      text.append("今日 ");
      text.appendChild(pctNode(unitText(trend.today), colorPct));
      text.append("（首日记录）");
    } else {
      text.append(`近 ${trend.days} 日日均 `);
      const avg = document.createElement("b");
      avg.textContent = unitText(trend.avg);
      text.appendChild(avg);
      const sep = document.createElement("span");
      sep.className = "sep";
      sep.textContent = "·";
      text.appendChild(sep);
      text.append("今日 ");
      text.appendChild(pctNode(unitText(trend.today), colorPct));
    }
    trendEl.appendChild(text);
    el.appendChild(trendEl);
  }
  return el;
}

/* ---------- GLM 额度卡片 ---------- */
function limitBar(limit, label, trend) {
  const pct = clampPct(limit.percentage);
  const used = Number(limit.currentValue || 0);
  const total = Number(limit.usage || 0);
  const remaining = limit.remaining;

  // 用量行：已用/总额/剩余聚合为一行，重置时间独立一行弱化展示
  const metaSegs = [];
  if (total && used) metaSegs.push(metaSeg("已用 ", nf(used), ` / ${nf(total)} 积分`));
  else if (used) metaSegs.push(metaSeg("已用 ", nf(used)));
  if (remaining !== undefined && remaining !== null) metaSegs.push(metaSeg("剩余 ", nf(remaining)));

  const resetText = limit.nextResetTime
    ? `${fmtRemain(limit.nextResetTime - Date.now())}后重置`
    : "";
  return buildCard({ name: label, pct, metaSegs, resetText, trend: describeTrend(trend) });
}

/* ---------- OpenCode Go 额度卡片（与 GLM 同构） ---------- */
function goBar(w, trend) {
  const pct = clampPct(w.percent);
  // Go 接口仅返回百分比，用量行展示已知档位的参考限额
  const metaSegs = w.limit ? [metaSeg("参考限额 ", `$${w.limit}`)] : [];
  const resetText = w.endTs
    ? `${fmtRemain(w.endTs - Date.now())}后重置`
    : "";
  return buildCard({ name: w.name, pct, metaSegs, resetText, trend: describeTrend(trend) });
}

/* ---------- MiniMax M Plan 额度卡片（百分比型，同 Go 卡片结构） ---------- */
// M Plan 接口只给已用百分比、无绝对额度值，故不展示参考限额；
// 官方 status=2 表示该窗口额度已用尽，作为客观信号显式提示
function mmBar(w, trend) {
  const pct = clampPct(w.percent);
  const metaSegs = w.status === 2 ? [metaSeg("状态 ", "额度已用尽")] : [];
  const resetText = w.endTs
    ? `${fmtRemain(w.endTs - Date.now())}后重置`
    : "";
  return buildCard({ name: w.name, pct, metaSegs, resetText, trend: describeTrend(trend) });
}

/* ---------- 按次明细（MCP 等）：仅接收非积分型条目（调用次数），单位固定「次」 ---------- */
function renderMcp(items, container) {
  container.textContent = "";
  for (const o of items) {
    const pct = clampPct(o.percentage);
    const total = Number(o.usage || 0);
    const row = document.createElement("div");
    row.className = "mcp-row";
    const left = document.createElement("span");
    left.className = "l";
    left.textContent = `${o.name || "MCP"}${total ? ` · ${Math.round(pct)}%` : ""}`;
    const right = document.createElement("span");
    right.className = "v";
    const used = document.createElement("b");
    used.style.color = pctColor(pct);
    used.textContent = nf(o.currentValue);
    right.append(used, ` / ${nf(total || "—")} 次`);
    row.append(left, right);
    container.appendChild(row);
  }
}

/* ---------- DeepSeek（余额型面板） ---------- */
// 货币符号随接口返回的 currency 显示（CNY ¥ / USD $，其他币种前缀 ISO 代码），不硬编码 ¥
const MONEY_SYMBOLS = { CNY: "¥", USD: "$" };
const moneySymbol = (cur) => MONEY_SYMBOLS[cur] || `${cur} `;
const fmtMoney = (n, symbol = "¥") => `${symbol}${Number(n).toFixed(2)}`;
const fmtDays = (n) => (n < 1 ? "不足 1" : n >= 99 ? "99+" : String(Math.round(n)));

// 近 7 日余额序列（单位分）→ 相邻记录日的日消耗（余额下降差值，充值日照跳过）
function dailySpends(cents) {
  const out = [];
  for (let i = 1; i < cents.length; i++) {
    const d = cents[i - 1].p - cents[i].p;
    if (d > 0) out.push(d);
  }
  return out;
}

function renderDs(ds, histDs) {
  els.dsCards.textContent = "";
  els.dsState.className = "state-pill " + (ds.isAvailable ? "ok" : "bad");
  els.dsState.textContent = ds.isAvailable ? "可用" : "余额不足";
  if (ds.error || typeof ds.total !== "number") {
    els.dsCards.innerHTML = `<div class="empty">DeepSeek 无余额数据。</div>`;
    return;
  }

  const symbol = moneySymbol(ds.currency); // 货币符号随接口返回的币种，非人民币账户不再误显 ¥
  const days = lastDays(histDs && histDs.balance, 7); // 余额序列，单位分
  const spends = dailySpends(days); // 日消耗序列，单位分
  const avgDailyCents = spends.length ? spends.reduce((a, b) => a + b, 0) / spends.length : null;
  const avgDaily = avgDailyCents === null ? null : avgDailyCents / 100;
  const spent = typeof ds.spentToday === "number" ? ds.spentToday : 0;
  const dayStart = typeof ds.dayStart === "number" && ds.dayStart > 0 ? ds.dayStart : ds.total;

  // 卡 1：账户余额（进度条为赠金占比，纯构成展示）
  els.dsCards.appendChild(buildCard({
    name: "账户余额", pct: ds.total > 0 ? clampPct((ds.granted / ds.total) * 100) : 0,
    value: fmtMoney(ds.total, symbol), money: true,
    metaSegs: [metaSeg("充值 ", fmtMoney(ds.toppedUp, symbol)), metaSeg("赠金 ", fmtMoney(ds.granted, symbol))],
    resetText: "按量付费 · 无重置周期 · 优先扣赠金",
  }));

  // 卡 2：今日消耗（占今日起点比例驱动阈值色；可用天数按近 7 日日均推算）
  const spendPct = clampPct((spent / dayStart) * 100);
  const metaSegs = [metaSeg("占今日起点 ", `${Math.round(spendPct)}%`)];
  if (avgDaily !== null) metaSegs.push(metaSeg("近 7 日日均 ", fmtMoney(avgDaily, symbol)));
  els.dsCards.appendChild(buildCard({
    name: "今日消耗", pct: spendPct,
    value: fmtMoney(spent, symbol), money: true, metaSegs,
    resetText: avgDaily && avgDaily > 0
      ? `按日均推算可用 ${fmtDays(ds.total / avgDaily)} 天`
      : "积累几日数据后推算可用天数",
    trend: days.length
      ? {
          days: Math.max(spends.length, 1),
          avg: avgDailyCents === null ? null : Math.round(avgDailyCents),
          today: Math.round(spent * 100),
          money: true,
          symbol, // 趋势行金额的货币符号与卡片一致
          colorPct: spendPct, // 金额行的变色基准：今日消耗占起点比（与进度条同口径）
        }
      : null,
  }));
}

/* ---------- 顶层渲染 ---------- */
let lastView = null; // 最近一次渲染的数据，供弹窗存活期间的周期重绘使用
function render(payload, history, order) {
  lastView = { payload, history, order };
  if (!payload) {
    els.limits.innerHTML = `<div class="empty">暂无数据，正在刷新…</div>`;
    els.goLimits.innerHTML = "";
    els.dsCards.innerHTML = "";
    els.mmLimits.innerHTML = "";
    return;
  }
  const prov = payload.providers || {};
  const glm = prov.glm;
  const go = prov.go;
  const ds = prov.deepseek;
  const mm = prov.minimax;
  // 判定"是否启用/有数据呈现"：glm 启用且非仅 error 占位；go/ds/mm 启用且有数据
  const glmShown = !!(glm && !(glm.error && !glm.limits));
  const goShown = !!(go && !go.error);
  const dsShown = !!(ds && !ds.error);
  const mmShown = !!(mm && !mm.error);

  // 面板按用户配置顺序排列（grid order）；宽度随呈现数量自适应（1 家窄栏 / ≥2 家双栏）
  const paneById = { glm: els.paneGlm, go: els.paneGo, deepseek: els.paneDs, minimax: els.paneMm };
  const ordered = orderedProviders(order);
  ordered.forEach((p, i) => {
    const pane = paneById[p.id];
    if (pane) pane.style.order = i;
  });
  const shownById = { glm: glmShown, go: goShown, deepseek: dsShown, minimax: mmShown };
  const shownIds = ordered.map((p) => p.id).filter((id) => shownById[id]);
  const shownCount = shownIds.length;
  document.body.classList.toggle("wide", shownCount >= 2);
  // 三家呈现：排序末位面板跨双列（卡内并排），避免 2×2 缺角
  const spanId = spanTargetId(shownIds);
  for (const [id, pane] of Object.entries(paneById)) {
    pane.classList.toggle("span2", id === spanId);
  }

  // 头部品牌名静态维护于 HTML；徽章/到期随 GLM 面板标题行展示
  let badge = "";
  if (glmShown && glm) {
    const levelName = (glm.levelName || LEVEL_NAMES[glm.level]) || "";
    if (levelName && levelName !== "unknown") badge = levelName;
  }
  els.planBadge.textContent = badge;
  els.planExpiry.textContent = "";
  els.planExpiry.className = "plan-expiry";
  if (glmShown && glm && glm.planExpiry) {
    els.planExpiry.textContent = `到期 ${glm.planExpiry}`;
    const dl = daysLeft(glm.planExpiry);
    if (dl !== null && dl < 0) { els.planExpiry.classList.add("bad"); els.planExpiry.textContent += "（已到期）"; }
    else if (dl !== null && dl <= 7) { els.planExpiry.classList.add("warn"); els.planExpiry.textContent += `（剩 ${dl} 天）`; }
  }
  // Go 到期：由「每月」窗口重置时间（endTs）推算当月套餐截止日，本地时区取日历日
  els.goExpiry.textContent = "";
  els.goExpiry.className = "plan-expiry";
  if (goShown && go && Array.isArray(go.windows)) {
    const monthly = go.windows.find((w) => w.key === "monthly");
    if (monthly && monthly.endTs) {
      const dateStr = fmtDate(monthly.endTs);
      els.goExpiry.textContent = `到期 ${dateStr}`;
      const dl = daysLeft(dateStr);
      if (dl !== null && dl < 0) { els.goExpiry.classList.add("bad"); els.goExpiry.textContent += "（已到期）"; }
      else if (dl !== null && dl <= 7) { els.goExpiry.classList.add("warn"); els.goExpiry.textContent += `（剩 ${dl} 天）`; }
    }
  }
  // 更新时间按所展示供应商各自的最后成功拉取时间计算：降级展示旧数据时如实反映新旧
  const times = [];
  if (glmShown && Number(glm.fetchedAt)) times.push(Number(glm.fetchedAt));
  if (goShown && Number(go.fetchedAt)) times.push(Number(go.fetchedAt));
  if (dsShown && Number(ds.fetchedAt)) times.push(Number(ds.fetchedAt));
  if (mmShown && Number(mm.fetchedAt)) times.push(Number(mm.fetchedAt));
  const shownAt = times.length ? Math.max(...times) : payload.fetchedAt;
  els.lastUpdated.textContent = shownAt ? fmtTime(shownAt) + " 更新" : "";

  // 错误（按来源：GLM 专属条；其余供应商与传输层走通用状态条，带供应商名前缀）
  const errs = payload.errors || [];
  const glmErr = errs.find((e) => e.provider === "glm");
  els.planErr.hidden = !glmErr;
  if (glmErr) els.planErr.textContent = "GLM 用量查询失败：" + shortError(glmErr);
  const otherErrs = errs.filter((e) => e.provider !== "glm");
  els.statusBar.hidden = otherErrs.length === 0;
  if (otherErrs.length) {
    els.statusBar.className = "status" + (otherErrs.some((e) => e.kind === "invalid_key") ? " bad" : "");
    els.statusBar.textContent = otherErrs
      .map((e) => (e.provider !== "transport" && PROVIDER_MAP[e.provider] ? PROVIDER_MAP[e.provider].name + "：" : "") + shortError(e))
      .join("；");
  }

  // 降级提示随面板：仅在该供应商本次拉取失败但保留了上次数据时显示
  setStaleNote(els.glmStale, glmShown ? glm : null);
  setStaleNote(els.goStale, goShown ? go : null);
  setStaleNote(els.dsStale, dsShown ? ds : null);
  setStaleNote(els.mmStale, mmShown ? mm : null);

  // GLM 栏
  els.paneGlm.hidden = !glmShown;
  if (glmShown) {
    const limits = (glm && glm.limits) || [];
    const histGlm = (history && history.glm) || {};
    els.limits.innerHTML = "";
    els.mcp.innerHTML = "";
    if (!limits.length) {
      els.limits.innerHTML = `<div class="empty">未查询到额度。</div>`;
    } else {
      const h5 = limits.find((l) => classifyWindow(l) === "h5");
      const weekly = limits.find((l) => classifyWindow(l) === "weekly");
      if (h5) els.limits.appendChild(limitBar(h5, "5 小时", lastDays(histGlm.h5)));
      if (weekly) els.limits.appendChild(limitBar(weekly, "每周", lastDays(histGlm.weekly)));
      // 其余窗口按类型分流：积分型（CREDIT_LIMIT，含未来的月度积分窗口）一律进度条卡片，
      // 非积分型（MCP 调用次数等）走按次明细行——避免积分额度被误标为「次」或同一额度重复渲染
      const others = limits.filter((l) => classifyWindow(l) === "other");
      for (const l of others.filter(isCreditLimit)) {
        els.limits.appendChild(limitBar(l, l.name || "额度"));
      }
      renderMcp(others.filter((l) => !isCreditLimit(l)), els.mcp);
    }
  }

  // Go 栏
  els.paneGo.hidden = !goShown;
  if (goShown) {
    els.goLimits.innerHTML = "";
    const windows = (go && go.windows) || [];
    const histGo = (history && history.go) || {};
    if (!windows.length) {
      els.goLimits.innerHTML = `<div class="empty">OpenCode Go 无用量数据。</div>`;
    } else {
      windows.forEach((w) => els.goLimits.appendChild(goBar(w, lastDays(histGo[w.key]))));
    }
  }

  // DeepSeek 栏
  els.paneDs.hidden = !dsShown;
  if (dsShown) renderDs(ds, (history && history.deepseek) || {});

  // MiniMax M Plan 栏（百分比型窗口，同 Go 卡片结构）
  els.paneMm.hidden = !mmShown;
  if (mmShown) {
    const windows = (mm && mm.windows) || [];
    const histMm = (history && history.minimax) || {};
    els.mmLimits.innerHTML = "";
    if (!windows.length) {
      els.mmLimits.innerHTML = `<div class="empty">MiniMax M Plan 无用量数据。</div>`;
    } else {
      windows.forEach((w) => els.mmLimits.appendChild(mmBar(w, lastDays(histMm[w.key]))));
    }
  }
}

/* ---------- 动作 ---------- */
function setRefreshBusy(b) {
  // 按钮内容为 SVG 图标，旋转动画作用于按钮本身，结束后自动还原
  els.btnRefresh.disabled = b;
  els.btnRefresh.classList.toggle("spin", b);
}

async function doRefresh() {
  setRefreshBusy(true);
  try {
    const resp = await chrome.runtime.sendMessage({ type: "refresh" });
    if (resp && resp.data) {
      const { history, providerOrder } = await chrome.storage.local.get(["history", "providerOrder"]);
      render(resp.data, history, providerOrder);
    }
    else if (resp && resp.error) {
      render({ fetchedAt: Date.now(), providers: {}, errors: [{ provider: "transport", message: "刷新失败：" + resp.error, kind: "server" }] });
    }
  } catch (e) {
    render({ fetchedAt: Date.now(), providers: {}, errors: [{ provider: "transport", message: "刷新失败：" + shortError(e), kind: "network" }] });
  } finally { setRefreshBusy(false); }
}

function showSetup() { stagedOrder = null; els.panel.hidden = true; els.setup.hidden = false; }
function showPanel() { els.setup.hidden = true; els.panel.hidden = false; }

function syncFieldsVisibility() {
  els.glmKey.closest(".prov-fields").hidden = !els.glmOn.checked;
  els.goKey.closest(".prov-fields").hidden = !els.goOn.checked;
  els.dsKey.closest(".prov-fields").hidden = !els.dsOn.checked;
  els.mmKey.closest(".prov-fields").hidden = !els.mmOn.checked;
}

// 设置列表按 providerOrder 排列（移动按钮以此为数据源）
async function syncProvListOrder() {
  const order = await getOrder();
  for (const id of order) {
    const block = els.provList.querySelector(`.prov-block[data-prov="${id}"]`);
    if (block) block.style.order = order.indexOf(id);
  }
}

// ↑↓ 移动：仅重排 DOM 与暂存顺序，点「保存并查询」落盘生效；返回面板或重进设置即丢弃
async function moveProvider(id, dir) {
  const order = await getOrder();
  const i = order.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= order.length) return;
  [order[i], order[j]] = [order[j], order[i]];
  stagedOrder = order;
  await syncProvListOrder();
}

function fillSettings(got) {
  const prov = got.providers || {};
  const glm = prov.glm || {}, go = prov.go || {}, ds = prov.deepseek || {}, mm = prov.minimax || {};
  els.glmOn.checked = glm.enabled !== false;
  els.glmKey.value = glm.apiKey || ""; els.glmExpiry.value = glm.planExpiry || "";
  els.goOn.checked = go.enabled === true;
  els.goKey.value = go.apiKey || "";
  els.dsOn.checked = ds.enabled === true;
  els.dsKey.value = ds.apiKey || "";
  els.mmOn.checked = mm.enabled === true;
  els.mmKey.value = mm.apiKey || "";
  syncFieldsVisibility();
  els.fRefresh.value = String(got.refreshMin || 10);
  const cyc = Number(got.badgeCycleSec);
  els.fCycle.value = String(cyc === 0 ? 0 : (cyc >= 5 && cyc <= 60 ? cyc : 10)); // 0 = 不循环（仅显示第一家）
  els.fNotify.checked = got.notify === true;
}

async function init() {
  const got = await chrome.storage.local.get(["lastData", "lastFetchAt", "providers", "providerOrder", "refreshMin", "badgeCycleSec", "notify", "history"]);
  fillSettings(got);
  await syncProvListOrder();
  els.footRefresh.textContent = `每 ${got.refreshMin || 10} 分钟自动刷新`;
  // 弹窗存活期间每 30s 重绘一次，重置倒计时等相对时间保持新鲜；弹窗关闭即销毁，无需清理
  setInterval(() => { if (lastView) render(lastView.payload, lastView.history, lastView.order); }, 30000);

  const prov = got.providers || {};
  const anyEnabled = Object.values(prov).some((p) => p && p.enabled && p.apiKey);
  if (!anyEnabled) { showSetup(); return; }
  showPanel();
  if (got.lastData) render(got.lastData, got.history, got.providerOrder);
  doRefresh();
}

/* ---------- 事件 ---------- */
els.glmOn.addEventListener("change", syncFieldsVisibility);
els.goOn.addEventListener("change", syncFieldsVisibility);
els.dsOn.addEventListener("change", syncFieldsVisibility);
els.mmOn.addEventListener("change", syncFieldsVisibility);
els.btnRefresh.addEventListener("click", doRefresh);
els.btnSettings.addEventListener("click", showSetup);
els.btnBack.addEventListener("click", async () => {
  // 返回面板：丢弃未保存的修改（含排序暂存），表单回填为已保存值
  stagedOrder = null;
  fillSettings(await chrome.storage.local.get(["providers", "refreshMin", "badgeCycleSec", "notify"]));
  await syncProvListOrder();
  showPanel();
});

// API Key 明文切换：眼睛按钮在 password/text 间切换并同步图标（静态 SVG 常量，同 CLOCK_SVG 模式）
const EYE_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
els.setup.addEventListener("click", (e) => {
  const btn = e.target.closest(".eye-btn");
  if (!btn) return;
  const input = document.getElementById(btn.dataset.target);
  if (!input) return;
  const reveal = input.type === "password";
  input.type = reveal ? "text" : "password";
  btn.innerHTML = reveal ? EYE_OFF_SVG : EYE_SVG; // 明文态显示「隐藏」图标
  btn.setAttribute("aria-pressed", reveal ? "true" : "false");
});
els.glmOpen.addEventListener("click", () => chrome.tabs.create({ url: PROVIDER_MAP.glm.officialUrl }));
els.goOpen.addEventListener("click", () => chrome.tabs.create({ url: PROVIDER_MAP.go.officialUrl }));
els.dsOpen.addEventListener("click", () => chrome.tabs.create({ url: PROVIDER_MAP.deepseek.officialUrl }));
els.mmOpen.addEventListener("click", () => chrome.tabs.create({ url: PROVIDER_MAP.minimax.officialUrl }));
els.provList.addEventListener("click", (e) => {
  const btn = e.target.closest(".move-btn");
  if (!btn) return;
  e.preventDefault();
  const id = btn.closest(".prov-move").dataset.prov;
  moveProvider(id, btn.dataset.move === "up" ? -1 : 1);
});

els.btnSave.addEventListener("click", async () => {
  const order = await getOrder();
  const providers = {
    glm: {
      enabled: els.glmOn.checked,
      apiKey: els.glmKey.value.trim(),
      planExpiry: els.glmExpiry.value || "",
    },
    go: { enabled: els.goOn.checked, apiKey: els.goKey.value.trim() },
    deepseek: { enabled: els.dsOn.checked, apiKey: els.dsKey.value.trim() },
    minimax: { enabled: els.mmOn.checked, apiKey: els.mmKey.value.trim() },
  };
  // 校验：开启的供应商必须有 key
  const missing = Object.entries(providers)
    .filter(([, p]) => p.enabled && !p.apiKey)
    .map(([id]) => ({ name: PROVIDER_MAP[id].name, key: PROVIDER_MAP[id].keyLabel || "API Key" }));
  if (missing.length) { show("请补充必填项：\n· " + missing.map((m) => `${m.name} 未填 ${m.key}`).join("\n· "), false); return; }
  if (providers.glm.planExpiry && !/^\d{4}-\d{2}-\d{2}$/.test(providers.glm.planExpiry)) {
    show("GLM 到期日期格式应为 YYYY-MM-DD。", false); return;
  }
  const refreshMin = Number(els.fRefresh.value) || 10;
  const rawCycle = Number(els.fCycle.value);
  const badgeCycleSec = rawCycle === 0 ? 0 : (rawCycle || 10); // 0 = 不循环（仅显示第一家）
  const notify = els.fNotify.checked;
  await chrome.storage.local.set({ providers, providerOrder: order, refreshMin, badgeCycleSec, notify });
  stagedOrder = null; // 排序随保存落盘，清空暂存
  show("已保存，正在查询…", true);
  try {
    const resp = await chrome.runtime.sendMessage({ type: "settingsChanged" });
    if (!resp) throw new Error("后台无响应");
    const errs = (resp.data && resp.data.errors) || [];
    const named = errs.find((e) => e.kind === "invalid_key" && PROVIDER_MAP[e.provider]);
    if (named) { show(`${PROVIDER_MAP[named.provider].name} API Key 校验失败：` + shortError(named), false); return; }
    if (resp.data) {
      const { history } = await chrome.storage.local.get(["history"]);
      render(resp.data, history, order);
    }
    showPanel();
  } catch (e) {
    show("保存成功，查询未完成（" + shortError(e) + "）", false);
    showPanel();
  }
});

function show(msg, ok) {
  els.setupMsg.hidden = false;
  els.setupMsg.className = "msg " + (ok ? "ok" : "bad");
  els.setupMsg.textContent = msg;
}

/* ---------- 配置导出/导入 ---------- */
async function doExport() {
  try {
    const got = await chrome.storage.local.get(["providers", "providerOrder", "refreshMin", "badgeCycleSec", "notify", "history", "balanceLedger"]);
    const prov = got.providers || {};
    const includeKeys = els.fExportKeys.checked;
    const data = {
      app: "ai-code-gauge",
      schemaVersion: 1, // 配置文件结构版本，未来结构变更以此判断兼容
      exportedAt: new Date().toISOString(),
      settings: {
        providers: {
          glm: {
            enabled: prov.glm?.enabled !== false,
            planExpiry: prov.glm?.planExpiry || "",
            apiKey: includeKeys ? (prov.glm?.apiKey || "") : "",
          },
          go: {
            enabled: prov.go?.enabled === true,
            apiKey: includeKeys ? (prov.go?.apiKey || "") : "",
          },
          deepseek: {
            enabled: prov.deepseek?.enabled === true,
            apiKey: includeKeys ? (prov.deepseek?.apiKey || "") : "",
          },
          minimax: {
            enabled: prov.minimax?.enabled === true,
            apiKey: includeKeys ? (prov.minimax?.apiKey || "") : "",
          },
        },
        providerOrder: await getOrder(),
        refreshMin: got.refreshMin || 10,
        badgeCycleSec: Number(got.badgeCycleSec) === 0 ? 0 : (got.badgeCycleSec || 10),
        notify: got.notify === true,
      },
      // 用量历史与余额账本不含密钥，一并导出便于换机迁移趋势数据（无数据时 JSON.stringify 丢弃 undefined）
      history: got.history,
      balanceLedger: got.balanceLedger,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ai-code-gauge-config-${fmtDate(Date.now())}.json`;
    a.click();
    URL.revokeObjectURL(url);
    show(includeKeys ? "已导出（含 API Key，注意保管）" : "已导出（不含 API Key）", true);
  } catch (e) {
    show("导出失败：" + shortError(e), false);
  }
}

async function doImport() {
  const file = els.fImport.files && els.fImport.files[0];
  els.fImport.value = ""; // 允许重复选择同一文件
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const s = validateSettingsImport(parsed);
    const hist = validateHistoryImport(parsed); // schemaVersion 1 起可携带历史/账本；旧配置文件无此段，返回 null
    // 空 apiKey 视为「保留现有密钥」
    const cur = (await chrome.storage.local.get(["providers"])).providers || {};
    const providers = {
      glm: {
        enabled: s.providers.glm.enabled,
        planExpiry: s.providers.glm.planExpiry,
        apiKey: s.providers.glm.apiKey || (cur.glm && cur.glm.apiKey) || "",
      },
      go: {
        enabled: s.providers.go.enabled,
        apiKey: s.providers.go.apiKey || (cur.go && cur.go.apiKey) || "",
      },
      deepseek: {
        enabled: s.providers.deepseek.enabled,
        apiKey: s.providers.deepseek.apiKey || (cur.deepseek && cur.deepseek.apiKey) || "",
      },
      minimax: {
        enabled: s.providers.minimax.enabled,
        apiKey: s.providers.minimax.apiKey || (cur.minimax && cur.minimax.apiKey) || "",
      },
    };
    await chrome.storage.local.set({
      providers,
      providerOrder: s.providerOrder,
      refreshMin: s.refreshMin,
      badgeCycleSec: s.badgeCycleSec,
      notify: s.notify,
    });
    stagedOrder = null; // 导入的排序已落盘，丢弃设置页未保存的暂存
    // 历史合并：导入条目按天并入本地（同日以导入为准），余额账本以本地优先
    if (hist.history || hist.balanceLedger) {
      const stored = await chrome.storage.local.get(["history", "balanceLedger"]);
      const history = hist.history ? mergeHistory(stored.history, hist.history, { rawProviders: ["deepseek"] }) : stored.history;
      const balanceLedger = { ...(hist.balanceLedger || {}), ...(stored.balanceLedger || {}) };
      await chrome.storage.local.set({ history, balanceLedger });
    }
    fillSettings(await chrome.storage.local.get(["providers", "refreshMin", "badgeCycleSec", "notify"]));
    await syncProvListOrder();
    show(hist.history || hist.balanceLedger ? "已导入（含历史数据），正在查询…" : "已导入，正在查询…", true);
    const resp = await chrome.runtime.sendMessage({ type: "settingsChanged" });
    if (resp && resp.data) {
      const { history } = await chrome.storage.local.get(["history"]);
      render(resp.data, history, s.providerOrder);
    }
    showPanel();
  } catch (e) {
    show("导入失败：" + shortError(e), false);
  }
}

els.btnExport.addEventListener("click", doExport);
els.btnImport.addEventListener("click", () => els.fImport.click());
els.fImport.addEventListener("change", doImport);

init();