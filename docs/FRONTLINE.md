# 前端线：前台一线三页整页换新（店主 2026-12-01 立项）

## 0. 一句话

同事（店主在 GitHub 上的协作者）的 Claude 会话，按它做的「收银员工作台」demo 的版面和操作方式，把前台一线的三个页面整页换掉：**收银台**（`/crm/cashier`）、**发卡台**（`/crm/frontdesk`）、**点单**（`/crm/dining/order`）。只换页面：接口、结账、余额、数据库、业务规则照旧是柚子那一套，归主线。

## 1. 店主定的（2026-12-01）

- **授权**：开「前端线」。同事的 Claude 会话在自己的 `claude/*` 分支上开发、推送、开 PR；不部署（部署照旧只用 `main` 上的版本标签，`docs/RELEASE_V800.md`）。
- **整页重做可以**：这是「先看柚子里有没有，有就补全，不另做一套」（`docs/CASHIER_MERGE.md`）的例外。例外只到页面这一层：不另建第二套结账、余额、数据库或规则；收银员工作台 demo 里已经并进柚子的部分（8.2.27 前台界面、快捷键、改良，8.2.30 收银合并）照旧是柚子的规则，新页面接着用。
- 版本号、分两步切换、旧版什么时候删等几条是主线开发会话先定的默认做法，见 `docs/PENDING_DECISIONS.md`「前端线」，店主有不同意见再改。

## 2. 目录与分工

| 类别                               | 文件                                                                                                                                                                                                                                                                                                                                                        | 说明                                         |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| 前端线自己的                       | `src/client/features/frontline/`（三页和它们的部件）、`docs/FRONTLINE*.md`（这一份、各页验收单、要主线补的接口）、`docs/HANDOFF_FRONTLINE*.md`、`tests/frontline-*.test.ts`、`e2e/frontline-*.spec.ts`                                                                                                                                                      | 随便改                                       |
| 登记处（只加挂接的几行，主线复核） | `src/client/App.tsx`（路由）、`src/client/components/StoreRail.tsx` 与 `storeNav.ts`（侧栏入口）、`src/client/features/dining/DiningPage.tsx`（点单页签的入口）、`src/client/features/pay/ScanPay.tsx`（扫码付挂接）、`docs/ROADMAP.md`、`docs/PENDING_DECISIONS.md`、`docs/README.md`、`package.json` 与 `package-lock.json`（只改版本号）、`CHANGELOG.md` | 不改旧页面原来的行为                         |
| 不改                               | `src/server/`、`src/shared/`、迁移、权限表、依赖、旧版三页的文件（`src/client/features/frontdesk/`、`src/client/features/dining/` 里登记处以外的）、已有的 `tests/` 与 `e2e/` 用例、两条小程序线的目录                                                                                                                                                      | 要主线加能力或改部件，在主线开着的 PR 上留言 |

引用（import）柚子现有的部件、hooks、接口类型照常可以。CI 的「线范围」检查（`scripts/check-line-scope.mjs`）按标题【前端线】或「前端线」标签认这条线，改了上表前两行以外的文件不通过。

## 3. PR、报告与合并

- **PR**：标题以【前端线】开头、打「前端线」标签；一条线同时只开一个 PR，从草稿开始；说明开头写这条线管哪些目录、报告第一行怎么写。
- **报告第一行**：`【前端线·测试】→ 前端线 · PR #<号> · <完整 SHA>`；评论开头写【前端线·开发】【前端线·测试】，末尾署名照 `AGENTS.md`「提交、PR 与评论」。按文件归线：上表第一行的文件里的问题归前端线，其余的归主线。
- **合并**（店主 2026-12-01 改：主线一天发好几版，前端线的 PR 等主线来合时一再冲突）：
  - **前端线自己合**，下面几条都满足才合：① PR 最后一个提交（完整 SHA）上 CI 全绿，含「线范围」检查；② Codex 审查在这个提交上跑完、没有问题（档位与名额照 `AGENTS.md`「Review guidelines」与 `docs/REVIEW.md`，最多 3 轮），最近一次安全审查也没有报问题（报了的等店主定）；③ 只改前端线自己的文件（上表第一行），登记处只动 `CHANGELOG.md`、`docs/ROADMAP.md`、`docs/README.md`（「线范围」检查的摘要页写「前端线可以自己合并」）；④ 用合并提交合进 `main`，不部署、不打标签。
  - **主线合**：改到路由、侧栏、点单页签、扫码付、版本号、待确认这几处登记处（`src/client/App.tsx`、`StoreRail.tsx`、`storeNav.ts`、`DiningPage.tsx`、`ScanPay.tsx`、`package.json` / `package-lock.json`、`docs/PENDING_DECISIONS.md`）的，照旧等主线开发会话复核以后由主线合。
  - 两种都一样：分支落后 `main` 的先把 `main` 合进来，再等 CI 与审查；合并以后看 `main` 上这次合并的全量 CI，前端线的改动弄挂的由前端线马上修（`main` 没过时别的 PR 都不合，`docs/TESTING.md` 第 6.3 节）；店主要自己合的照店主的。

## 4. 版本号

- 这一批（三页）登记 **8.3.0**。前端线的 PR 自己改版本号（`npm version 8.3.0 --no-git-tag-version`）、在 `CHANGELOG.md` 写一段；合并后 CI 自动打 `v8.3.0`。
- 主线在它合并之前照旧用 8.2.x，不用 8.3.0；8.3.0 合并之后主线从 8.3.1 起。分支上的版本号与 `main` 冲突时，后合的一方顺延到比 `main` 大的号，版本号不倒退。
- 第二波（钟房、房态中心）登记 **8.3.10**（主线 8.3.6（#123）、8.3.7（#122）、8.3.8（#125）、8.3.9（#126）先合，顺延；#115 合并时还写着 8.3.9，主线 #127 改号）。

## 5. 分两步换，不让 `main` 的用例红

现在有 50 多个浏览器用例文件按 `/crm/cashier`、`/crm/frontdesk`、`/crm/dining` 测旧版。新页面一上来就占原地址，这些用例在 PR 和 `main` 上都会挂；`main` 的全量没过时别的 PR 都合不了（`docs/TESTING.md` 第 6.3 节）。所以分两步：

1. **第一步（前端线的 PR，8.3.0）**：新版放新地址 `/crm/new/cashier`、`/crm/new/frontdesk`、`/crm/new/order`；旧版的地址、页面与用例都不动。侧栏加「新版」入口，新版页头有「旧版」入口回原地址。新版自己的浏览器用例放 `e2e/frontline-*.spec.ts`。
2. **第二步（店主在门店试过、说「换」以后）**：主线开发会话开一个小 PR：新版占原地址，旧版移到 `/crm/cashier-old`、`/crm/frontdesk-old`、`/crm/dining/order-old`，`/crm/new/*` 跳到原地址，旧用例的地址跟着改。别的页面跳过来带的参数（例如从房态中心、客房去收银台带的来访、入住单）新版要认得，切换前按验收单逐条核对。
3. **旧版什么时候删**：换过去以后在门店用满两周、店主说可以再删；删由主线做。
4. **店主 2026-12-02 定了合并哪几页、每页补什么、餐饮四页怎么分步换**（QM1–QM8）：见 [`FRONTLINE_MERGE.md`](FRONTLINE_MERGE.md)。换页由主线做，每一步一个 PR。
5. **店主 2026-12-03 改了（QM9、QM10）**：旧版不搬去 `-old`、换上去就删（上面第 2、3 步作废）；8.3.25 起 `<原地址>-old`、`/crm/dining/<页签>-old` 只剩一条规则跳回原地址（查询参数照带），`/crm/new/*` 的跳转照旧。

## 6. 新页面的规矩（验收单里逐条要有）

- **只调柚子现有的接口**。写操作（发牌、挂账、换牌、结账、开台、点单、收款……）一律走柚子现有的操作编号与「结果待确认」：前台与餐饮桌台用 `src/client/features/frontdesk/pending.tsx`，判断用 `lib/api` 的 `isRejected` / `notSentAsRejection`；提交前本机保存原编号与原请求，保存不了就不发；不另写一套提交逻辑（`AGENTS.md`「开发约定」）。
- **钱**：金额是整数分；显示用 `Money`，应收、实收、找零、会员余额等关键金额用 `<Money size="key">`。
- **权限**：按钮照旧按 `can(...)` 显示，服务端照旧拦；不改权限表。
- **部件与样式**：`DataTable`、`Dialog` / `Sheet`、`EmptyState`、`QtyInput`、`LoadFailed`；色标、字号用柚子现有的（浅色、深色都要），字不小于 12 像素；`npm run check:gov` 的小字、手写表格、手写弹窗基线只降不升（`docs/CONVENTIONS.md` 第 4 节）。
- **三台目标设备**都看过：商米 D3 Pro（1920 × 1080，系统缩放时 1280 × 720）、商米 V3（360 × 800）、小米平板（1355 × 903），见 `docs/DEVICES.md`。
- **还没有接口的功能**：demo 里有、柚子还没有接口的，页面上先不显示或写「暂未开放」，不写「等主线加接口」这类给开发看的话；清单写进「要主线补的接口」（`docs/FRONTLINE_*.md`），主线排进 `docs/ROADMAP.md` 再接。
- **快捷键、读卡、扫码**与旧版一致（`docs/V82227_HOTKEYS.md`）；不一样的写进验收单。
- **敲手牌号的地方都认刷卡**（需求方 2026-12-01）：USB 键盘式读卡器（光标在不在输入框里都认，读卡器打进框里的字恢复成滴卡前的、它的回车不跑页面原来的回车动作）与本机设备服务（桥）报的读卡都收；先按芯片号查绑定，查到了等于店员敲了这个牌号，没绑定而本身像牌号的（扫了印着牌号的码）才当牌号，都不是就写「这张卡没绑手牌：请在后台『手牌与前台 → 手牌池』绑定，这一次先手输牌号」。同一次操作（一张接待单、一次结账……由页面定）里重复刷同一张不再读，只提示「A8071 本次已刷」。多张按页面需要读：发卡台男 / 女数量框里滴卡，数量框只记滴了几张（按刷到的牌的分区记男或女），旁边接待单列出刷到的手牌号（顶替自动分的牌），不能发的（已在店、已锁、停用、分区不符）不加进来并写原因；收银台滴别组的牌是「加入本单」。手输照旧一直能用。共用部件 `src/client/features/frontline/deskCard.ts`（`useDeskCardSwipe`），各页不另写一份。

## 7. 交 PR 之前

- 从最新 `main` 拉分支。跑 `npm run lint && npm run typecheck && npm run check:code && npm run check:docs && npm run check:gov && npm run format:check && npm run test:unit && npm run build && npm run check:bundle`，再照 `npm run test:plan` 列的跑；新版的浏览器用例在独立演示库上跑过（`docs/COMMANDS.md`）。
- 每页一份验收单（含「不允许出现的」）、一份「要主线补的接口」清单，放 `docs/FRONTLINE_*.md`；交接说明 `docs/HANDOFF_FRONTLINE*.md`（`AGENTS.md`「阶段与门禁」）。

## 8. 第二波：钟房、房态中心

做好以后单独请店主确认。技师排位照店主 2026-11-25、11-26 定的规则（规则在主线，前端线不改）；demo 与它不一样的地方逐条列给店主，店主改了由主线改规则，前端线再跟着改页面。

## 9. 第三波：剩下的一线页面

需求方 2026-12-01 对剩下的 13 页（合成 11 份 demo）逐页选完做法，照前两波先放 `/crm/new/*`、旧版不动，两页一组写进柚子。第 1 组休闲娱乐、沽清随 8.3.10 一起（PR #115，需求方要求尽快上，前端线同一时间只开一个 PR，所以追加进来）；验收单 `docs/FRONTLINE_LEISURE.md`、`docs/FRONTLINE_SOLDOUT.md`，要主线补的接口 `docs/FRONTLINE_LEISURE_API.md`、`docs/FRONTLINE_SOLDOUT_API.md`。第 2–4 组客诉台账、餐厅入口、桌台、平板点餐与上菜、后厨出品也追加进 #115（需求方 2026-12-01 要求做完直接推）；验收单与要主线补的接口照同样命名：`docs/FRONTLINE_COMPLAINTS.md`、`FRONTLINE_MEALGATE.md`、`FRONTLINE_TABLES.md`、`FRONTLINE_TABLET.md`、`FRONTLINE_KITCHEN.md`，各自的 `*_API.md`。第 5–6 组柜况、泡池、大屏（上钟播报、上钟轮播、导览三合一）、吧台登记 8.3.11（主线 8.3.11 #129、8.3.12 #132、8.3.13 #133、8.3.14 #134 先合，照「先合先用」顺延到 8.3.15），另开一个 PR：验收单 `docs/FRONTLINE_LOCKER.md`、`FRONTLINE_POOL.md`、`FRONTLINE_SCREENS.md`、`FRONTLINE_BAR.md`，各自的 `*_API.md`。泡池「点钟不动牌」是改全店的钟房规则，要店主确认后在后台设置里改，页面不改设置。前端线这一轮到此结束，剩下的（合并部署、店主确认、157 项要主线补的接口、上线前门店要做的）交主线，见 [`HANDOFF_FRONTLINE_WAVE3.md`](HANDOFF_FRONTLINE_WAVE3.md)。侧栏「新版」一栏到 16 个入口，列几个按侧栏剩下的实际高度算（`frontlineNavFit.ts`）。泡池里「点钟派钟、下钟都不动牌」改的是店主定的钟房规则，要店主确认（草稿 #122）。
