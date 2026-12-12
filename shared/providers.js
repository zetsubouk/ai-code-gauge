// 供应商注册表：后台刷新/降级/历史/提醒循环只依赖此处的统一契约（见 docs/ROADMAP.md 注册表重构）。
// 新增供应商时在此注册一个条目即可，后台无需再改动；弹窗渲染仍按各家面板定制（见 ROADMAP 已知取舍）。
// 契约字段：
//   id             存储与快照中的供应商标识（providers.<id>、history.<id>、errors[].provider）
//   name           展示名（通知标题前缀、通用状态条前缀）
//   officialUrl    「打开官方面板」跳转目标
//   mode           plan = 时间窗/套餐额度型；balance = 余额型（消耗由后台按日推导）
//   defaults       设置缺省值（含初始 enabled）
//   keyLabel       该供应商密钥的官方称呼（API Key / 订阅 Key），用于设置页缺项提示
//   fetchUsage     拉取并整形为面板消费的数据结构；抛错由后台统一降级
//   headlinePct    徽章头条百分比（与面板口径同源）；无可用窗口返回 null
//   hasUsage       拉取失败时判断上次成功数据是否可降级复用
//   emptyData      无可复用数据时的空占位
//   applyConfig    降级复用时以当前设置覆盖的字段（如 GLM 到期日期）
//   historyEntries 每日历史快照项 [{key, pct}]
//   notifyItems    阈值提醒项 [{key, title}]（title 不含供应商名前缀）

import { fetchQuotaLimit } from "./api.js";
import { LEVEL_NAMES, describeLimit, classifyWindow, headlineLimit, THRESHOLDS } from "./constants.js";
import { fetchBalance } from "./deepseek.js";
import { fetchGoUsage } from "./go.js";
import { fetchTokenPlanUsage } from "./minimax.js";
import { clampPct } from "./format.js";

// GLM：限定 h5/weekly 两个窗口参与历史与提醒（与面板展示口径一致）
function glmWindow(limits, key) {
  return Array.isArray(limits) ? limits.find((l) => classifyWindow(l) === key) : null;
}

export const PROVIDERS = [
  {
    id: "glm",
    name: "智谱 GLM",
    officialUrl: "https://open.bigmodel.cn/",
    mode: "plan",
    keyLabel: "API Key",
    defaults: { enabled: true, apiKey: "", planExpiry: "" },

    async fetchUsage(cfg) {
      const quota = await fetchQuotaLimit(cfg.apiKey);
      const limits = (quota.limits || []).slice()
        .sort((a, b) => (a.nextResetTime || 0) - (b.nextResetTime || 0))
        .map((l) => ({ ...l, name: describeLimit(l) }));
      return {
        level: quota.level || "unknown",
        levelName: LEVEL_NAMES[quota.level] || quota.level,
        planExpiry: cfg.planExpiry,
        limits,
      };
    },

    // 徽章头条与弹窗同源：优先 5 小时窗口、回退每周，保证徽章数字与面板一致
    headlinePct(data) {
      const credit = headlineLimit(data && data.limits);
      if (!credit) return null;
      const p = Number(credit.percentage);
      return Number.isNaN(p) ? null : clampPct(p);
    },

    hasUsage(prev) {
      return !!(prev && !prev.error && Array.isArray(prev.limits) && prev.limits.length);
    },
    emptyData(cfg) {
      return { level: "unknown", levelName: "unknown", planExpiry: cfg.planExpiry, limits: [] };
    },
    applyConfig(prev, cfg) {
      // 到期日期来自设置而非接口，降级展示时也要跟随当前配置
      return { ...prev, planExpiry: cfg.planExpiry };
    },

    historyEntries(data) {
      const out = [];
      for (const key of ["h5", "weekly"]) {
        const l = glmWindow(data && data.limits, key);
        if (l) out.push({ key, pct: l.percentage });
      }
      return out;
    },
    notifyItems(data) {
      const items = [];
      for (const [key, label] of [["h5", "5 小时"], ["weekly", "每周"]]) {
        const l = glmWindow(data && data.limits, key);
        if (l && Number(l.percentage) >= THRESHOLDS.bad) {
          items.push({ key, title: `${label}额度已用 ${Math.round(Number(l.percentage))}%` });
        }
      }
      return items;
    },
  },
  {
    id: "go",
    name: "OpenCode Go",
    officialUrl: "https://opencode.ai/",
    mode: "plan",
    keyLabel: "API Key",
    defaults: { enabled: false, apiKey: "" },

    fetchUsage(cfg) {
      return fetchGoUsage(cfg.apiKey);
    },

    // 徽章取 rolling 5 小时窗口（面板第一条同口径）
    headlinePct(data) {
      const rolling = ((data && data.windows) || []).find((w) => w.key === "rolling");
      return rolling ? clampPct(rolling.percent) : null;
    },

    hasUsage(prev) {
      return !!(prev && !prev.error && Array.isArray(prev.windows) && prev.windows.length);
    },
    emptyData(_cfg, err) {
      return { error: true, message: (err && err.message) || String(err) };
    },
    applyConfig(prev) {
      return prev;
    },

    historyEntries(data) {
      return Array.isArray(data && data.windows)
        ? data.windows.map((w) => ({ key: w.key, pct: w.percent }))
        : [];
    },
    notifyItems(data) {
      const items = [];
      for (const w of Array.isArray(data && data.windows) ? data.windows : []) {
        if (Number(w.percent) >= THRESHOLDS.bad) {
          items.push({ key: w.key, title: `${w.name}额度已用 ${Math.round(Number(w.percent))}%` });
        }
      }
      return items;
    },
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    officialUrl: "https://platform.deepseek.com/",
    mode: "balance",
    keyLabel: "API Key",
    defaults: { enabled: false, apiKey: "" },

    fetchUsage(cfg) {
      return fetchBalance(cfg.apiKey);
    },

    // 徽章：今日消耗占今日起点余额的比例（起点由后台按日记录，见 service-worker 的 deriveBalance）
    headlinePct(data) {
      if (!data || typeof data.spentToday !== "number" || !(data.dayStart > 0)) return null;
      return clampPct((data.spentToday / data.dayStart) * 100);
    },

    hasUsage(prev) {
      return !!(prev && !prev.error && typeof prev.total === "number");
    },
    emptyData(_cfg, err) {
      return { error: true, message: (err && err.message) || String(err) };
    },
    applyConfig(prev) {
      return prev;
    },

    // 历史快照存每日余额，以「分」为单位（raw：不经 0–100 钳制，避免取整丢精度）
    historyEntries(data) {
      return data && typeof data.total === "number"
        ? [{ key: "balance", pct: Math.round(data.total * 100), raw: true }]
        : [];
    },
    // 官方接口的客观信号：is_available=false 表示余额不足以调用
    notifyItems(data) {
      return data && data.isAvailable === false
        ? [{ key: "balance", title: "账户余额不足，API 调用可能失败" }]
        : [];
    },
  },
  {
    id: "minimax",
    name: "MiniMax M Plan",
    officialUrl: "https://platform.minimax.cn/console/usage",
    mode: "plan",
    keyLabel: "订阅 Key",
    defaults: { enabled: false, apiKey: "" },

    fetchUsage(cfg) {
      return fetchTokenPlanUsage(cfg.apiKey);
    },

    // 徽章优先 5 小时窗口、回退每周：Scale 档无 5 小时窗口（status=3）时自动落到周窗口
    headlinePct(data) {
      const windows = (data && data.windows) || [];
      const win = windows.find((w) => w.key === "h5") || windows.find((w) => w.key === "weekly");
      if (!win) return null;
      const p = Number(win.percent);
      return Number.isNaN(p) ? null : clampPct(p);
    },

    hasUsage(prev) {
      return !!(prev && !prev.error && Array.isArray(prev.windows) && prev.windows.length);
    },
    emptyData(_cfg, err) {
      return { error: true, message: (err && err.message) || String(err) };
    },
    applyConfig(prev) {
      return prev;
    },

    historyEntries(data) {
      return Array.isArray(data && data.windows)
        ? data.windows.map((w) => ({ key: w.key, pct: w.percent }))
        : [];
    },
    notifyItems(data) {
      const items = [];
      for (const w of Array.isArray(data && data.windows) ? data.windows : []) {
        if (Number(w.percent) >= THRESHOLDS.bad) {
          items.push({ key: w.key, title: `${w.name}额度已用 ${Math.round(Number(w.percent))}%` });
        }
      }
      return items;
    },
  },
];

export const PROVIDER_MAP = Object.fromEntries(PROVIDERS.map((p) => [p.id, p]));

/**
 * 有效供应商顺序：providerOrder 中已注册的项排前（保持给定顺序），未包含的按注册顺序补齐。
 * 面板分栏与徽章循环都使用该顺序；未知 id 静默忽略，导入旧配置安全。
 */
export function orderedProviders(order) {
  const known = new Set(PROVIDERS.map((p) => p.id));
  const seen = new Set();
  const head = [];
  for (const id of Array.isArray(order) ? order : []) {
    if (typeof id === "string" && known.has(id) && !seen.has(id)) {
      head.push(id);
      seen.add(id);
    }
  }
  for (const p of PROVIDERS) {
    if (!seen.has(p.id)) head.push(p.id);
  }
  return head.map((id) => PROVIDER_MAP[id]);
}

/**
 * 三家同时呈现时跨双列的面板 id（呈现顺序的末位，即 providerOrder 末位），避免 2×2 网格缺角；
 * 其余数量返回 null（1/2 家无需跨列，4 家为完整 2×2，≥5 家 2×N 滚动）。
 */
export function spanTargetId(shownIds) {
  return Array.isArray(shownIds) && shownIds.length === 3 ? shownIds[shownIds.length - 1] : null;
}
