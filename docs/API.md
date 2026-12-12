# AI Coding Plan 用量监控 — 接口契约（已实测确认）

本文档列出现有供应商的用量查询接口与数据结构。所有端点均为**官方公开接口**；密钥仅用于向对应当局官方接口鉴权。

## 一、智谱 GLM（中国大陆版 `open.bigmodel.cn`）

> 鉴权：请求头 `Authorization: <apiKey>`（不加 Bearer 前缀）。
> 中国大陆版主机：`https://open.bigmodel.cn`。国际版（未启用）：`https://api.z.ai`，路径一致。

### 1. 配额/额度

```
GET https://open.bigmodel.cn/api/monitor/usage/quota/limit
Header: Authorization: <apiKey>
```

实测响应（Lite 套餐）：

```jsonc
{
  "code": 200, "msg": "操作成功", "success": true,
  "data": {
    "level": "lite",                       // lite | pro | max
    "limits": [
      { "type": "CREDIT_LIMIT", "unit": 3, "number": 5,
        "usage": 2000, "currentValue": 412, "remaining": 1587,
        "percentage": 20, "nextResetTime": 1788417614736 },   // 5小时额度（窗口最短）
      { "type": "CREDIT_LIMIT", "unit": 6, "number": 1,
        "usage": 10000, "currentValue": 869, "remaining": 9130,
        "percentage": 8, "nextResetTime": 1788933313998 }     // 每周额度
    ]
  }
}
```

字段说明：
- `level`：套餐等级 → Lite / Pro / Max。
- `limits[]`：`CREDIT_LIMIT` 表示积分额度窗口；若账号存在独立 MCP 额度会以其他 type 返回。
  - `usage` = 该窗口总额度；`currentValue` = 已用；`remaining` = 剩余；`percentage` = 已用百分比。
  - `nextResetTime` = 下次重置的 Unix 毫秒时间戳。
- 解析规则：多个 `CREDIT_LIMIT` 按 `nextResetTime` **升序**，取前条目为 5 小时窗口，后续为每周。
  亦可按 `unit/number` 映射：`unit=3,number=5`→5小时；`unit=6,number=1`→每周。
- 注意：旧文档所说的 `TOKENS_LIMIT` / `TIME_LIMIT` 类型在当前账号返回中为 `CREDIT_LIMIT`，实现按实际字段兼容。

套餐积分额度（个人版，官方口径）：
| 套餐 | 5 小时积分 | 每周积分 | 单价 |
|---|---|---|---|
| Lite | 2,000 | 10,000 | ¥118/月 |
| Pro  | 12,000 | 60,000 | ¥538/月 |
| Max  | 28,000 | 140,000 | ¥1,078/月 |

### 2. 24 小时模型用量

> 注：自 v1.1.0 起扩展不再调用以下两个 24h 接口（面板展示已移除），保留本节仅作官方接口契约的审计参考。

```
GET https://open.bigmodel.cn/api/monitor/usage/model-usage
     ?startTime=yyyy-MM-dd HH:mm:ss & endTime=yyyy-MM-dd HH:mm:ss
Header: Authorization: <apiKey>
```

时间格式必须为 `yyyy-MM-dd HH:mm:ss`，否则返回 `code 500` 参数校验失败。

```jsonc
"data": {
  "x_time": ["2026-09-02 10:00", ...],         // 每小时刻度
  "modelCallCount": [...],                       // 每时段调用次数
  "tokensUsage": [...],                          // 每时段 token
  "granularity": "hourly",
  "totalUsage": {
    "totalModelCallCount": 174,
    "totalTokensUsage": 16439326,
    "modelSummaryList": [{ "modelName": "GLM-5.3-Flash", "totalTokens": 16439326, "sortOrder": 1 }]
  },
  "modelDataList": [...], "modelSummaryList": [...]
}
```

### 3. 24 小时工具用量

```
GET https://open.bigmodel.cn/api/monitor/usage/tool-usage
     ?startTime=... & endTime=...
```

```jsonc
"data": {
  "x_time": [...],
  "networkSearchCount": [...], "webReadMcpCount": [...], "zreadMcpCount": [...],
  "totalUsage": {
    "totalNetworkSearchCount": 0, "totalWebReadMcpCount": 0,
    "totalZreadMcpCount": 0, "totalSearchMcpCount": 0,
    "toolDetails": [], "toolSummaryList": []
  },
  "granularity": "hourly"
}
```

## 二、OpenCode Go（`opencode.ai`）

> 鉴权：请求头 `Authorization: Bearer <apiKey>`。实测仅带 `Authorization` 不加 Bearer 会返回 401。
> 该接口随服务器兼容 API 于合理延迟内返回；opencode.ai 面向国际用户，需可访问该域名。

### 用量窗口

```
GET https://opencode.ai/zen/go/v1/usage
Authorization: Bearer <go-api-key>
```

实测响应：

```jsonc
{
  "usage": {
    "rolling": { "status": "ok", "percent": 1,  "resetsAt": "2026-09-03T08:25:58.730Z" },  // 5 小时窗口
    "weekly":  { "status": "ok", "percent": 27, "resetsAt": "2026-09-07T00:00:00.730Z" },
    "monthly": { "status": "ok", "percent": 36, "resetsAt": "2026-09-17T04:14:27.730Z" }
  }
}
```

- 三个窗口：`rolling`（5 小时）、`weekly`（每周）、`monthly`（每月），仅返回 `percent`（已用百分比）与 `resetsAt`（下次重置 ISO 时间），**不返回美元数值**。
- 各窗口的美元限额为**已知档位的参考值**（扩展内硬编码于 `shared/go.js`）：rolling `$12`、weekly `$30`、monthly `$60`。官方不同订阅档位或调价后该数值不再准确，仅作辅助展示，以官方页面为准。
- 鉴权失败（Key 无效）：`{"type":"error","error":{"type":"AuthError","message":"Missing API key."}}`，HTTP 401。

## 三、DeepSeek（`api.deepseek.com`，余额型）

> 鉴权：请求头 `Authorization: Bearer <apiKey>`。DeepSeek 为按量计费，无时间窗套餐额度，扩展展示余额与本地推导的消耗速度。

### 查询余额

```
GET https://api.deepseek.com/user/balance
Authorization: Bearer <ds-api-key>
```

实测响应（2026-09-09）：

```jsonc
{
  "is_available": true,               // 余额是否足以发起 API 调用
  "balance_infos": [
    { "currency": "CNY", "total_balance": "56.21",
      "granted_balance": "0.00",      // 未过期赠金（扣费优先赠金）
      "topped_up_balance": "56.21" }  // 充值余额
  ]
}
```

- 字段均为**字符串**数字，扩展解析为 number；多币种账户优先取 `CNY` 条目，否则取第一条。
- 扩展本地按日记录「今日起点余额」推导今日消耗（余额高于起点视为充值并重置起点）；
  历史趋势按「分」为单位存整数，避免取整丢精度。
- Key 无效：HTTP 401（归类 `invalid_key`）。
- 已知边界：官方未提供用量明细 API（消耗速度由本地按日差额推导，扩展刚安装时无今日数据）。

## 四、MiniMax M Plan（`api.minimax.cn`，订阅额度型）

> 鉴权：请求头 `Authorization: Bearer <订阅 Key>`。
> **需用 M Plan 订阅 Key**（套餐详情页获取，形如 `sk-cp-…`），与按量计费 API Key 相互独立、不能混用；
> 填错时接口返回 `status_code: 1003`（无权限）或 `1016`（Key 无效）。
> 官方文档：<https://platform.minimax.cn/docs/m-plan/usage-rules>（国际版主机为 `api.minimax.io`）。

### 用量查询

```
GET https://api.minimax.cn/backend/account/token_plan/remains_percent
Authorization: Bearer <订阅 Key>
```

成功响应（结构取自官方文档示例，尚未用真实订阅 Key 实测）：

```jsonc
{
  "model_remains": [
    {
      "model_name": "general",                          // 额度池名称，M Plan / Token Plan 固定为 general
      "current_interval_used_percent": "8%",           // 5 小时窗口已用百分比（字符串）
      "current_interval_total_percent": "100%",
      "current_interval_status": 1,                    // 1 正常 / 2 已用尽 / 3 无此限制
      "end_time": 1796731215319,                      // 5 小时窗口重置时间（Unix 毫秒）
      "remains_time": 1553506,                         // 距 5 小时窗口重置的剩余毫秒数
      "current_weekly_used_percent": "19%",           // 周窗口已用百分比（字符串）
      "current_weekly_total_percent": "100%",
      "current_weekly_status": 1,
      "weekly_end_time": 1797274352477,                // 周窗口重置时间（Unix 毫秒）
      "weekly_remains_time": 544690664
    }
  ],
  "base_resp": { "status_code": 0, "status_msg": "success" }
}
```

字段与解析规则：
- **百分比是字符串**（如 `"8"``%``），扩展剥离百分号后转数字；直接 `Number()` 会得到 `NaN`。
- **鉴权失败同样返回 HTTP 200**，错误在 `base_resp.status_code` 内，**不能只看 HTTP 状态码**：
  `0` 成功、`1016` Key 无效、`1003` Key 无权限或 GroupId 不匹配、`1004` 未授权/Token 不匹配。
  扩展将 1016/1003/1004 统一归类 `invalid_key`（设置页会红字提示 Key 校验失败）。
- `current_interval_status = 3` 表示该档位**无此窗口**（Scale 档不受 5 小时限额），
  此时扩展不展示 5 小时卡片，徽章自动回退到周窗口百分比。
- 额度窗口与用量口径：**Go / Explore / Build 档**中 M4、图片、视频模型仅消耗周额度，
  其他模型同时消耗 5 小时与周额度；**Scale 档**所有模型仅消耗周额度。
- 各窗口从**首次使用**时开始计时，5 小时窗口持续 5 小时、周窗口持续 7 天；
  窗口到期即恢复上限，未用完额度不结转。

已知边界：
- **验证程度**：端点可达性与错误码已用无效 Key 实测确认（`api.minimax.cn` 与国际版 `api.minimax.io` 同样返回 1016）；
  成功响应的字段结构取自官方文档示例，**尚未用真实订阅 Key 实测**。拿到真实 Key 后请跑
  `MM_KEY=<订阅 Key> npm run test:api` 复核字段名与百分比格式，再把本节措辞升级为「已实测确认」。
- 本接口只返回**百分比**，不含绝对额度值或档位名称（Go / Explore / Build / Scale），
  故面板与 Go 分栏同构，仅展示百分比与重置倒计时。
- 无公开的订阅到期日字段；如需展示到期日需另行提供（如 GLM 的手填到期日字段）。
- M Plan 额度由 MiniMax Code 与其他工具**共享**，本扩展只查询、不消耗额度。

## 五、已调研暂不接入的平台

### 硅基流动 SiliconFlow（2026-09-09 实测：接口停服，待替代）
- 原余额接口 `GET https://api.siliconflow.cn/v1/user/info`（Bearer Key）已被官方下线：
  2026-08-14 起正式停止服务，实测返回 `HTTP 410` +
  `{"code":20092,"message":"This endpoint is deprecated and is no longer available.","data":null}`。
- 官方公告承诺「后续适时提供账户层面的替代 API」，截至本文档更新尚未发布
  （docs.siliconflow.cn 更新公告）；RikkaHub #1811、new-api #6565 等第三方客户端均已移除该功能。
- 结论：待官方替代接口上线后按余额型（`mode: "balance"`）接入，届时仅需新增
  `shared/siliconflow.js` 与注册表条目。

### Xiaomi MiMo（暂不接入）
- 平台 `platform.xiaomimimo.com` 有 Token Plan 四档套餐（统一 Credit）与按量付费两种模式，
  API Key 前缀区分：`tp-`（Token Plan）/ `sk-`（按量），Base URL 亦不同
  （`token-plan-cn.` / `api.`）。
- **用量/余额查询接口均不接受 API Key 鉴权**：`/api/v1/tokenPlan/usage` 与
  `/api/v1/user/info` 实测返回 401 并跳小米账号 SSO（仅认账号 cookie）。
  cc-switch 亦卡于此（其 issue #5031/#2488）。Chrome 扩展理论上可用 `chrome.cookies`
  读登录态实现，但属账号凭据新权限 + 未文档化接口，暂不接入，留作实验性方向。
- `sk-` Key 本身可用：`GET https://api.xiaomimimo.com/v1/models` 返回 mimo-v2.5 系列模型列表。

## 六、通用边界与注意
- 套餐额度/消耗**仅统计**在官方支持工具内的编码用量；本扩展只做查询，不发起模型请求，不消耗任何套餐额度。
- `model-usage`/`tool-usage`（GLM）在账号无对应消费时返回空 body（200）或全 0，属正常。
- GLM 团队版套餐查询需额外 `Bigmodel-Organization` / `Bigmodel-Project` 请求头，本期未支持。
- OpenCode Go 当前**无**面向 API Key 的 24h 模型/工具用量接口（官方功能请求 #31084 尚未落地），故 Go 分栏仅展示三个窗口进度条。