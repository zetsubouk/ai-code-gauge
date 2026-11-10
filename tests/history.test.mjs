// shared/history.js 每日快照存储测试
import { test } from "node:test";
import assert from "node:assert/strict";
import { upsertDay, lastDays, describeTrend, mergeHistory, MAX_DAYS, TREND_DAYS } from "../shared/history.js";

test("upsertDay：新日期追加，旧顺序保持升序", () => {
  let arr = upsertDay([], "2026-09-01", 10);
  arr = upsertDay(arr, "2026-09-02", 20);
  assert.deepEqual(arr, [{ d: "2026-09-01", p: 10 }, { d: "2026-09-02", p: 20 }]);
});

test("upsertDay：同日覆盖为最新值，不产生重复", () => {
  let arr = upsertDay([], "2026-09-01", 10);
  arr = upsertDay(arr, "2026-09-01", 55);
  assert.deepEqual(arr, [{ d: "2026-09-01", p: 55 }]);
});

test("upsertDay：百分比钳制并取整", () => {
  const arr = upsertDay([], "2026-09-01", 142.6);
  assert.equal(arr[0].p, 100);
  assert.equal(upsertDay([], "2026-09-01", -5)[0].p, 0);
  assert.equal(upsertDay([], "2026-09-01", "abc")[0].p, 0);
});

test("upsertDay：有界保留最近 MAX_DAYS 天", () => {
  let arr = [];
  for (let i = 1; i <= MAX_DAYS + 5; i++) {
    const day = i <= 31 ? `2026-01-${String(i).padStart(2, "0")}` : `2026-02-${String(i - 31).padStart(2, "0")}`;
    arr = upsertDay(arr, day, i);
  }
  assert.equal(arr.length, MAX_DAYS);
  assert.equal(arr[0].d, "2026-01-06"); // 最早 5 天被丢弃
  assert.equal(arr.at(-1).d, "2026-02-04");
});

test("upsertDay：非法入参不抛错，按空历史处理", () => {
  assert.deepEqual(upsertDay(null, "2026-09-01", 10), [{ d: "2026-09-01", p: 10 }]);
  assert.deepEqual(upsertDay("junk", "2026-09-01", 10), [{ d: "2026-09-01", p: 10 }]);
});

test("lastDays：取最近 n 天，非法入参返回空数组", () => {
  const arr = Array.from({ length: 10 }, (_, i) => ({ d: `d${i}`, p: i }));
  assert.equal(lastDays(arr).length, TREND_DAYS);
  assert.equal(lastDays(arr, 3).at(-1).d, "d9");
  assert.deepEqual(lastDays(null), []);
  assert.deepEqual(lastDays("junk"), []);
  assert.deepEqual(lastDays([], 7), []);
});

test("describeTrend：无数据返回 null", () => {
  assert.equal(describeTrend([]), null);
  assert.equal(describeTrend(null), null);
  assert.equal(describeTrend("junk"), null);
});

test("describeTrend：单日为首日态（avg=null）", () => {
  assert.deepEqual(describeTrend([{ d: "2026-09-08", p: 6 }]), {
    days: 1,
    today: 6,
    avg: null,
  });
});

test("describeTrend：多日取日均四舍五入，today 取最新一条", () => {
  const arr = [
    { d: "d1", p: 8 },
    { d: "d2", p: 15 },
    { d: "d3", p: 22 },
    { d: "d4", p: 28 },
  ];
  assert.deepEqual(describeTrend(arr), { days: 4, today: 28, avg: 18 }); // (8+15+22+28)/4 = 18.25 → 18
});

test("describeTrend：超过 7 天只按最近 7 天计算", () => {
  const arr = Array.from({ length: 9 }, (_, i) => ({ d: `d${i}`, p: i * 10 })); // 最近 7 条：20..80
  const t = describeTrend(arr);
  assert.equal(t.days, 7);
  assert.equal(t.today, 80);
  assert.equal(t.avg, Math.round((20 + 30 + 40 + 50 + 60 + 70 + 80) / 7)); // 50
});

test("mergeHistory：extra 按天并入 base，同日以 extra 覆盖，百分比口径钳制", () => {
  const base = { glm: { h5: [{ d: "2026-09-01", p: 10 }, { d: "2026-09-02", p: 20 }] } };
  const merged = mergeHistory(base, { glm: { h5: [{ d: "2026-09-02", p: 999 }, { d: "2026-09-03", p: 30 }] } });
  assert.deepEqual(merged.glm.h5, [
    { d: "2026-09-01", p: 10 },
    { d: "2026-09-02", p: 100 }, // 同日 extra 覆盖，钳制 0–100
    { d: "2026-09-03", p: 30 },
  ]);
  assert.equal(base.glm.h5.length, 2); // 不修改入参
});

test("mergeHistory：余额型供应商按 raw 合并（保留「分」为单位精度）", () => {
  const merged = mergeHistory(
    { deepseek: { balance: [{ d: "2026-09-07", p: 6000 }] } },
    { deepseek: { balance: [{ d: "2026-09-08", p: 5621 }] } },
    { rawProviders: ["deepseek"] },
  );
  assert.deepEqual(merged.deepseek.balance, [{ d: "2026-09-07", p: 6000 }, { d: "2026-09-08", p: 5621 }]);
});

test("mergeHistory：非法入参安全兜底", () => {
  assert.deepEqual(mergeHistory(null, null), {});
  assert.deepEqual(mergeHistory({ glm: { h5: [{ d: "2026-09-01", p: 10 }] } }, { glm: { h5: "junk" } }).glm.h5,
    [{ d: "2026-09-01", p: 10 }]);
});
