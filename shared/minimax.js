// MiniMax M Plan 用量查询（官方监控端点 /backend/account/token_plan/remains_percent，Bearer 订阅 Key）。
//
// 关键契约（详见 docs/API.md）：
//   - 端点在鉴权失败时同样返回 HTTP 200，错误信息在 body.base_resp.status_code；
//     不能只看 HTTP 状态码，必须解析 base_resp。
//   - 百分比字段是字符串（如 "8%"），需剥离百分号后转数字。
//   - 额度池固定 model_name = "general"；current_interval_* 为 5 小时窗口，
//     current_weekly_* 为周窗口；status=3 表示该档位无此窗口（如 Scale 档无 5 小时限额）。
//
// 验证程度：端点可达性与错误码（1016 / 1004）已用无效 Key 实测确认；
// 成功响应的字段结构来自官方文档示例，尚未用真实订阅 Key 实测（见 docs/API.md「已知边界」）。
//
// 订阅 Key（sk-cp-…）与按量计费 API Key 相互独立，本端点需用订阅 Key。

import { fetchWithTimeout } from "./net.js";

const ENDPOINT = "https://api.minimax.cn/backend/account/token_plan/remains_percent";

// 官方错误码（base_resp.status_code）：0 成功、1016 Key 无效、1003 Key 无权限/GroupId 不匹配、1004 未授权
const STATUS_OK = 0;
const STATUS_INVALID_KEY = 1016;
const STATUS_NO_PERMISSION = 1003;
const STATUS_UNAUTHORIZED = 1004;

class MiniMaxError extends Error {
  constructor(message, kind = "unknown") {
    super(message);
    this.kind = kind; // invalid_key | network | server | bad_data
  }
}

/** "8%" → 8；非法值返回 null（不做钳制，交由展示层 clampPct 处理） */
function parsePercent(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const n = Number(v.replace("%", "").trim());
  return Number.isFinite(n) ? n : null;
}

/** 把一个窗口字段组转成面板消费的窗口条目；status=3（无此限制）返回 null */
function buildWindow({ key, name, usedPercent, status, endTime, remainsTime }) {
  // status=3：该档位不存在此额度窗口（如 Scale 档不受 5 小时限额），不展示
  if (status === 3) return null;
  const pct = parsePercent(usedPercent);
  if (pct === null) return null;
  const endTs = Number(endTime);
  return {
    key,
    name,
    percent: pct,
    // status：1 正常、2 已用尽（官方信号，供展示层提示）
    status: Number.isFinite(status) ? status : 1,
    endTs: Number.isFinite(endTs) && endTs > 0 ? endTs : null,
    // remains_time 为接口给出的剩余毫秒数，保留供展示层做倒计时兜底
    remainsMs: Number.isFinite(Number(remainsTime)) ? Number(remainsTime) : null,
  };
}

/**
 * 拉取 M Plan 用量。返回 { windows: [{key, name, percent, endTs, remainsMs}] }。
 * 窗口顺序：5 小时 → 每周（与 GLM 面板口径一致）。
 */
export async function fetchTokenPlanUsage(apiKey) {
  try {
    const resp = await fetchWithTimeout(ENDPOINT, {
      headers: { Authorization: "Bearer " + apiKey },
    });
    let json = null;
    try { json = await resp.json(); } catch { json = null; }

    if (!json) {
      throw new MiniMaxError(`HTTP ${resp.status}：响应无法解析`, "server");
    }

    // 本接口鉴权失败也返回 HTTP 200，错误码在 base_resp 内，故优先读 base_resp
    const base = json.base_resp || {};
    const code = Number(base.status_code);
    if (Number.isFinite(code) && code !== STATUS_OK) {
      const msg = String(base.status_msg || `错误码 ${code}`);
      const kind =
        code === STATUS_INVALID_KEY || code === STATUS_NO_PERMISSION || code === STATUS_UNAUTHORIZED
          ? "invalid_key"
          : "server";
      throw new MiniMaxError(msg, kind);
    }

    // 无 base_resp（如网关 5xx）时回退到 HTTP 状态判断
    if (!resp.ok) {
      throw new MiniMaxError(`HTTP ${resp.status}`, "server");
    }

    const pools = Array.isArray(json.model_remains) ? json.model_remains : [];
    // 额度池固定为 general；多池时取 general，无则取第一条
    const pool = pools.find((p) => p && p.model_name === "general") || pools[0];
    if (!pool) throw new MiniMaxError("用量接口无数据", "bad_data");

    const windows = [
      buildWindow({
        key: "h5",
        name: "5 小时",
        usedPercent: pool.current_interval_used_percent,
        status: Number(pool.current_interval_status),
        endTime: pool.end_time,
        remainsTime: pool.remains_time,
      }),
      buildWindow({
        key: "weekly",
        name: "每周",
        usedPercent: pool.current_weekly_used_percent,
        status: Number(pool.current_weekly_status),
        endTime: pool.weekly_end_time,
        remainsTime: pool.weekly_remains_time,
      }),
    ].filter(Boolean);

    if (!windows.length) throw new MiniMaxError("用量接口无数据", "bad_data");
    return { windows };
  } catch (e) {
    if (e instanceof MiniMaxError) throw e;
    if (e && e.name === "AbortError") throw new MiniMaxError("请求超时", "network");
    throw new MiniMaxError("网络错误：" + (e && e.message ? e.message : e), "network");
  }
}

export { MiniMaxError };
