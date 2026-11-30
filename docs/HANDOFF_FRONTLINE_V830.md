# v8.3.0 交接说明 · 前端线：收银台、发卡台、点单三页整页换新

店主 2026-12-01 立项，规矩见 [`FRONTLINE.md`](FRONTLINE.md)。这一版把三页的新版放到新地址，旧版不动；店主在门店试过说「换」以后，由主线换到原地址。

## 0. 升级后会看到的变化

- 侧栏最下面（分组的下面、「收起导航」的上面）多一栏「新版」：「发卡台（新版）」「收银台（新版）」「点单（新版）」；餐饮页（`/crm/dining`）的页签行最右边也有一个「点单（新版）」。看得到谁，和旧版的发卡台、收银台、点单一样按权限。
- 侧栏收成一列图标时：窗口高过 940 三个入口都在；高 741–940 只留第一个（带「新」角标），另外两页从新版页头的「新版 发卡台 / 收银台 / 点单」互相跳；高 740 及以下（1280×720 的收银机）这一栏不显示——那里一列图标刚好排满，多一个就要滚——点「展开导航」能看到三个。
- 这三个入口没有放进导航的入口表（`storeNav.ts`）：那张表每个岗位看得到哪几项有现成的用例逐项核对（`tests/store-nav.test.ts`），「餐饮」一组加一项还会从点一下直达变成要多点一下的分组。所以它们不占 ⌥数字，打开新版时侧栏的分组不会标成当前（「新版」一栏里对应的入口会标）；三页自己按权限拦（规矩同门店外壳对旧版的）。
- 三个新地址：`/crm/new/frontdesk`、`/crm/new/cashier`、`/crm/new/order`。打开时侧栏默认收成图标（和旧版两个台一样）。
- 新版页头有「旧版发卡台」「旧版收银台」「旧版下单」，点了回原地址。
- 旧版三页（`/crm/frontdesk`、`/crm/cashier`、`/crm/dining/order`）没有任何变化。
- 没有迁移，没有新的权限、设置与接口。

## 1. 范围

| 页面   | 文件（都在 `src/client/features/frontline/`）                                                                                                                      | 验收单                                             | 要主线补的接口                                             |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- | ---------------------------------------------------------- |
| 收银台 | `CashierDeskPage.tsx`、`CashierDeskBill.tsx`、`CashierDeskFooter.tsx`、`CashierDeskSide.tsx`、`CashierLineOps.tsx`、`cashierDeskActions.ts`、`cashierDeskModel.ts` | [`FRONTLINE_CASHIER.md`](FRONTLINE_CASHIER.md)     | [`FRONTLINE_CASHIER_API.md`](FRONTLINE_CASHIER_API.md)     |
| 发卡台 | `IssueDeskPage.tsx`、`IssueDeskGuests.tsx`、`IssueDeskOrder.tsx`、`issueDeskModel.ts`                                                                              | [`FRONTLINE_FRONTDESK.md`](FRONTLINE_FRONTDESK.md) | [`FRONTLINE_FRONTDESK_API.md`](FRONTLINE_FRONTDESK_API.md) |
| 点单   | `OrderDeskPage.tsx`                                                                                                                                                | [`FRONTLINE_ORDER.md`](FRONTLINE_ORDER.md)         | [`FRONTLINE_ORDER_API.md`](FRONTLINE_ORDER_API.md)         |

三页共用的「就地问一句」在 `deskKit.tsx`；侧栏的「新版」一栏与页头互相跳的链接在 `FrontlineNav.tsx`。

操作方式照「收银员工作台」demo：一个输入框走到底，F 键做动作，需要追问时在页面右下就地问一句，Esc 一层层退；除当场授权（柚子现有的 `AuthorizeDialog`）外不弹对话框。

### 登记处的改动（请主线复核）

| 文件                                                | 加了什么                                                                                                                                        |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/client/App.tsx`                                | 三个按需加载的页面、三条路由 `new/frontdesk`、`new/cashier`、`new/order`（和旧版两个台在同一层）                                                |
| `src/client/components/StoreRail.tsx`               | 三个新地址加进「默认收起侧栏」的名单；分组下面挂一行前端线自己的入口部件（`features/frontline/FrontlineNav.tsx`，换到原地址以后连这一行一起删） |
| `src/client/features/dining/DiningPage.tsx`         | 页签行最右边加「点单（新版）」链接（有点单权限才显示）；多导出一个 `DINING_TABS`（就是原来的页签表），新版点单的页头用它列出餐饮的其他几页      |
| `src/client/features/pay/ScanPay.tsx`               | `PendingScan`、`savePending`、`loadPending` 三个原有的东西加了 `export`，新版收银台的扫码付接着用                                               |
| `package.json`、`package-lock.json`                 | 版本号 8.3.0                                                                                                                                    |
| `CHANGELOG.md`、`docs/ROADMAP.md`、`docs/README.md` | 变更记录、更新记录、文档索引                                                                                                                    |

旧页面原来的行为没有改。

## 2. 迁移

没有。服务端、`src/shared/`、权限表、依赖都没有改动。

## 3. 新页面怎么守 `FRONTLINE.md` 第 6 节的规矩

- **只调现有接口**：三页只调柚子现有的接口，没有新接口。
- **写操作**：发牌、换牌、挂账、点单、结账、收款等走 `src/client/features/frontdesk/pending.tsx` 的操作编号与「结果待确认」；扫码付接着用 `ScanPay.tsx` 的本机保存。
- **钱**：金额是整数分，显示用 `Money`；应收、实收用 `<Money size="key">`。
- **权限**：按钮按 `can(...)` 显示，服务端照旧拦。
- **样式**：只用柚子现有的色标与字号，没有写死的颜色，没有小于 12 像素的字。
- **还没有接口的功能**：页面上写「暂未开放」，清单在各页的「要主线补的接口」。
- **快捷键**：照 demo 的键位，和旧版不一样的逐条写在各页验收单里。读卡器感应新版还没接。

## 4. 已执行的验证

见本文件末尾「验证记录」。

## 5. 验收要点

- 逐条照三份验收单走；重点看「不允许出现的」。
- 前端线没验证过的（请独立验收时重点看）：桌台流程（演示库没开桌台）、称重和时价菜、加料、退菜的经理授权、读卡器、发卡台「上次未结离店」的授权、三台目标设备上除「不横向溢出」以外的细节。
- 新版与旧版并排用时账要对得上：在新版发的牌、点的菜、收的款，旧版三页与流水、日结里都看得到，反过来也一样（用的是同一套接口）。

## 6. 第二步（换到原地址）之前要做的

照 `FRONTLINE.md` 第 5 节，由主线做；前端线这边要先补齐：

- 别的页面跳到旧版三页时带的地址参数，新版还不认的，清单在各页验收单「换到原地址之前要核对的」。
- 各页验收单里「没验证过的」在门店真机上走一遍。

## 7. 后面还有

- **三页的收尾**：收银台的个人常用导航、操作日志核对、餐饮退菜；发卡台的读卡器感应、会员偏好、预约技师；点单的读卡器、桌台流程。`OrderDeskPage.tsx` 已经接近 1500 行，再加功能要先拆文件。
- **第二波：钟房、房态中心**（`FRONTLINE.md` 第 8 节）：做好后单独请店主确认、另登记版本号。技师排位照店主 2026-11-25、11-26 定的规则；demo 与它不一样的地方逐条列给店主。主线 8.2.37 改过房态中心（轮钟先开房候排、技师到房核对手牌才计时），第二波要按最新的 `main` 重新对照。
- **要主线补的接口**：三份清单里的事项排进 `ROADMAP.md` 以后，前端线再把页面上的「暂未开放」接上。

## 8. 可以复制给测试 AI 的指令

```text
测前端线 PR（标题【前端线】）。报告第一行写：【前端线·测试】→ 前端线 · PR #<号> · <完整 SHA>。
范围：/crm/new/frontdesk、/crm/new/cashier、/crm/new/order 三个新页面；旧版三页应当一点没变。
照 docs/FRONTLINE_FRONTDESK.md、docs/FRONTLINE_CASHIER.md、docs/FRONTLINE_ORDER.md 三份验收单逐条走，重点是「不允许出现的」和「没验证过的」。
另外核对：在新版发牌、点单、结账以后，旧版三页、流水、日结里的数对得上；cli check 全部通过。
问题按文件归线：src/client/features/frontline/ 里的归前端线，其余归主线。
```

## 验证记录

2026-12-01，前端线在本机做的（本机开发库与独立的浏览器验收库，没有连门店的任何库）：

- `npm run lint`、`npm run typecheck`、`npm run check:code`、`npm run check:docs`、`npm run check:gov`、排版检查：通过。
- `npm run test:unit`：672 条通过。
- `npm run build` 后 `npm run check:bundle`：首屏主包 887 KB（上限 900 KB）。
- `scripts/check-line-scope.mjs`：通过，改动都在前端线的范围里。
- 新版的浏览器用例 `e2e/frontline-cashier.spec.ts`（9 条）、`e2e/frontline-frontdesk.spec.ts`（8 条）、`e2e/frontline-order.spec.ts`（8 条）：在照 CI 的步骤灌好演示数据的独立库上，门店电脑、平板横屏、平板竖屏三个项目连跑两遍，每遍通过 63、按尺寸跳过 12、失败 0；跑完 `cli check` 全部通过；紧跟在后面的 `futian-1126`、`gifts`、`hand-tag-manage`、`legacy`、`line-move`（门店电脑）14 条照样通过。小屏电脑、手机两个项目在 `playwright.config.ts` 里只收固定的几个文件，新用例不在里面（前端线不能改这份配置）；1280×720 与 360×800 的版面在门店电脑项目里另开窗口核对。
- 用浏览器自动操作逐项走查（演示库 `demo-reset` 的数据）：发卡台 44 项、收银台 68 项、点单 43 项，全部通过（侧栏「新版」一栏、页头互跳链接和最后两处小修都加上以后，重置数据完整跑的）。另外核对了入口、权限、四个尺寸不横向溢出、浅色与深色。
- 旧版三页在原地址仍是原来的页面；侧栏在 1920×1080、1355×903、1280×720、1024×768 下分组列表都不用滚。

没有做的：集成测试全量、浏览器验收全量没有在本机跑，交 CI（PR 上全量通过）；门店真机没有试。
