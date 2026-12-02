# 前端线第三波交接说明 · 一线页面全部做完，剩下的交主线

需求方 2026-12-02：前端线这一轮到此为止，后面的工作交主线开发会话继续。规矩见 [`FRONTLINE.md`](FRONTLINE.md)（第三波见第 9 节）；第二波的交接见 [`HANDOFF_FRONTLINE_WAVE2.md`](HANDOFF_FRONTLINE_WAVE2.md)。

信息截止：2026-12-02，按 GitHub 上 `main`（`f10b130`）与 PR #131（`claude/stoic-carson-jlnikj`）读取。

## 0. 现在的状态

需求方「收银员工作台」原型里的一线页面，前端线都做成了新版，放在 `/crm/new/*`。旧版地址与页面一页没动。

| 批次                                        | 页面                                                                               | 在哪                              |
| ------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------- |
| 第一波（8.3.0）                             | 发卡台、收银台、点单                                                               | main                              |
| 第二波（8.3.10）                            | 钟房、房态；收银台收尾                                                             | main，标签 `v8.3.10`（`6da1f9c`） |
| 第三波第 1–4 组（8.3.10）                   | 休闲娱乐、沽清、客诉台账、餐厅入口、桌台、平板点餐与上菜、后厨出品；新版各页认刷卡 | main，标签 `v8.3.10`              |
| 第三波第 5–6 组（登记 8.3.11，实发 8.3.15） | 柜况、泡池、大屏（上钟播报、上钟轮播、导览三合一）、吧台                           | PR #131，CI 全绿，等主线复核合并  |

每页一份验收单 `docs/FRONTLINE_<页>.md`、一份要主线补的接口清单 `docs/FRONTLINE_<页>_API.md`。

## 1. 交主线：合并、发版、部署

1. **复核并合并 PR #131**。它改到了路由（`App.tsx` 四条）和版本号，照 `FRONTLINE.md` 第 3 节由主线合。主线草稿 #129 若先合用掉 8.3.11，#131 照「先合先用」顺延到下一个号：`package.json`、`CHANGELOG.md` 标题、`docs/ROADMAP.md` 两行、`docs/FRONTLINE.md` 第 9 节一起改。
2. **部署到演示库**：demo（`demo.yuzusystem.xyz`）2026-12-02 07:27 还在 `ec60cde`（标签 `v8.3.9`），没有前端线第二、三波，也没有滴卡修复。请有服务器权限的人照 `docs/DEPLOY_TEST_SERVER.md` 执行 `cd ~/yuzu-demo && ./scripts/update.sh v8.3.10`；#131 合并、打出标签后再更新一次。确认方法：打开 `/api/ping`，`commit` 不再是 `ec60cde`。

## 2. 要请店主确认的

1. **泡池「点钟不动牌」**（需求方泡池第 3 条选 C）：要把后台「钟房规则」里点钟后的排位改成不动牌，全店生效，钟房、房态也跟着变。店主 2026-11-25、11-26 定的是点钟下钟后排队尾。新版泡池页不改设置，照服务端现在的规则排。
2. **第二波和店主既有规则不一样的几条**：已在主线草稿 #122 的评论里转给店主（新版房态详情右栏常驻、钟房规则 `afterDesignated` 改 `keep`、上线时 `backToEnd` 改 `false`、排队的钟、安排记录改、休息大厅床位、锁牌外出不限时）。店主回复后写在那条评论下面，要改程序的排进主线。

## 3. 交主线：服务端要补的能力

新版页面上服务端还没有的功能都照放入口，点了提示「暂未开放」。逐项的「柚子现在 / 要的 / 建议接口 / 验收」在各页清单里，一共 157 项。先做哪几项，请主线和需求方一起定。

| 清单                                                              | 项数 | 清单                                                                  | 项数 |
| ----------------------------------------------------------------- | ---- | --------------------------------------------------------------------- | ---- |
| [`FRONTLINE_CASHIER_API.md`](FRONTLINE_CASHIER_API.md) 收银台     | 18   | [`FRONTLINE_TABLES_API.md`](FRONTLINE_TABLES_API.md) 桌台             | 12   |
| [`FRONTLINE_ORDER_API.md`](FRONTLINE_ORDER_API.md) 点单           | 14   | [`FRONTLINE_TABLET_API.md`](FRONTLINE_TABLET_API.md) 平板点餐与上菜   | 11   |
| [`FRONTLINE_ROOMS_API.md`](FRONTLINE_ROOMS_API.md) 房态           | 13   | [`FRONTLINE_BAR_API.md`](FRONTLINE_BAR_API.md) 吧台                   | 11   |
| [`FRONTLINE_KITCHEN_API.md`](FRONTLINE_KITCHEN_API.md) 后厨出品   | 13   | [`FRONTLINE_SCREENS_API.md`](FRONTLINE_SCREENS_API.md) 大屏           | 10   |
| [`FRONTLINE_FRONTDESK_API.md`](FRONTLINE_FRONTDESK_API.md) 发卡台 | 12   | [`FRONTLINE_COMPLAINTS_API.md`](FRONTLINE_COMPLAINTS_API.md) 客诉台账 | 9    |
| [`FRONTLINE_CLOCKROOM_API.md`](FRONTLINE_CLOCKROOM_API.md) 钟房   | 8    | [`FRONTLINE_LOCKER_API.md`](FRONTLINE_LOCKER_API.md) 柜况             | 7    |
| [`FRONTLINE_MEALGATE_API.md`](FRONTLINE_MEALGATE_API.md) 餐厅入口 | 6    | [`FRONTLINE_POOL_API.md`](FRONTLINE_POOL_API.md) 泡池                 | 6    |
| [`FRONTLINE_SOLDOUT_API.md`](FRONTLINE_SOLDOUT_API.md) 沽清       | 4    | [`FRONTLINE_LEISURE_API.md`](FRONTLINE_LEISURE_API.md) 休闲娱乐       | 3    |

另外两条不在清单里、但前端线碰到了的：

- **页面安全策略放行本机设备桥**：`src/server/app.ts` 的 `PAGE_CSP` 是 `connect-src 'self'`。门店外壳选了终端后会连 `ws://127.0.0.1:17890`（`DEFAULT_BRIDGE_PORT`），每次都会报一条 CSP 违规（现在是 Report-Only，不拦）。建议 `connect-src` 加上 `ws://127.0.0.1:17890 ws://localhost:17890`；改成生效之前必须加。新版各页已改成只在选了终端时才连桥。
- **侧栏 1280×720 展开时多出 18 像素**：停在旧版钟房、旧版前台页时，当前组的二级入口每个 44 像素高，业务域那一列自己放不下（和「新版」一栏无关，改之前就有）。要改 `StoreRail.tsx` 或 `storeNav.ts`。

## 4. 上线前要在门店做的

- **真读卡器试滴卡**：到现在只用浏览器模拟过快、中、慢三档键盘式读卡器，门店真读卡器、本机设备服务报的读卡都没试过。部署后在新版发卡台、收银台、房态、点单、休闲娱乐、客诉台账、餐厅入口、桌台、平板上菜、柜况、泡池、吧台各滴一次（需求方截图里的测试卡见 `FRONTLINE_CASHIER.md`、`FRONTLINE_ROOMS.md` 的刷卡一节）。
- 各页验收单「没验证过的」一节：本机演示数据造不出来的情况（跨营业日、真断网、真柜锁控制器、厨房大屏字号等），要在门店或测试服补走。

## 5. 换到原地址

店主说「换」以后，由主线把新版换到原地址、旧版移到 `-old`：改 `App.tsx` 的路由、`features/frontline/frontlinePaths.ts` 的两张表（`FRONTLINE_PATHS`、`LEGACY_PATHS`）、`StoreRail.tsx` 的「默认收起侧栏」名单（`FRONTLINE.md` 第 5 节）。新版页面之间互跳、回旧版都从 `frontlinePaths.ts` 取地址，页面里不另写。

## 6. 前端线留下的小尾巴（不挡上线）

- 收银台收款时扫码枪把付款码快速扫进金额框：被当成刷卡拦下，提示「刷卡没有读」，不如「这像是付款码，没有收」贴切。不会收钱。要改得让 `deskCard.ts` 在暂停时把读到的那串交给页面。
- 有选项的问句里「数字键先等一下，防读卡器头几个字」，现在有四份写法（`roomDeskModel` 的 `createDigitHold`、发卡台、收银台、点单各一份），可以收进 `deskCard.ts`。
- 用例里模拟读卡器靠 `keyboard.type` 的间隔，CI 机器再慢下来可能偶发失败；`slowReader` 给 CDP 的 timestamp 页面上并不按它算（注释说法不准）。更稳的做法是在页面里按 `performance.now()` 派发，或在测试构建里注入识别器的时钟。
- 大屏：正在退出全屏的那一下又按 F10，这次 F10 会被吞掉（再按一次就进）。旧版也这样。

## 7. 本机照 CI 条件跑用例（前端线这一轮的做法）

CI 的浏览器验收和本机开发库有三处不一样，前端线这一轮踩过：

1. CI 每条通道一个新库，只灌 `seed-demo`、`seed-inventory-demo`、`seed-frontdesk-demo`、`seed-billing-demo`、`seed-legacy-demo` 五块，没有场景块（没有演示厨房、挂档口的菜），收银员没开班。用例要自己建数据、用完收拾，跑完还要过 `cli check`。
2. CI 用构建版、不读 `.env`，所以扫码通道没开，页面带 Report-Only CSP（`watchWrites` 会把 `POST /api/csp-report` 记成一次写）。
3. 同一条通道里别的用例会关功能开关（`dining-817` 收尾关餐饮，`clockroom` 关技师）。新版用例都在 `beforeAll` 里看开关、关着就临时打开，`afterAll` 恢复（照 `e2e/frontline-order.spec.ts`）。

复现：另建一个库，只灌上面五块；`npm run build` 后在别的目录用 `node dist/server/index.js` 起应用（设 `DATABASE_URL`、`PORT`、`STATIC_DIR`，不读 `.env`）；`E2E_BASE_URL=http://127.0.0.1:<端口> npx playwright test e2e/frontline-*.spec.ts e2e/viewports.spec.ts --trace off`；按 CI 的顺序先跑 `clockroom`、`dining-817` 再跑新版用例；最后 `node dist/server/cli.js check`。

## 8. 版本号

前端线这一轮：第二波与第三波第 1–4 组随 8.3.10 发（#115 合并时写的 8.3.9 与主线撞号，主线 #127 改记 8.3.10）；第三波第 5–6 组登记 8.3.11（#131）；主线复核合并时 8.3.11（#129）、8.3.12（#132）、8.3.13（#133）、8.3.14（#134）已先合，实发 8.3.15。之后谁先合谁用下一个号。
