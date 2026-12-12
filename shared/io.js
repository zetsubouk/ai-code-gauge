// 设置导入校验：把任意 JSON 规整为可安全写入 storage 的设置对象；不合法即抛错。
// 数字区间做钳制而非拒绝，导入更宽容；字符串字段严格校验。

export function validateSettingsImport(data) {
  if (!data || typeof data !== "object" || !data.settings || typeof data.settings !== "object") {
    throw new Error("文件缺少 settings 字段，不是本扩展的配置导出");
  }
  const s = data.settings;
  const p = s.providers && typeof s.providers === "object" ? s.providers : {};
  const glm = p.glm && typeof p.glm === "object" ? p.glm : {};
  const go = p.go && typeof p.go === "object" ? p.go : {};
  const ds = p.deepseek && typeof p.deepseek === "object" ? p.deepseek : {};
  const mm = p.minimax && typeof p.minimax === "object" ? p.minimax : {};
  if (glm.planExpiry && !/^\d{4}-\d{2}-\d{2}$/.test(String(glm.planExpiry))) {
    throw new Error("GLM 到期日期格式应为 YYYY-MM-DD");
  }
  const clampNum = (v, def, min, max) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, n));
  };
  return {
    providers: {
      glm: {
        enabled: glm.enabled !== false,
        apiKey: typeof glm.apiKey === "string" ? glm.apiKey.trim() : "",
        planExpiry: typeof glm.planExpiry === "string" ? glm.planExpiry : "",
      },
      go: {
        enabled: go.enabled === true,
        apiKey: typeof go.apiKey === "string" ? go.apiKey.trim() : "",
      },
      deepseek: {
        enabled: ds.enabled === true,
        apiKey: typeof ds.apiKey === "string" ? ds.apiKey.trim() : "",
      },
      minimax: {
        enabled: mm.enabled === true,
        apiKey: typeof mm.apiKey === "string" ? mm.apiKey.trim() : "",
      },
    },
    // 面板顺序：仅保留合法 id 的子序列；缺失/未知项由 orderedProviders 补齐/忽略
    providerOrder: Array.isArray(s.providerOrder)
      ? s.providerOrder.filter((id) => ["glm", "go", "deepseek", "minimax"].includes(id))
      : [],
    refreshMin: clampNum(s.refreshMin, 10, 1, 30),
    // 0 = 不循环（仅显示第一家）；其余钳制到下拉框可选区间
    badgeCycleSec: Number(s.badgeCycleSec) === 0 ? 0 : clampNum(s.badgeCycleSec, 10, 5, 60),
    notify: s.notify === true,
  };
}

/**
 * 配置文件中历史数据部分的校验（schemaVersion 1 起携带）：把任意 JSON 规整为
 * {history: {prov: {key: [{d, p}]}}} 与 {balanceLedger: {prov: {day, start}}}；
 * 剔除非法/不完整条目，无历史数据时两个字段均为 null。
 */
export function validateHistoryImport(data) {
  const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  const h = data && typeof data.history === "object" && data.history ? data.history : {};
  const history = {};
  for (const [prov, keys] of Object.entries(h)) {
    if (!keys || typeof keys !== "object") continue;
    const keyOut = {};
    for (const [key, arr] of Object.entries(keys)) {
      if (!Array.isArray(arr)) continue;
      const clean = arr
        .filter((e) => e && typeof e.d === "string" && DAY_RE.test(e.d) && Number.isFinite(Number(e.p)))
        .map((e) => ({ d: e.d, p: Math.round(Number(e.p)) }));
      if (clean.length) keyOut[key] = clean;
    }
    if (Object.keys(keyOut).length) history[prov] = keyOut;
  }

  const led = data && typeof data.balanceLedger === "object" && data.balanceLedger ? data.balanceLedger : {};
  const balanceLedger = {};
  for (const [prov, entry] of Object.entries(led)) {
    if (entry && typeof entry === "object" && typeof entry.day === "string" && DAY_RE.test(entry.day)
      && Number.isFinite(Number(entry.start))) {
      balanceLedger[prov] = { day: entry.day, start: Number(entry.start) };
    }
  }

  return {
    history: Object.keys(history).length ? history : null,
    balanceLedger: Object.keys(balanceLedger).length ? balanceLedger : null,
  };
}
