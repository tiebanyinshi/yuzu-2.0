# 技师手机端（WCP 应用工作台 + 汤崎 OA 小程序）

> 面向门店**保健部**技师的个人移动终端，纳入 **WCP 应用工作台**（`/admin/apps` → `/admin/tech-mobile`）并在 **汤崎 OA 员工小程序 → 工作台 → 功能模块** 呈现。核心机制：WCP 员工账号一人一机强绑定与小程序换机审批、部门岗位权限控制、预约订单「钟房推送 → 技师本人确认 → 回执推回钟房待客到店」闭环、钟单与实时收派钟提醒、只读提成明细与提成申诉。

---

## 1. 业务定位与边界

- **所属部门**：门店技师归口**保健部（`wellness`）**，通过 `technicians.staff_id` 与 WCP 员工账号 1:1 关联（复用迁移 `793` 的唯一约束 `technicians_staff_id_uq`）。
- **权限边界**：
  - 技师手机端**只读本人钟单、收派钟提醒与提成明细**，允许**预约指定技师本人**对推送到手机端的预约订单执行「确认接钟」或「婉拒并填原因」，并允许**派钟技师本人**到岗核对客人手牌起钟以及结束服务下钟（距离项目结束剩余 5 分钟以内可直接下钟；超过 5 分钟须填写提前结束原因，自动推送钟房提醒并记入日志）。
  - **不可在手机端执行**跨人查看、手动改提成、发起加钟 / 退钟 / 转钟、更改房态或直接发卡结账；此类业务仍由钟房、房态中心及收银台在 CRM 端执行。
  - **单据数据唯一来源**：预约单复用 `bookings`（迁移 `974` 的 `stage` 与迁移 `977` 的回执列），钟单复用 `technician_sessions`，收派钟提醒直接由 `clockroom.ts` 的 `logEvent` 钩子实时入账并推送，提成明细复用 `commission.ts`（`settledTechnicianLines` + `withCommission` + `commissionSettings`，金额一律整数「分」）。

---

## 2. 后台权限与默认岗位分配

共新增 4 项权限（均定义在 `src/shared/permissions.ts` 与 `src/shared/positions.ts`，迁移 `977_tech_mobile.sql` 同步写入 `position_suggestions` 与 `position_config_log`）：

| 权限码 | 中文名 | 权限列 | 默认岗位 | 说明 |
| --- | --- | --- | --- | --- |
| `techMobile.use` | 技师手机端 · 使用 | `own`（本人） | 保健部员工 `wellness.staff`、保健部负责人 `wellness.lead`、总经办 `gmo`、超级管理员（总裁 / 技术支持部） | 在汤崎 OA 工作台进入技师手机端：绑定手机、发起换机申请、看本人钟单与收派钟提醒、确认 / 婉拒预约接钟 |
| `techMobile.commission` | 技师手机端 · 查看提成 | `own`（本人） | 同上 | 查看本人今日 / 本周 / 本月提成汇总、只读提成明细与生效规则，并提交提成异议申诉 |
| `techMobile.manage` | 技师手机端 · 管理 | `dept`（本部门） | 保健部负责人 `wellness.lead`、总经办 `gmo`、超级管理员 | 在 WCP 应用工作台进入 `/admin/tech-mobile`：查看今日预约回执看板、关联技师名册与 WCP 员工账号、复核提成申诉、配置应用设置 |
| `techMobile.deviceApprove` | 技师手机端 · 换机审批 | `approve`（审批） | 保健部负责人 `wellness.lead`、人力行政部负责人 `hr.lead`、总经办 `gmo`、超级管理员 | 审批员工在小程序提交的换机申请，或在后台强制解绑遗失 / 故障设备 |

WCP 后台「权限与岗位」中可按岗位模板微调，或在员工个人账号上做特例增减。

---

## 3. 一人一机绑定与小程序换机审批

### 3.1 强绑定约束（`tech_mobile_devices`）

- 同一时刻：**1 个 WCP 员工账号最多 1 台生效设备**（`tech_mobile_devices_staff_active_uq`），**1 台手机设备最多绑定 1 个生效账号**（`tech_mobile_devices_key_active_uq`）。
- 设备标识由小程序端持久生成并存放在本机存储中，请求 `/api/tech-mobile/*` 时通过 `X-Device-Key`、`X-Device-Model`、`X-Device-Os` 请求头携带。
- 解绑 / 换机只写 `revoked_at` / `revoke_reason` / `revoked_by`，不物理删除记录，保留完整审计轨迹。
- 当应用设置开启 `strictDeviceBind = true`（默认开启）时，未绑定设备或使用非绑定设备访问业务接口（确认预约、查看钟单 / 提成、提交申诉）会返回明确的设备错误码（`DEVICE_UNBOUND` / `DEVICE_MISMATCH`），引导员工完成首次绑定或提交换机审批。

### 3.2 换机审批闭环（`tech_mobile_rebind_requests`）

1. **员工发起**：员工更换手机后在汤崎 OA 小程序进入「换机审批」，填写换机原因（1–200 字，携带 `clientKey` 幂等键）。在新手机提交时自动附带 `new_device_key` / 型号 / 系统；在旧手机提前申请时新设备标识可留空。同一员工同时仅允许 1 条 `pending` 申请（`tech_mobile_rebind_requests_pending_uq`）。
2. **提醒审批人**：提交后实时向具备 `techMobile.deviceApprove` 权限的保健部负责人 / 人力行政部负责人发送 OA 站内通知。
3. **审批执行**：审批人在 WCP 后台 `/admin/tech-mobile` 或小程序主管审批入口执行批准 / 驳回：
   - **批准**：作废该员工原生效设备（`revoke_reason = 'rebind_approved'`），若申请单带有新设备且未被他人占用则直接激活新绑定；同时清理该员工原小程序会话（`staffmp_sessions`）迫使旧机下线，并写入 `tech_mobile_events` 与 OA 站内通知。
   - **驳回**：记录驳回原因并通知申请人，原绑定保持不变。
4. **员工撤回**：待审批状态下员工本人可随时撤回。

---

## 4. 预约订单接钟确认闭环

```
钟房新建 / 登记已付款 / 手动推送预约
  └─▶ bookings.tech_confirm_status = 'pending'，写 tech_mobile_events(booking_pushed)
  └─▶ 向该技师 WCP 账号发送 OA 站内通知（「预计」写门店时间的几月几日几点）
        │
        ▼
技师本人在手机端看到待确认预约（仅本人可见、仅本人可操作）
  ├─▶ 点击「确认接钟」（POST /api/tech-mobile/bookings/:id/confirm，带 idempotency clientKey）
  │     ├─ bookings.tech_confirm_status = 'confirmed'，记 tech_confirmed_at / tech_confirmed_by
  │     ├─ 若 bookings.stage 处于 accepting / confirming，自动推进为 ready（待使用）并补齐 accepted_at / accepted_by
  │     ├─ 写 tech_mobile_events(booking_confirmed, mobile → clockroom)
  │     └─ 向具备 booking.technician 权限的钟房岗位发送 OA 站内通知：「等待客人到店」
  │
  └─▶ 点击「婉拒接钟」（POST /api/tech-mobile/bookings/:id/decline，必填原因 1–200 字）
        ├─ bookings.tech_confirm_status = 'declined'，记 tech_decline_reason
        ├─ 写 tech_mobile_events(booking_declined, mobile → clockroom)
        └─ 向钟房发送 OA 站内通知提醒改派技师；钟房调整后可点「重推技师」再次推送
```

---

## 5. 钟单、收派钟提醒与提成

- **本人钟单（`GET /api/tech-mobile/sessions`）**：按营业日（默认今日）读取当前技师在 `technician_sessions` 中的全部钟单，包含状态、房间、项目、钟型（排钟 / 点钟 / 加钟 / 扩钟）、上下钟时刻、预计下钟时刻及手机端接钟状态；待上钟状态手牌号脱敏展示，避免未到岗直接照抄起钟。
- **到岗核对手牌起钟与结束服务下钟（`POST /api/tech-mobile/sessions/:id/start`、`POST /api/tech-mobile/sessions/:id/finish`，2026-12-21 需求）**：
  - 到岗起钟：仅限本人待上钟单，须输入客人完整手牌号核对（复用 `arriveCore`），支持 `clientKey`「结果待确认」原样重提；核对不符拒起钟并记 `room_tag_checks` 异常，不占用操作编号；
  - 结束服务下钟：仅限本人上钟中钟单，按 `earlyFinishCheckOf`（含暂停顺延）判定距离计划结束的剩余时间——剩余 ≤ 5 分钟（含已到点/超时）可直接结束；严格超过 5 分钟须填写原因（2–200 字），下钟同时向钟房值班岗位推送 OA 通知、在钟房看板右上角实时弹窗提醒，并写入钟房日志（`technician_events`）、同步流水（`tech_mobile_events`）与审计日志（`audit_logs`）。
  - 操作编号：接钟、到岗起钟、下钟这几笔（业务类型 `technician_state`）记在技师上，与钟房停牌、休假那几样同一个口径，前台按编号查回得到这位技师。2026-12-24 以前记的是钟单号，那时的旧行查回时核对不上是技师号就给空，不猜（Issue #976，`clockroom-queue.ts` 的 `technicianOfOp`）。原样重提、确认作废照旧，只认编号与原请求。
- **开房派单 5 分钟占屏接钟与超时闭环（`GET /api/tech-mobile/dispatches/pending`、`POST /api/tech-mobile/dispatches/:id/accept`，2026-12-15 需求 3）**：
  - 由后台「WCP 设置 → 技师手机端 → 开房派单 5 分钟占屏接钟与超时倒牌/标红」（`dispatchAcceptEnabled`，默认关闭）显式放行，避免新版汤崎 OA 员工小程序（1.19.0）发布前对旧版客户端误倒牌；
  - 开启后，康美部开房派单给已关联员工账号的技师时，钟单记入 `mobile_dispatch_status = 'pending'`、`mobile_accept_deadline = 派单时刻 + 5 分钟`，汤崎 OA 手机端弹出 5 分钟占屏接钟界面并震动提醒；
  - 技师点击「立即接钟」（`clientKey` 幂等）后取消弹窗，并写入 `mobile_start_deadline = 接单时刻 + 10 分钟`；
  - 若满 5 分钟未接单，超时扫检（`sweepMobileDispatchTimeouts`）置为 `expired`、自动将技师倒牌至队尾并写钟房日志；
  - 若接单后满 10 分钟仍未在对应包房终端起钟，扫检记 `mobile_start_overdue_at`、写钟房日志，前端钟房页面自动标红该技师并在右上角弹出提醒卡片。
- **实时收派钟提醒（`GET /api/tech-mobile/reminders`）**：`clockroom.ts` 的 `logEvent` 在同一事务中调用 `notifyClockEventTx(tx, e)`，将派钟、上钟、下钟、加钟、取消、退钟、叫号、转钟、换项目等事件写入 `tech_mobile_events` 并推送 OA 站内通知。
- **只读提成与申诉（`GET /api/tech-mobile/commission`、`POST /api/tech-mobile/disputes`）**：
  - 按 `today` / `week` / `month` 统计当前技师已结账与未结账明细提成（复用 `commission.ts`：两档专业/资深、按分钟板块单价 + 扩钟固定提成 + 扩钟页确认金额），受应用设置 `showCommission` 与权限 `techMobile.commission` 双重控制。
  - 技师对任意一笔明细存在疑问时，可在手机端提交申诉（`clientKey` 幂等），由后台 `/admin/tech-mobile` 复核并记录结果、回传站内通知。

---

## 6. 数据表与迁移

- 迁移文件：`977_tech_mobile.sql` / `978_tech_mobile_validate.sql`（技师手机端首期）、`686_tech_sync_extend_dispatch.sql` / `687_tech_sync_extend_dispatch_validate.sql`（单双钟加钟与开房派单手机端接钟/超时追踪列）。
- 回滚脚本：`docs/rollback/687_tech_sync_extend_dispatch_validate.down.sql` → `docs/rollback/686_tech_sync_extend_dispatch.down.sql`；`docs/rollback/978_tech_mobile_validate.down.sql` → `docs/rollback/977_tech_mobile.down.sql`。
- 新增表：`tech_mobile_devices`、`tech_mobile_rebind_requests`、`tech_mobile_disputes`、`tech_mobile_events`（只追加，`yuzu_forbid_mutation` 触发器保护）；`bookings` 新增 5 列回执字段；`technician_sessions` 新增 7 列手机端派单接钟与超时字段。

---

## 7. 加锁顺序与并发安全

详见 `docs/LOCKING.md` 第 12 节「技师手机端」。

---

## 8. 后续分批安排

- **第 1 批（主线）**：数据库迁移、4 项权限与默认岗位、WCP 应用工作台 `/admin/apps` + `/admin/tech-mobile`、钟房预约页推送与状态回执、全部 `/api/tech-mobile/*` 与 `/api/admin/tech-mobile/*` 接口与集成测试。
- **第 2 批（员工小程序线）**：在 `src/server/modules/staffmp/` 挂载 `/api/tech-mobile/*` 白名单与 `techMobileHub` 入口，在 `staff-miniprogram/` 工作台「功能模块」落地技师手机端与换机审批小程序页面（含早/晚班屏幕亮度调节），并通过微信开发者工具验证。
