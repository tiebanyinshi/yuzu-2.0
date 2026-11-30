# 8.2.47 · 柚子饭堂网页与饭堂账号停用（WCP 应用工作台第 4 批）

店主 2026-11-30 定（`docs/V8242_APP_WORKBENCH.md` 第 3 节第 4 批、AW-5、AW-6）。员工吃饭、巡场、跟柚子说已经都在员工小程序的工作台里（员工小程序 1.8.0），饭堂网页不再需要。

## 1. 店主的决定

- 饭堂账号全部停用（含保安部）：员工用 WCP 账号登录员工小程序。
- `staff.yuzusystem.xyz` 只留提示页，不关域名（已贴出去的巡场二维码是 `https://staff.yuzusystem.xyz/#patrol=<码>`，员工小程序里「安保巡场 → 扫码巡场」认，手机相机扫开看到提示页）。
- 店主 2026-12-01：微信「扫普通链接二维码打开小程序」不配。提示页写「请打开员工小程序（汤崎 WCP）→ 工作台」（吃饭、跟柚子说）与「请打开员工小程序（汤崎 WCP）→ 工作台 → 安保巡场 → 扫码巡场，扫这个码」（巡场），不写也不暗示微信自己扫码能直接打开小程序。
- 删饭堂网页的代码与它的浏览器用例。
- 饭堂负责人、厨师角色去掉：职责由 WCP 岗位权限 `canteen.menu`、`canteen.checkin`、`canteen.mailbox` 承担（8.2.44）。
- 巡场去掉「没对上 WCP 账号按旧巡场部门」的过渡（8.2.44 留到这一批）。

## 2. staff 域名现在是什么样

员工端口（`CANTEEN_PORT`，`src/server/modules/canteen/portal.ts`）只做三件事，不连数据库、不要饭卡码密钥、不存 Cookie：

| 请求 | 回什么 |
| --- | --- |
| `GET /<STAFF_QR_VERIFY_FILE>` | 微信校验文件的内容（纯文本，8.2.46）：代码照旧，店主定了不配，不配就不挂 |
| 其余 `GET`、`HEAD`（含 `/`） | 一张提示页：内嵌样式、没有脚本和外部资源、`cache-control: no-cache`、CSP 只放内嵌样式 |
| `/api/*`（含编码过的 `/%61pi/…`）与别的方法 | 410 `{ error: { code: 'CANTEEN_WEB_RETIRED', message: '柚子饭堂网页已停用，请在员工小程序里使用' } }` |

还开着旧网页的手机一请求就拿到 410；网页的离线外壳（service worker）下一次更新时拿到的是提示页。

## 3. 删了什么、留了什么

| | 删了 | 留着 |
| --- | --- | --- |
| 网页 | `src/canteen-app/`、`vite.canteen.config.ts`、`build:canteen` 与 `dev:canteen` | 门口终端与后台用的部件已在 8.2.43-2 挪到 `src/client/canteen-kit/` |
| 账号 | 网页的开通（开通码、开通卡片、重新开通）、登录、改密码、换头像；自己登记（`registration.ts`）与注册海报；员工小程序线停用「用饭堂账号登录」「用旧饭堂账号对上」（#104）以后，饭堂自己的登录核对与会话（`portal-auth.ts`）也删了；名单不再核对工号和以前登记的用户名撞不撞 | 饭卡（`canteen_employees`）与它对上的 WCP 账号 |
| 提醒 | 饭点提醒（网页推送 `lib/web-push.ts`、`canteen/push.ts`、每分钟的发送任务、后台「饭点提醒」页签） | 员工小程序首页的此刻卡写着这一餐和菜（ACCOUNT_UNIFY UA7） |
| 角色 | 后台不再选负责人、厨师；概览不再数负责人、厨师；换食堂部门不再核对厨师、负责人；`canEditMenu`、`canScan`、`canUseMailbox` | 库里 `canteen_employees.role` 列照旧（不改表）；后台接口照旧收下传来的角色（不传为普通员工） |
| 巡场 | 「巡场部门」「手机上能看记录的人」两项设置与按它们的判断；员工端口上的 `/api/canteen/patrol/*` | 员工小程序上的巡场（`patrolAccess`、`patrolDayPortal`、`recordPatrolCheckin` 签名不变）；场所码打印照旧用「员工入口地址」 |
| 设计台 | 「员工食堂」版面（界面、样例、默认版面） | 库里以前存的 `canteen` 版本照旧留着，不再列出 |
| 后台 | 柚子信箱给负责人在手机上看的那一套（`managerMailbox` 等） | 后台与员工小程序的柚子信箱照旧 |

失败次数限制 `AttemptLimiter` 挪到 `src/server/lib/attempt-limiter.ts`（供应商入口、对账链接、门口终端还在用）；饭卡身份的类型 `CanteenSessionEmployee` 挪到 `canteen/types.ts`，从 `canteen/index.ts` 导出。

## 4. 数据（迁移 784）

不删表、不删列、不停用饭卡（饭卡是员工小程序里吃饭的身份，按 `staffmp_canteen_links` 对着 WCP 账号）。只清网页留下、从此没人用的凭证：

- 饭堂的登录会话：`canteen_sessions` 全部（员工小程序过渡期的饭堂身份会话已由 #104 停用；`staffmp_canteen_sessions` 的标记按外键级联删）；
- 网页推送：`web_push_keys` 那一行（私钥）删掉；`canteen_push_subscriptions` 的推送地址、两把钥匙换成占位并停用（推送地址本身就能往那台手机发通知），行与发送记录留着；
- 还没用掉的开通码清掉。

这几张表都没有只追加的保护。回滚只撤登记（凭证回不来，回到 8.2.46 后员工重新登录网页、重新打开提醒即可）。

## 5. 员工小程序线做的（主线不改它的目录）

员工小程序线的 #104（先合进 main）停用了「用柚子饭堂账号登录」与「用旧饭堂账号密码对上」，`staffmp/canteen.ts` 的 `dutiesOf` 去掉了饭堂身份按饭堂角色的那一支。主线合进来以后删了 `portal-auth.ts` 与 `canEditMenu`、`canScan`；门口终端的 sha256 改成自己算（原来借用饭堂会话的 `canteenTokenHash`）。

## 6. 测试

- `tests/canteen-retired.test.ts`（不要数据库）：提示页、旧巡场码地址、410、开员工端口不要密钥；`tests/staff-qr-verify-v8246.test.ts` 改成不连数据库。
- `tests/canteen.test.ts` 直接调饭堂的规则函数；`tests/patrol.test.ts` 按 WCP 保安部建人，核对没对上的不能巡场；`tests/wcp-app-perms.test.ts` 核对旧负责人没有职责、巡场去掉过渡。
- 浏览器：`e2e-canteen/retired.spec.ts`（手机尺寸看提示页、接口 410）与原来的 `terminal.spec.ts`。
