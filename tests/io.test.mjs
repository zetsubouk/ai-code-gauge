// shared/io.js 设置导入校验测试
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateSettingsImport, validateHistoryImport } from "../shared/io.js";

test("完整合法配置：原样规整通过", () => {
  const s = validateSettingsImport({
    app: "ai-code-gauge",
    settings: {
      providers: {
        glm: { enabled: true, apiKey: " k1 ", planExpiry: "2026-12-31" },
        go: { enabled: true, apiKey: "k2" },
        deepseek: { enabled: true, apiKey: "k3" },
        minimax: { enabled: true, apiKey: "k4" },
      },
      providerOrder: ["go", "glm", "deepseek", "minimax"],
      refreshMin: 15,
      badgeCycleSec: 30,
      notify: true,
    },
  });
  assert.equal(s.providers.glm.apiKey, "k1"); // trim
  assert.equal(s.providers.glm.planExpiry, "2026-12-31");
  assert.equal(s.providers.go.enabled, true);
  assert.equal(s.providers.deepseek.apiKey, "k3");
  assert.equal(s.providers.minimax.apiKey, "k4");
  assert.equal(s.providers.minimax.enabled, true);
  assert.deepEqual(s.providerOrder, ["go", "glm", "deepseek", "minimax"]);
  assert.equal(s.refreshMin, 15);
  assert.equal(s.badgeCycleSec, 30);
  assert.equal(s.notify, true);
});

test("providerOrder：未知 id 剔除、非数组归空（由 orderedProviders 补齐）", () => {
  const s = validateSettingsImport({
    settings: { providers: {}, providerOrder: ["junk", "deepseek", "go", "minimax", 42] },
  });
  assert.deepEqual(s.providerOrder, ["deepseek", "go", "minimax"]);
  const s2 = validateSettingsImport({ settings: { providers: {} } });
  assert.deepEqual(s2.providerOrder, []);
});

test("缺 settings 字段：拒绝", () => {
  assert.throws(() => validateSettingsImport(null), /settings/);
  assert.throws(() => validateSettingsImport({ foo: 1 }), /settings/);
  assert.throws(() => validateSettingsImport("junk"), /settings/);
});

test("到期日期格式非法：拒绝", () => {
  assert.throws(
    () => validateSettingsImport({ settings: { providers: { glm: { planExpiry: "2026/12/31" } } } }),
    /YYYY-MM-DD/
  );
});

test("数字区间钳制而非拒绝；enabled 默认值与弹窗口径一致", () => {
  const s = validateSettingsImport({
    settings: {
      providers: { glm: {}, go: {}, minimax: {} },
      refreshMin: 99,
      badgeCycleSec: 1,
      notify: "yes",
    },
  });
  assert.equal(s.refreshMin, 30); // 钳到上限
  assert.equal(s.badgeCycleSec, 5); // 钳到下限
  assert.equal(s.providers.glm.enabled, true); // glm 缺省开启
  assert.equal(s.providers.go.enabled, false); // go 缺省关闭
  assert.equal(s.providers.minimax.enabled, false); // minimax 缺省关闭
  assert.equal(s.notify, false); // 仅布尔 true 生效
});

test("apiKey 非字符串时归空", () => {
  const s = validateSettingsImport({
    settings: { providers: { glm: { apiKey: 12345 }, go: { apiKey: null } } },
  });
  assert.equal(s.providers.glm.apiKey, "");
  assert.equal(s.providers.go.apiKey, "");
});

test("badgeCycleSec=0（不循环）原样保留；其余照旧钳制", () => {
  assert.equal(validateSettingsImport({ settings: { providers: {}, badgeCycleSec: 0 } }).badgeCycleSec, 0);
  assert.equal(validateSettingsImport({ settings: { providers: {}, badgeCycleSec: 3 } }).badgeCycleSec, 5); // 钳到下限
});

test("validateHistoryImport：规整合法条目、剔除非法、无数据返回 null", () => {
  const r = validateHistoryImport({
    history: {
      glm: { h5: [{ d: "2026-09-01", p: "12" }, { d: "bad", p: 5 }, { d: "2026-09-02", p: 20.4 }], weekly: "junk" },
      go: null,
    },
    balanceLedger: { deepseek: { day: "2026-09-08", start: "56.21" }, junk: 42 },
  });
  assert.deepEqual(r.history.glm.h5, [{ d: "2026-09-01", p: 12 }, { d: "2026-09-02", p: 20 }]);
  assert.equal(r.history.glm.weekly, undefined);
  assert.equal(r.history.go, undefined);
  assert.deepEqual(r.balanceLedger, { deepseek: { day: "2026-09-08", start: 56.21 } });

  assert.deepEqual(validateHistoryImport({}), { history: null, balanceLedger: null });
  assert.deepEqual(validateHistoryImport(null), { history: null, balanceLedger: null });
});
