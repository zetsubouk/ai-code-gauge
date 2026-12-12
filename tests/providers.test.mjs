// shared/providers.js 注册表测试：契约完整性（后台循环依赖的接口字段）+ GLM/Go/DeepSeek 实现行为 + 排序。
// fetch 打桩，不发真实请求。
import { test } from "node:test";
import assert from "node:assert/strict";
import { PROVIDERS, PROVIDER_MAP, orderedProviders, spanTargetId } from "../shared/providers.js";

// 后台刷新/降级/历史/提醒循环实际调用的字段；新增供应商缺一项会在运行时才暴露，这里静态兜底
const CONTRACT = [
  "id", "name", "officialUrl", "mode", "keyLabel", "defaults", "fetchUsage", "headlinePct",
  "hasUsage", "emptyData", "applyConfig", "historyEntries", "notifyItems",
];

test("注册表契约：glm/go/deepseek/minimax 顺序、id 唯一、每项实现完整接口", () => {
  // 徽章循环与快照 providers 顺序依赖注册顺序，固定为 glm → go → deepseek → minimax
  assert.deepEqual(PROVIDERS.map((p) => p.id), ["glm", "go", "deepseek", "minimax"]);
  assert.equal(new Set(PROVIDERS.map((p) => p.id)).size, PROVIDERS.length);
  for (const p of PROVIDERS) {
    for (const key of CONTRACT) {
      assert.ok(p[key] !== undefined, `${p.id}.${key} 缺失`);
    }
    assert.equal(typeof p.fetchUsage, "function");
    assert.equal(typeof p.keyLabel, "string");
    assert.equal(typeof p.defaults.enabled, "boolean");
    assert.ok(["plan", "balance"].includes(p.mode), `${p.id}.mode 非法`);
  }
  assert.equal(PROVIDER_MAP.glm, PROVIDERS[0]);
  assert.equal(PROVIDER_MAP.go, PROVIDERS[1]);
  assert.equal(PROVIDER_MAP.deepseek, PROVIDERS[2]);
  assert.equal(PROVIDER_MAP.minimax, PROVIDERS[3]);
});

test("orderedProviders：用户顺序在前、未包含项按注册顺序补齐、未知 id 忽略", () => {
  assert.deepEqual(orderedProviders(["go", "glm"]).map((p) => p.id), ["go", "glm", "deepseek", "minimax"]);
  assert.deepEqual(orderedProviders(["deepseek"]).map((p) => p.id), ["deepseek", "glm", "go", "minimax"]);
  assert.deepEqual(orderedProviders(["go", "junk", "go", "glm"]).map((p) => p.id), ["go", "glm", "deepseek", "minimax"]);
  assert.deepEqual(orderedProviders(undefined).map((p) => p.id), ["glm", "go", "deepseek", "minimax"]);
  assert.deepEqual(orderedProviders([]).map((p) => p.id), ["glm", "go", "deepseek", "minimax"]);
  // minimax 参与用户排序：显式指定时排到指定位置
  assert.deepEqual(orderedProviders(["minimax", "glm"]).map((p) => p.id), ["minimax", "glm", "go", "deepseek"]);
});

/* ---------- fetch 桩 ---------- */
function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === null ? "" : JSON.stringify(body)),
    json: async () => JSON.parse(JSON.stringify(body)),
  };
}

function glmBody(limits) {
  return { code: 200, success: true, data: { level: "lite", limits } };
}
const GLM_LIMITS = [
  { type: "CREDIT_LIMIT", unit: 3, number: 5, usage: 2000, currentValue: 400, remaining: 1600, percentage: 20, nextResetTime: 1000 },
  { type: "CREDIT_LIMIT", unit: 6, number: 1, usage: 10000, currentValue: 800, remaining: 9200, percentage: 8, nextResetTime: 2000 },
];
const GO_BODY = {
  usage: {
    rolling: { status: "ok", percent: 96, resetsAt: "2026-09-08T10:00:00Z" },
    weekly: { status: "ok", percent: 10, resetsAt: "2026-09-14T00:00:00Z" },
    monthly: { status: "ok", percent: 5, resetsAt: "2026-10-01T00:00:00Z" },
  },
};

test("GLM：fetchUsage 整形（limits 带 name、等级映射、planExpiry 跟随配置）", async () => {
  globalThis.fetch = async () => jsonResponse(glmBody(structuredClone(GLM_LIMITS)));
  const data = await PROVIDER_MAP.glm.fetchUsage({ apiKey: "k", planExpiry: "2026-10-01" });
  assert.equal(data.level, "lite");
  assert.equal(data.levelName, "Lite");
  assert.equal(data.planExpiry, "2026-10-01");
  assert.deepEqual(data.limits.map((l) => l.name), ["5小时额度", "每周额度"]);
});

test("GLM：headlinePct 优先 5 小时、无 h5 时回退每周、钳制异常值", async () => {
  const p = PROVIDER_MAP.glm;
  globalThis.fetch = async () => jsonResponse(glmBody(structuredClone(GLM_LIMITS)));
  const data = await p.fetchUsage({ apiKey: "k" });
  assert.equal(p.headlinePct(data), 20);

  const weeklyOnly = { ...data, limits: data.limits.filter((l) => l.unit !== 3) };
  assert.equal(p.headlinePct(weeklyOnly), 8);

  assert.equal(p.headlinePct({ limits: [] }), null);
  assert.equal(p.headlinePct(null), null);
  assert.equal(p.headlinePct({ limits: [{ type: "CREDIT_LIMIT", percentage: NaN }] }), null);
  assert.equal(p.headlinePct({ limits: [{ type: "CREDIT_LIMIT", percentage: 250 }] }), 100);
});

test("GLM：降级三件套 hasUsage/emptyData/applyConfig", () => {
  const p = PROVIDER_MAP.glm;
  assert.equal(p.hasUsage(null), false);
  assert.equal(p.hasUsage({ error: true }), false);
  assert.equal(p.hasUsage({ limits: [] }), false);
  assert.equal(p.hasUsage({ limits: [{}] }), true);
  assert.deepEqual(p.emptyData({ planExpiry: "2026-10-01" }),
    { level: "unknown", levelName: "unknown", planExpiry: "2026-10-01", limits: [] });
  // 到期日期来自设置，降级复用旧数据时也要跟随当前配置
  assert.deepEqual(p.applyConfig({ limits: [{}], planExpiry: "旧" }, { planExpiry: "新" }),
    { limits: [{}], planExpiry: "新" });
});

test("GLM：historyEntries 仅 h5/weekly；notifyItems 只报 ≥bad 的窗口", async () => {
  const p = PROVIDER_MAP.glm;
  globalThis.fetch = async () => jsonResponse(glmBody(structuredClone(GLM_LIMITS)));
  const data = await p.fetchUsage({ apiKey: "k" });
  assert.deepEqual(p.historyEntries(data).map((e) => e.key), ["h5", "weekly"]);
  assert.deepEqual(p.historyEntries(data).map((e) => e.pct), [20, 8]);
  assert.deepEqual(p.historyEntries({ limits: "bad" }), []);

  assert.deepEqual(p.notifyItems(data), []); // 20/8 均低于阈值
  const hot = structuredClone(data);
  hot.limits[0].percentage = 97;
  assert.deepEqual(p.notifyItems(hot), [{ key: "h5", title: "5 小时额度已用 97%" }]);
});

test("Go：fetchUsage 与 headlinePct 取 rolling 窗口", async () => {
  const p = PROVIDER_MAP.go;
  globalThis.fetch = async () => jsonResponse(structuredClone(GO_BODY));
  const data = await p.fetchUsage({ apiKey: "k" });
  assert.deepEqual(data.windows.map((w) => w.key), ["rolling", "weekly", "monthly"]);
  assert.equal(p.headlinePct(data), 96);
  assert.equal(p.headlinePct({ windows: [] }), null);
  assert.equal(p.headlinePct(null), null);
});

test("Go：降级三件套 emptyData 带 error 占位、applyConfig 原样返回", () => {
  const p = PROVIDER_MAP.go;
  assert.equal(p.hasUsage(null), false);
  assert.equal(p.hasUsage({ error: true }), false);
  assert.equal(p.hasUsage({ windows: [] }), false);
  assert.equal(p.hasUsage({ windows: [{}] }), true);
  assert.deepEqual(p.emptyData({}, new Error("boom")), { error: true, message: "boom" });
  const prev = { windows: [{}] };
  assert.equal(p.applyConfig(prev, { apiKey: "x" }), prev);
});

test("Go：notifyItems 按窗口名生成、historyEntries 全窗口", async () => {
  const p = PROVIDER_MAP.go;
  globalThis.fetch = async () => jsonResponse(structuredClone(GO_BODY));
  const data = await p.fetchUsage({ apiKey: "k" });
  assert.deepEqual(p.notifyItems(data), [{ key: "rolling", title: "5 小时额度已用 96%" }]);
  assert.deepEqual(p.historyEntries(data).map((e) => e.key), ["rolling", "weekly", "monthly"]);
  assert.deepEqual(p.historyEntries(null), []);
  assert.deepEqual(p.notifyItems(null), []);
});

/* ---------- DeepSeek（余额型） ---------- */
const DS_BODY = {
  is_available: true,
  balance_infos: [
    { currency: "USD", total_balance: "1.00", granted_balance: "0.00", topped_up_balance: "1.00" },
    { currency: "CNY", total_balance: "56.21", granted_balance: "10.00", topped_up_balance: "46.21" },
  ],
};

test("DeepSeek：fetchBalance 解析 CNY 账户、字段转数字", async () => {
  const p = PROVIDER_MAP.deepseek;
  globalThis.fetch = async () => jsonResponse(structuredClone(DS_BODY));
  const data = await p.fetchUsage({ apiKey: "k" });
  assert.equal(data.isAvailable, true);
  assert.equal(data.currency, "CNY"); // 优先 CNY 账户而非首条
  assert.equal(data.total, 56.21);
  assert.equal(data.granted, 10);
  assert.equal(data.toppedUp, 46.21);
});

test("DeepSeek：余额接口 401 归类 invalid_key、坏数据归类 bad_data", async () => {
  const p = PROVIDER_MAP.deepseek;
  globalThis.fetch = async () => jsonResponse({ error: { message: "Invalid key" } }, 401);
  await assert.rejects(p.fetchUsage({ apiKey: "k" }), (e) => e.kind === "invalid_key");
  globalThis.fetch = async () => jsonResponse({ is_available: true, balance_infos: [] });
  await assert.rejects(p.fetchUsage({ apiKey: "k" }), (e) => e.kind === "bad_data");
});

test("DeepSeek：headlinePct 由 spentToday/dayStart 推导并钳制", () => {
  const p = PROVIDER_MAP.deepseek;
  assert.equal(p.headlinePct({ spentToday: 5.621, dayStart: 56.21 }), 10);
  assert.equal(p.headlinePct({ spentToday: 999, dayStart: 56.21 }), 100); // 钳制
  assert.equal(p.headlinePct({ total: 1 }), null); // 缺账本字段
  assert.equal(p.headlinePct(null), null);
});

test("DeepSeek：降级三件套、历史存余额、余额不足提醒", () => {
  const p = PROVIDER_MAP.deepseek;
  assert.equal(p.hasUsage(null), false);
  assert.equal(p.hasUsage({ error: true }), false);
  assert.equal(p.hasUsage({ total: "x" }), false);
  assert.equal(p.hasUsage({ total: 56.21 }), true);
  assert.deepEqual(p.emptyData({}, new Error("boom")), { error: true, message: "boom" });
  const prev = { total: 56.21 };
  assert.equal(p.applyConfig(prev, { apiKey: "x" }), prev);

  assert.deepEqual(p.historyEntries({ total: 56.21 }), [{ key: "balance", pct: 5621, raw: true }]);
  assert.deepEqual(p.historyEntries({}), []);
  assert.deepEqual(p.notifyItems({ isAvailable: false }), [{ key: "balance", title: "账户余额不足，API 调用可能失败" }]);
  assert.deepEqual(p.notifyItems({ isAvailable: true }), []);
});


/* ---------- MiniMax M Plan（订阅额度窗口） ---------- */
const MM_BODY = {
  model_remains: [
    {
      model_name: "general",
      current_interval_used_percent: "8%",
      current_interval_total_percent: "100%",
      current_interval_status: 1,
      end_time: 1796731215319,
      remains_time: 1553506,
      current_weekly_used_percent: "19%",
      current_weekly_total_percent: "100%",
      current_weekly_status: 1,
      weekly_end_time: 1797274352477,
      weekly_remains_time: 544690664,
    },
  ],
  base_resp: { status_code: 0, status_msg: "success" },
};

test("MiniMax：fetchUsage 解析百分比字符串为数字、窗口顺序 5 小时→每周", async () => {
  const p = PROVIDER_MAP.minimax;
  globalThis.fetch = async () => jsonResponse(structuredClone(MM_BODY));
  const data = await p.fetchUsage({ apiKey: "k" });
  assert.deepEqual(data.windows.map((w) => w.key), ["h5", "weekly"]);
  assert.equal(data.windows[0].percent, 8); // "8%" → 8
  assert.equal(data.windows[1].percent, 19); // "19%" → 19
  assert.equal(data.windows[0].endTs, 1796731215319);
  assert.equal(data.windows[0].remainsMs, 1553506);
});

test("MiniMax：status=3（该档位无此窗口）不展示该窗口", async () => {
  const p = PROVIDER_MAP.minimax;
  // Scale 档仅有周窗口：5 小时窗口 status=3
  const body = structuredClone(MM_BODY);
  body.model_remains[0].current_interval_status = 3;
  globalThis.fetch = async () => jsonResponse(body);
  const data = await p.fetchUsage({ apiKey: "k" });
  assert.deepEqual(data.windows.map((w) => w.key), ["weekly"]);
});

test("MiniMax：headlinePct 优先 5 小时、无 5 小时窗口时回退每周", async () => {
  const p = PROVIDER_MAP.minimax;
  globalThis.fetch = async () => jsonResponse(structuredClone(MM_BODY));
  const data = await p.fetchUsage({ apiKey: "k" });
  assert.equal(p.headlinePct(data), 8);

  // Scale 档（无 5 小时窗口）→ 回退周窗口
  const body = structuredClone(MM_BODY);
  body.model_remains[0].current_interval_status = 3;
  globalThis.fetch = async () => jsonResponse(body);
  const scale = await p.fetchUsage({ apiKey: "k" });
  assert.equal(p.headlinePct(scale), 19);

  assert.equal(p.headlinePct({ windows: [] }), null);
  assert.equal(p.headlinePct(null), null);
});

test("MiniMax：鉴权失败也返回 HTTP 200，按 base_resp.status_code 归类 invalid_key", async () => {
  const p = PROVIDER_MAP.minimax;
  // 1016 API Key 无效
  globalThis.fetch = async () => jsonResponse({ base_resp: { status_code: 1016, status_msg: "invalid api key" } });
  await assert.rejects(p.fetchUsage({ apiKey: "k" }), (e) => e.kind === "invalid_key");
  // 1003 Key 无权限或 GroupId 不匹配
  globalThis.fetch = async () => jsonResponse({ base_resp: { status_code: 1003, status_msg: "no permission" } });
  await assert.rejects(p.fetchUsage({ apiKey: "k" }), (e) => e.kind === "invalid_key");
  // 其他业务错误码归类 server
  globalThis.fetch = async () => jsonResponse({ base_resp: { status_code: 500, status_msg: "internal" } });
  await assert.rejects(p.fetchUsage({ apiKey: "k" }), (e) => e.kind === "server");
});

test("MiniMax：空额度池归类 bad_data；非 2xx 且无 base_resp 归类 server", async () => {
  const p = PROVIDER_MAP.minimax;
  globalThis.fetch = async () => jsonResponse({ base_resp: { status_code: 0 }, model_remains: [] });
  await assert.rejects(p.fetchUsage({ apiKey: "k" }), (e) => e.kind === "bad_data");
  globalThis.fetch = async () => jsonResponse({ oops: true }, 500);
  await assert.rejects(p.fetchUsage({ apiKey: "k" }), (e) => e.kind === "server");
});

test("MiniMax：降级三件套 emptyData 带 error 占位、applyConfig 原样返回", () => {
  const p = PROVIDER_MAP.minimax;
  assert.equal(p.hasUsage(null), false);
  assert.equal(p.hasUsage({ error: true }), false);
  assert.equal(p.hasUsage({ windows: [] }), false);
  assert.equal(p.hasUsage({ windows: [{}] }), true);
  assert.deepEqual(p.emptyData({}, new Error("boom")), { error: true, message: "boom" });
  const prev = { windows: [{}] };
  assert.equal(p.applyConfig(prev, { apiKey: "x" }), prev);
});

test("MiniMax：historyEntries 全窗口、notifyItems 只报 ≥bad 的窗口", async () => {
  const p = PROVIDER_MAP.minimax;
  globalThis.fetch = async () => jsonResponse(structuredClone(MM_BODY));
  const data = await p.fetchUsage({ apiKey: "k" });
  assert.deepEqual(p.historyEntries(data).map((e) => e.key), ["h5", "weekly"]);
  assert.deepEqual(p.historyEntries(data).map((e) => e.pct), [8, 19]);
  assert.deepEqual(p.historyEntries(null), []);

  assert.deepEqual(p.notifyItems(data), []); // 8/19 均低于阈值
  const hot = structuredClone(data);
  hot.windows[0].percent = 97;
  assert.deepEqual(p.notifyItems(hot), [{ key: "h5", title: "5 小时额度已用 97%" }]);
  assert.deepEqual(p.notifyItems(null), []);
});

test("spanTargetId：仅三家呈现时取末位跨列，其余 null", () => {
  assert.equal(spanTargetId(["glm", "go", "deepseek"]), "deepseek");
  assert.equal(spanTargetId(["deepseek", "glm", "go"]), "go"); // 排序末位而非注册末位
  assert.equal(spanTargetId(["glm"]), null);
  assert.equal(spanTargetId(["glm", "go"]), null);
  assert.equal(spanTargetId(["glm", "go", "deepseek", "x"]), null);
  assert.equal(spanTargetId(undefined), null);
  // 四家呈现时为完整 2×2，无需跨列
  assert.equal(spanTargetId(["glm", "go", "deepseek", "minimax"]), null);
});
