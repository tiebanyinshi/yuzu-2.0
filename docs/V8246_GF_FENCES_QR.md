# 8.2.46 业财法审批接「确认作废」、staff 域名的扫码校验文件（员工小程序线 2026-12-01）

员工小程序线（第 3 批，员工小程序 1.8.0）要在小程序里发起、处理业财法审批，提了两样主线的活；同一版顺带把冲销「只限当月」改按营业日算（店主 2026-12-01「按营业日算，让主线照这个修」，见 8.2.45 的 `PENDING_DECISIONS` 8.2.45-1/2）。

## 1. 业财法审批的确认作废（迁移 `782`、`783`）

回复在路上丢了时，小程序先按操作编号查（`GET /api/erp/ops/:key?type=…`），查不到就作废（`POST /api/erp/ops/:key/abandon`）；作废以后带同一编号的原请求晚到也被拒（`OP_ABANDONED`），不会在员工以为没提交时生效。与采购、报销等已有的类型同一套（`src/server/lib/fences.ts`）。

| 类型        | 是什么                                                             | 编号挂在哪                   | 查到时回的 `refId` |
| ----------- | ------------------------------------------------------------------ | ---------------------------- | ------------------ |
| `gf_create` | 发起一张审批单（`POST /api/gf/docs` 及报销、出差、招待等各类发起） | `gf_docs.client_key`         | 审批单 id          |
| `gf_act`    | 处理一步（`POST /api/gf/docs/:id/act`：同意、退回、驳回）          | `gf_flow_actions.client_key` | 审批单 id          |

- 只能查、作废自己的（`SELF_OPS`）：发起看 `gf_docs.created_by`，处理看 `gf_flow_actions.actor_id`；作废记录也记在作废人名下，别人借这个编号查是 403。不另要权限。
- 发起在写审批单之前、处理在原样重提核对之后（同一编号重提照旧回原结果）查作废记录。
- 编号已经有结果（审批单建了、那一步记了）时作废不登记，回「已有结果」由小程序查回（`fenceKey` 在编号锁里查 `gf_docs`、`gf_flow_actions`；Codex 审查 #102）。
- 迁移 `782` 只把两个类型加进 `idempotency_keys`、`op_fences` 的类型约束（与迁移 `162` 同一写法），新约束先 `NOT VALID`；`783`（不在事务里）再单独 `VALIDATE`，校验旧行时不挡读写。回滚先 `783` 再 `docs/rollback/782_gf_op_fences.down.sql`（删这两个类型的作废记录，再把约束改回去）。

## 2. staff 域名的扫码校验文件

微信「扫普通链接二维码打开小程序」要在 `staff.yuzusystem.xyz` 根目录放一个校验文件。员工端口（`CANTEEN_PORT`，staff 域名指向它）按环境变量挂：

- `STAFF_QR_VERIFY_FILE`：微信给的文件名，只认根目录下的 `.txt`（字母、数字、`_`、`-`）；
- `STAFF_QR_VERIFY_CONTENT`：微信给的内容，一行可见字符。

两个一起配，只配一个、写错了启动就报。只挂这一个路径，`text/plain`；别的路径照旧。第 4 批停用柚子饭堂网页与饭堂账号时，staff 域名留作告知页，这个校验文件照旧保留。

## 3. 验收

- `tests/govflow-op-fences-v8246.test.ts`：发起、处理两种的查到、别人 403、作废后原编号重提被拒。
- `tests/staff-qr-verify-v8246.test.ts`：配了回纯文本、没配不挂、别的路径读不出；配置校验。
- 约束、迁移清单、回滚：`op-fences-constraint`、`migrations-list`、`schema-health`、可回滚用例。
