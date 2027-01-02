# 界面手艺规范（2026-12-04 吸收 5 套 UI skill）

本规范适用于收银台、前台大屏、平板与手持机。按 `yuzu-ui` 从当前任务定位章节。先遵守 `AGENTS.md`，具体界面按本文和[设计规范](DESIGN.md)、[动效与反馈](UI_V8016.md)、[目标设备](DEVICES.md)核对。营销页、品牌视觉与英文排版另查各自说明。

2026-12-04 从五组设计资料中提取门店操作规则，2026-12-14 撤下仓库内八份参考副本。[旧版来源、原件与许可](https://github.com/tiebanyinshi/yuzu-2.0/tree/2a8f32ba955166c8eeb0ed53cfb46d7bae2f496a/.claude/skills)仅供追溯。文中 UUPM、TASTE、IMP、HM、EMIL 分别指 ui-ux-pro-max、design-taste-frontend、impeccable、hallmark、Emil Kowalski 的设计资料。括号中的出处编号对应当时的版本。

写页面前先读 `DESIGN.md` 的「公共部件」与「字号」两节、`UI_V8016.md` 第 2 节、`DEVICES.md`；这份管「手艺」，不重复那几份已写的。

## 1. 布局与屏幕适配

- 三台目标设备的任何尺寸都不横向滚动整页；宽表格在自己的容器里横滚（`DataTable` 自带），或窄屏改成卡片列表（UUPM、IMP adapt；一致 DEVICES）。
- 断点按我们的设备定：核对窗口是 1920 × 1080、1280 × 720、1355 × 903、360 × 800，会员工作台的栏宽断点是 900 / 1280 / 1536（skill 主张 375 / 768 / 1024 / 1440 通用断点，不采纳：我们只适配三台设备，以真机为准）。
- 同一部件放在宽窄不同的位置时，按容器宽度（`@container`）排，不按视口断点（IMP layout、UUPM；一致 DESIGN 余额卡片）。三栏工作台的栏宽见第 10 节。
- 整屏高度用 `h-dvh`、`min-h-dvh`，不写 `h-screen`、`100vh`（EMIL mobile-native、HM gates 6a；一致 CONVENTIONS 第 4 节）。
- 吸顶、固定的条（「结果待确认」黄条、`NetworkBanner`、底部操作条）不盖住内容和键盘焦点：下面的内容让出高度，能聚焦的控件加 `scroll-mt-*`（UUPM focus-not-obscured、TASTE）。
- 两个 `sticky top-0` 叠在一起时，第二个的 `top` 等于第一个的高度（HM gates 56）。
- 要横向裁掉的容器用 `overflow-x-clip`，不用 `overflow-hidden`（后者让里面的 sticky 失效）（HM gates 34）。
- 下拉、气泡、浮层要逃出 `overflow` 的祖先：用 `Overlay` 或 `fixed` 定位，不在卡片里绝对定位（IMP operate）。
- 贴着输入框、按钮弹出的下拉（物料搜索、分类级联这类）不只往下开：用 `lib/dropPlacement` 的 `useDropPlacement` 按看得见的范围（屏幕减去会裁剪它的滚动区）算，下面放不下、上面更宽敞就往上翻，高度收到放得下为止（2026-12-14：单据页的「添加物料」在 1280 × 720 上被底部操作条盖住、只露出一行；`e2e/inventory-layers.spec.ts`）。
- 同一行里「一组说明 + 按钮」：说明那组写 `flex-1 basis-*`（起始宽，例如 `basis-56`），窄屏放不下时整组换到按钮上面一行；只写 `flex-1` 起始宽是 0，永远不换行，手机上被按钮挤成一列一个字（2026-12-14，单据页底部操作条）。
- 长文字旁边的短标签（单位「/盒」、状态「已生效」、「这一行不要了」、小标题「商品图」）写 `shrink-0 whitespace-nowrap`，让长文字去换行；单号、日期这种一串的写 `whitespace-nowrap`，一行放不下就整段换到下一行（`flex-wrap`，靠右的用 `ml-auto`）。固定宽的几栏（例如三个 84px 的数）手机上放不下时拆成两行排，不让 `1fr` 那栏被挤到 0（2026-12-17，#555 扫供应链 113 个弹窗与抽屉；`e2e/inventory-layers.spec.ts` ④）。
- 页面过场的 `animation` 不用 `both` 收尾带 `transform`：播完留下的 `translateY(0)` 也算 transform，里面 `position: fixed` 的条改成相对这一块定位（成本卡手机底部的合计条贴着这一页的底、盖住「一键生成成本」）。只要开始前的起点就写 `backwards`（2026-12-17，#555；`e2e/cost-cards.spec.ts`）。
- 新浮层的层级跟着同类公共部件用，不写 `z-[9999]` 这类随手的大数（UUPM z-index-management）。
- 内层滚动区（抽屉内容、长列表、侧栏）加 `overscroll-contain`，滚到头不带动整页（EMIL mobile-native；与 CONVENTIONS「侧边栏划不动」同一类）。
- 侧栏里的卡片不压缩，矮屏时整栏滚（一致 DESIGN「布局」）。
- 切页签、返回时保留已填的内容、筛选和滚动位置（UUPM state-preservation；一致 UI_V8016 `usePageEnter`、`SubNav` 页签写进地址）。

## 2. 密度与字号

- 操作界面允许高密度：密度按使用频率与决策复杂度定，不为留白牺牲效率（IMP operate）。
- 一个视图（弹窗算一个）只有一个实心主按钮，次操作一两个，其余收进菜单；快捷键条、菜品格子这类同类多项不算（TASTE、UUPM primary-action、HM gates F4）。
- 做决定要的信息放在同一处，不让人记住上一屏再操作（IMP critique-rubric；一致 DESIGN：会员信息始终可见、核对页「之前 → 之后」）。
- 不需要打断的事先想行内编辑或右侧 `Sheet`，弹窗不是第一选择（IMP operate）。
- 不拿「一排同尺寸图标卡」「大数字 + 小标签 + 一墙指标」当页面骨架；看板是一个主数字、一张图、一张表（IMP craft-floor、HM data-viz）。
- 字号只用 DESIGN「字号」表里已有的：正文 13、次要 12.5 / 12、强调 14 / 15、标题 16 / 18 / 22（skill 主张正文不小于 16px，不采纳：收银台是密集操作界面，IMP 也给密集角色留了例外；我们的下限是 12px，关键金额 `<Money size="key">` 不小于 16px）。
- 不用随视口缩放的 `clamp()` 字号；`clamp()` 只用在栏宽上（IMP operate；一致 DESIGN）。
- 同一角色全站同字号同字重，层级靠字号、字重、间距一起拉开（IMP typeset、TASTE）。
- 金额、数量、时间、单号用等宽数字（`.num`、`<Money>`），表格里右对齐（UUPM number-tabular、HM craft；一致 DESIGN、`DataTable`）。
- 关键信息不靠截断藏：先换行再收起；单号、手机号这类长串用 `[overflow-wrap:anywhere]`，父级加 `min-w-0`；金额不截断不缩略（UUPM、IMP harden；一致 DESIGN）。
- 放进表单格子、表头的小标签与徽标：整块 `max-w-full min-w-0`，单号 `shrink-0 whitespace-nowrap`，可长可短的摘要 `min-w-0 truncate` 并给 `title`；实例标识、状态章、图标按钮 `shrink-0`，不被挤窄、不折行（2026-12-14：收货页的采购单小标签单号折成两行压到「入库仓库」；ERP 顶栏的实例标识在手机上被挤成一列压在标题上）。
- 用最长的真实内容压一遍：长会员名、长菜名、百万级金额、空值（IMP harden）。
- 间距用 Tailwind 的 4 的倍数（`gap-2`、`p-4`），组内紧、组间松；新代码不写 `px-[13px]` 这类零碎值（IMP layout、TASTE）。
- 一个盒子里最多再套一层盒子：分组先用留白、细线、浅底，最后才用卡片，卡片里不套卡片（IMP craft-floor、HM gates 4、TASTE）。

## 3. 颜色与对比

- 颜色只用令牌，不写十六进制、`bg-white`、`text-white`、Tailwind 默认色板（`bg-blue-500`）（UUPM、HM gates 7a / 74；一致 DESIGN，`check:gov` 记数）。
- 四种钱固定四种颜色：本金松林绿、赠金柚黄、实收湖水青、撤销陶土红（TASTE 主张界面九成以上中性、只用一种强调色，不采纳：钱的颜色是语义，DESIGN「金额语义固定」）。
- 柚黄只给主操作入口、当前选中和状态，不做装饰；没激活的东西不用饱和色（IMP operate、TASTE）。
- 正文对比不低于 4.5 : 1，图标、控件边框、焦点环不低于 3 : 1；悬停、停用、出错、选中各状态都核（UUPM color-contrast、IMP colorize；文字部分一致 DESIGN 与 `tests/theme-contrast.test.ts`）。
- 占位字与停用控件用 `ink-4`，不低于 3 : 1（IMP 主张占位字也要 4.5 : 1，不采纳：DESIGN 已定 `ink-4` 只给占位与停用；要人读的提示写在 `Field` 的说明里，不写成占位字）。
- 意义不只靠颜色，每种状态同时有字或图形（UUPM、IMP；一致 DESIGN、CONVENTIONS）。
- 彩色浅底上的次要字从该色系取深一档，不用灰字，不用半透明叠色决定对比（IMP quieter、colorize）。
- 深色主题只换变量，两套主题分别核对比（UUPM、IMP；一致 DESIGN 8.1.15）。
- 阴影要有偏移和柔和的模糊；零偏移的彩色光晕是装饰，不用（IMP craft-floor；一致 DESIGN「阴影克制」）。
- 新图表不只靠红绿区分，直接标值或配图例，柱子从 0 起，只一条序列用强调色；占比用横向堆叠条，不用饼图、环图、仪表盘（UUPM、HM data-viz）。
- 文字选中色、输入光标跟令牌走（`::selection` 已在 `styles.css`）；滚动条保持原生（IMP craft-floor、operate）。

## 4. 表单、焦点与输入法回车

- 每个输入框有看得见的标签（`Field`），占位字只是示例（UUPM input-labels、TASTE；一致 DESIGN）。
- 出错写在对应字段下面并用 `aria-describedby` 关联；提交失败后焦点移到第一个出错的字段（UUPM error-placement、TASTE）。
- 不提前报错：空着的必填项在提交时才报；已报错的字段一改对就撤掉错误（UUPM、TASTE）。
- 校验失败或服务端拒绝都不清空已填的内容（UUPM keep-input-on-error、IMP harden、TASTE；与「结果待确认」本机保存原请求同向）。
- 新表单的提交按钮平时不预先置灰，点了再说哪里要改；请求进行中才置灰，防连点（UUPM submit-not-pre-disabled）。
  - 例外（店主 2026-12-21，`docs/CRM_ROOM_FLOW.md` 第 76 节 RF149）：棋牌房、轰趴房右栏「开房登记」没填齐时开房按钮灰着，按钮旁边一直写「还差：…」，填齐才变绿。别的表单照上一条。
- 停用三件一起做：变淡、真的 `disabled`、`cursor-not-allowed`（全局已有），视线附近写一句为什么停用（HM gates 39a）。
- 输入框各状态的边框粗细不变，状态挪到颜色、`ring`、`outline` 上（HM gates 39a）。
- **输入法回车**：自己处理 `Enter` 的地方（搜索框、扫码框、列表回车打开）先用 `lib/keymap` 的 `composing(e)` 排除输入法选字的回车，再提交（UUPM ime-composition-enter；全局快捷键已这么做）。
- 拿不准会不会开中文输入法的框（手牌号、单号、首字母检索）一样加 `composing(e)`；React 事件里写 `composing(e)`，不手写 `keyCode === 229`。
- 手机号、卡号、单号去掉首尾空格、中间的空格与横线再校验；不禁止粘贴（UUPM forgiving-formats、TASTE）。
- 配对的键盘：金额用 `MoneyInput`、数量用 `QtyInput`、手牌号与验证码 `inputMode="numeric"`、电话 `type="tel"`，回车键用 `enterKeyHint`（UUPM、EMIL mobile-native；金额、数量一致 DESIGN）。
- `Sheet` 里有没保存的修改时，关掉或离开先问；没改过不问（UUPM unsaved-changes-guard）。
- 焦点环用全局的 `:focus-visible`（松林绿 2px），立即出现、不做渐显、不被吸顶条挡住（HM gates 15 / 26a、UUPM、TASTE）。
- 去掉焦点环（`outline-none`）要在同一串里给 `focus-visible:` 替代，或在外层用 `focus-within:` 画框：Tailwind 4 的 `outline-none` 会盖掉全局焦点环（HM、UUPM focus-states；检查见第 11 节）。
- 不写大于 0 的 `tabIndex`，Tab 顺序等于阅读顺序（UUPM keyboard-nav、TASTE）。
- 弹窗、抽屉用 `Dialog` / `Sheet`：焦点进去、Tab 关在里面、`Esc` 只关最上面一层、关掉后焦点回到打开它的按钮（UUPM dialog-focus；一致 DESIGN，`check:gov` 的 `raw-dialog`）。
- 能点的是 `<button>`，不是带 `onClick` 的 `div`；图标按钮给 `label`（`IconButton`），装饰图标加 `aria-hidden`（UUPM、TASTE、HM gates 33；一致 DESIGN）。
- 边输边搜防抖约 250ms，等结果时输入框给一个安静的提示，结果数等防抖结束再念（HM microinteractions）。

## 5. 反馈与状态

- 每个能操作的部件都有八种样子：默认、悬停、键盘焦点、按下、停用、加载、出错、成功，少一种不算做完（HM interaction-and-states、IMP polish、UUPM）。
- 取数的区块有四种样子：加载（骨架）、空（一句话 + 能填满它的操作）、没取回来（`LoadFailed`）、有数据；没取回来不显示成「还没有」（HM flow；一致 CONVENTIONS 第 4 节）。
- 空态分清三种：第一次用、筛选没结果（给「清除筛选」）、没权限（说为什么、找谁开）（IMP onboard、UUPM empty-states）。
- 功能关着时说明去哪开，不悄悄藏掉入口（UUPM；一致 CONVENTIONS `AdminModuleGate`）。
- 出错文案写哪里失败、知道的话为什么、接下来怎么办；不怪人，不写「哎呀」和感叹号，错误码不当主信息（IMP clarify、HM craft、UUPM error-clarity）。
- 按钮写动作本身（「确认收款」「作废这张单」），不写「确定」「是」（IMP clarify、HM craft；一致 CONVENTIONS「危险操作写上字」）。
- 看得见结果的就不再弹「成功」提示条；提示条留给看不见的结果和失败（HM microinteractions「Silent success」）。
- 收款、保存失败这类要人处理的错误，放进页面上的 `Notice` 或「结果待确认」黄条，不只靠一闪而过的 `useToast`（UUPM persistent-errors；一致 DESIGN「流程与状态」）。
- 提示条停留按字数算（`dwellMs`：至少 3.6 秒，每多 10 个字加 0.6 秒，出错至少 6 秒，最长 10 秒）（skill 主张 3–5 秒，或出错的不自动消失，不采纳：UI_V8016 规矩 7 已定；要人处理的错误照上一条放进页面）。
- **超时、断网、5xx 一律进「结果待确认」**：只能原样重提同一个操作编号，或经服务端确认作废后重填（skill 主张超时给一个「重试」，不采纳：`AGENTS.md` 开发约定；换编号重试可能重复扣款）。
- **写操作不做乐观更新**：资金、单据、库存的结果等服务端确认了才显示，「结果待确认」不能被乐观更新取代（skill 主张先改界面、失败再回滚，不采纳：`AGENTS.md` 开发约定）；乐观更新只用于展开、排序、切换显示方式这类纯界面状态。
- **会自己变的清单，选中的记「是哪一条」，不记第几行**（2027-01-01 内测复盘）：清单每隔几秒重取，记第几行时接着按的键会做到另一条上。用 `src/client/features/frontline/deskRowPick.ts` 的 `useRowPick`；回车直接就做的清单写 `gone: 'none'`（选中的那条走了就谁也不选，说一句请重选），回车只是打开、还会再问一句的写 `'stay'`。
- **服务端确认了的结果，当场放进看板再重取**（2027-01-01 内测复盘）：看板重取回来以前，接着按的键认的还是旧看板，会落到上一位客人身上。发卡台、桌台、房态照 `src/client/features/frontline/deskFresh.ts`，休闲娱乐照 `LeisureDeskPage.tsx` 的 `refresh`；选中的那一位不在清单里时谁也不选，不退回第一行（同上「不做乐观更新」不冲突：这是确认以后的）。
  - 放进去以后不接着重取的，用 `src/client/lib/putFresh.ts`：先取消在路上的旧刷新再放，不然动作之前发出的那次后到，会把屏上盖回旧的。
  - 工位页里直接 `setQueryData` 又不重取的、选中的没了就退回第一条的，`npm run check:code` 第 16、17 条会拦。确实没问题的在上一行写「// 直接放：原因」「// 退回第一条：原因」。
- **动作回来时员工可能已经走开**（2027-01-01 内测复盘）：改选中、切页签、清输入框以前，先核对人还在发起动作的那一条上；走开了只提示结果。先后查了几次的只认最后一次，用 `deskLatest.ts` 的 `useLatestOnly`。
- **按住不放、手快连按**（2027-01-01 内测复盘）：用了 `deskKit.tsx` 的 `useAsk` 就有按住只算一下（`deskHeldKeys.ts`）。空着回车会做掉收不回来的事的问句写 `settle: true`，刚弹出 0.3 秒内的回车不算答。
- 已生效的单据不做「先执行、再给撤销」：纠错走撤销 / 作废 / 冲销，用 `ReasonDialog` 留原因与经办人（skill 主张 Undo over confirm，不采纳：`AGENTS.md` 已生效的单据只追加）。
- 转圈等 150–300ms 才出现，出现了至少停 300ms；超过 2 秒加一句在做什么；没有真实进度就不画进度条（HM craft、IMP clarify）。
- 会变的角标（待办数字）读屏念完整短语（「待审批 3 条」），不把每个角标都设成 live region（UUPM contextual-live-badge-updates）。

## 6. 动效

### 6.1 该不该动

- 先按使用频率定：一天上百次的（快捷键、扫码加菜、列表上下选、前台换台）不动；几十次的（悬停、页签）几乎看不出；偶尔的（弹窗、抽屉、提示条）用标准动效；很少的（完成页）才可以多一点（EMIL emil-design-eng、animate、review-animations）。
- 每个动效说得出用途：反馈、空间连续、状态变化；只为好看的删掉（EMIL、HM microinteractions；一致 DESIGN「动效只用于帮助理解结果」）。
- 改动效的先后：先删，再减（更短、更少属性），再换曲线，再改成可打断（EMIL review-animations）。
- 收银、前台、点单这类高频页不新加 `Stagger` 和 `mo-lift`（EMIL choreograph、HM flow「Motion is state」）。
- 快捷键打开的面板照旧播进场（skill 主张键盘触发的动作一律不播，暂不采纳：DESIGN 的 `R` / `X` / `N` 与 UI_V8016 的 `Sheet` 进场没分键盘和点击，要改先记进 `PENDING_DECISIONS.md` 等店主定）。

### 6.2 时长与曲线

- 时长只用 `--dur-*` 四档：按下与悬停 120、退场与菜单与滑块 180、弹窗与提示条与页面 260、抽屉与折叠块 380（一致 UI_V8016 第 2 节；EMIL 也是「界面 300ms 内，弹窗、抽屉例外」）。
- 不写 `duration-500` 这类超过 300ms 的死值；要长的用 `var(--dur-slow)` 并写一句为什么（EMIL review-animations；检查见第 11 节）。
- 曲线只用 `--ease-*` 变量，不自己编；要新的先在 `styles.css` 加一个变量（EMIL animate）。
- 进场缓出；退场用 `--ease-in-quick`，时长约进场的六成（HM craft；一致 UI_V8016 规矩 2；Emil 主张退场也用缓出，不采纳：退场本来就短，现有做法已全站统一）。
- 不用匀速，转圈、进度条这类连续的除外（一致 UI_V8016 规矩 2）。
- `--ease-spring` 的回弹只留给勾选和数字角标（skill 主张界面状态一律不回弹，不采纳：UI_V8016 已定，范围不再扩大）。
- 只动透明度、位移、缩放、颜色，高度只在折叠块上动（一致 UI_V8016 规矩 1；IMP 主张 blur、clip-path、阴影也能动，不采纳：规矩 1 已定四样）。
- 不写 `transition-all`，列出要过渡的属性：`transition-colors`、`transition-[transform,opacity]`（EMIL、HM gates 10a；检查见第 11 节）。
- 不从 `scale-0` 出现，从 0.96–0.98 加透明度起（EMIL；一致：弹窗 0.98、菜单 0.96）。
- 弹出层从触发它的按钮那一侧长出来（`transform-origin`），弹窗居中（EMIL；一致 UI_V8016 第 4 节）。

### 6.3 进出与打断

- 进出成对、怎么进怎么出：抽屉右进右出，提示条右进右出，关掉的用 `useExitGhost` 影子播退场（一致 UI_V8016 规矩 3、4）。
- 关闭时一起退场，不倒序一个个走（EMIL choreograph）。
- 三步流程「填写 → 核对 → 完成」：下一步从右边进、上一步从左边进（EMIL choreograph）。
- 会被连着触发的（开关、选中态、连来的提示条）用 `transition`，不用 `@keyframes`：过渡从当前值接着走，关键帧会从头重播（EMIL emil-design-eng）。
- 动画随时能被打断，不挡操作；状态对不对不靠 `animationend`（UUPM interruptible、EMIL；一致 UI_V8016 规矩 6）。
- 按下的反馈用 `:active`（缩到 0.97 左右），手指按下就出，不等松手（EMIL mobile-native；一致 UI_V8016「按下略缩」）。
- 余额变化用 `AnimatedMoney` 从上一次的值过渡到新值，不从 0 滚；读屏只念最终值（HM microinteractions「Number tick」；一致 DESIGN 与 UI_V8016 第 5 节）。

### 6.4 依次出现

- 一个容器只进场一次：面板滑进来了，里面的子项不再一个个出（EMIL choreograph）。
- `Stagger` 只用在一天打开不多的页（后台首页、ERP 首页、数据看板），筛选、刷新、翻页不重播（一致 UI_V8016 规矩 5；skill 主张整组 300ms 内起步完、间隔递减，不采纳：现有最多 12 项、每项 28ms 已定，改要店主定）。

### 6.5 减少动态效果

- 系统开了「减少动态效果」时全部关掉，功能照常；确认类反馈靠图文（描线勾 + 字），不只靠动画（skill 主张保留约 150ms 的淡入淡出，不采纳：UI_V8016 规矩 8 更保守、不会出错）。
- 自己写的 JS 动画（`element.animate`、`requestAnimationFrame`）不吃样式表的兜底，开播前读 `lib/motion` 的 `prefersReducedMotion()`（EMIL animate）。
- 无限循环（转圈、骨架微光）在减少动态时停；超过 5 秒的轮播在悬停、聚焦时暂停（HM craft、gates 18）。
- 不引入动画库，用 CSS 与浏览器自带的 `element.animate()`；skill 检索结果里的 GSAP 片段不用（一致 UI_V8016 规矩 9）。

## 7. 触控与手势

- 点按热区不小于 44 × 44：公共按钮自带 `.tap`，自己写的小按钮加 `tap relative`；主要操作 48–56，列表行不小于 56（UUPM touch-target-size、HM；一致 CONVENTIONS 第 4 节、DESIGN）。
- 相邻两个点按目标之间留 8px 以上，或外扩的热区不重叠（UUPM touch-spacing、IMP audit；`.tap + .tap` 已处理相邻的一边）。
- 悬停只是加分，不能是唯一的入口（UUPM hover-vs-tap、TASTE）。
- 悬停浮起、放大只给精细指针：`mo-lift` 已包 `(hover: hover) and (pointer: fine)`，Tailwind 4 的 `hover:` 只包了 `(hover: hover)`（EMIL mobile-native）。
- 悬停时让里面的东西动、命中区不动，避免边缘抖；图片本身不在悬停时放大（TASTE、HM gates 11）。
- 每个能点的都有自己的 `:active` 样子（全局已去掉点按闪光）（EMIL mobile-native）。
- 能点的元素加 `touch-manipulation`，去掉双击缩放带来的点按延迟（EMIL mobile-native）。
- 横滑区能用原生滚动就用 `overflow-x-auto snap-x`，不手写手势；手写横滑手势的元素加 `touch-pan-y`（竖向仍交给页面），`touch-none` 只给真的接管所有方向的元素（EMIL mobile-native；如商米 V3 的桌台分区卡片）。
- `select-none` 只给控件（按钮、页签、拖拽手柄），不给整页：收银员要复制单号和错误信息（EMIL mobile-native）。
- 不禁止缩放（不写 `user-scalable=no`、`maximum-scale=1`）；扫码在客人手机上打开的页面输入框不小于 16px，免得聚焦时页面放大（EMIL mobile-native、HM craft）。
  - 例外（店主 2027-01-02）：对客按摩双 APK（`/guest-massage/*`）为固定壁挂/床头触摸终端，通过 `src/client/features/guest-massage/useDisablePinchZoom.ts` 仅在挂载期间锁定缩放，离开路由自动还原，不影响员工端与手机端页面。
- 贴底的按钮、抽屉用 `env(safe-area-inset-bottom, 0px)` 让开手机底部的横条（EMIL mobile-native、HM responsive）。
- 拖拽排序另给按钮或键盘的办法；拖拽时抓住指针（pointer capture）、越界越拖越沉、快甩算数（UUPM dragging-alternative、EMIL emil-design-eng）。
- 以真机为准：悬停粘住、点按延迟、软键盘、安全区，浏览器模拟看不出（EMIL；一致 DEVICES）。

## 8. 布局抖动

- 动效不过渡宽、高、位置；进度条、滑块用固定宽加 `scaleX`、`origin-left`（EMIL、HM gates 10a；`styles.css` 的 `.mo-indicator` 现在过渡宽高，记在基线里，检查见第 11 节）。
- 按钮加载时宽度不变，转圈和图标在原位交替（一致 UI_V8016 第 4 节）。
- 字段下面的说明或报错那一行预留 `min-h-[1lh]`，报错替换说明，不新加一行把下面顶下去（HM interaction-and-states）。
- 输入框右侧预留约 24px 放清除钮、转圈、错误图标（HM interaction-and-states）。
- 会变的数字用等宽数字，变了不左右跳（HM craft、UUPM；一致 DESIGN）。
- 加载用和内容同尺寸的骨架，数据回来不跳（UUPM progressive-loading、IMP；一致 `Skeleton`）。
- 图片、视频写明宽高或 `aspect-*`，视频给封面（HM gates 28b）。
- 不用父元素上的 CSS 变量逐帧驱动子元素（整棵子树重算样式），直接改元素自己的 `transform`（EMIL emil-design-eng）。
- 换页面时内容区只淡入、不带位移（一致 UI_V8016 规矩 4）。

## 9. 反「AI 味」

- 一套系统：一种主按钮、一套圆角（8 / 12 / 16 / 22）、一种卡片做法，同一动作全站一个样；公共部件有的不另写（TASTE、IMP operate；一致 DESIGN）。
- 不拿 emoji 和 ✔ ✘ ❤ 这类符号当图标：图标用 `lucide-react`，线宽、尺寸一致；没有合适的就只写字（UUPM no-emoji-icons、IMP craft-floor、HM gates 30a；检查见第 11 节）。
- 不要标题上方的小眉题、给并列项编 01 / 02 / 03、渐变字、装饰性毛玻璃、拿等宽字体装「技术感」（IMP craft-floor、TASTE）。
- 新部件不用圆角盒子一侧的彩色竖条做装饰；状态用整圈边框、浅底或前置图标（IMP craft-floor）。
- 不做「图标装在彩色圆里」的指标卡，也不做一排三栏一样的图标卡（HM gates 3、F5）。
- 文案不用空泛词（赋能、无缝、一站式、极致、全方位、打造、助力、轻松搞定），不写感叹号，不写「以下是」「本页为你」这类自我介绍（TASTE copy-tells）。
- 同一个概念全站一个词（IMP clarify；一致 CONVENTIONS 第 6 节「名词」）。
- 不编数字：界面示例、空态说明、说明文字里的数只用真实或演示数据里有的（TASTE copy-tells、HM gates 46a；一致 `src/server/demo/*-expected.json`）。
- 中文排版照常用「·」「——」「–」（hallmark 主张禁用中间点、破折号与大写加字距的标签，不采纳：那是英文营销排版的规矩）。
- 改版前自问：遮住名字，像不像这个行当里可信的工具；熟手能不能马上找到东西；「怪而无用」比「平」更糟（IMP operate「product slop test」）。

## 10. 屏幕适配（2026-12-04 收银需求）

前台各台（`src/client/features/frontline/`）是左中右三栏：两侧是固定宽的栏，中间是主操作区。屏幕变窄（D3 Pro 系统缩放成 1280 × 720、导航展开、小米平板）时，两侧固定宽不让，被挤的是中间栏。做法：

- 每个台的主区 `<main>` 加 `@container`，成为尺寸容器。
- 两侧的栏宽写成 `lg:w-[clamp(最小,Ncqw,原宽)]`：主区够宽时还是原宽；变窄时按主区宽度的 N% 缩，缩到「最小」为止。中间栏照旧 `min-w-0 flex-1`，拿剩下的。
- 怎么取数：N ≈ 原宽 ÷ 12.5 取整（主区约 1250 宽时正好是原宽）；最小 ≈ 原宽 × 0.68，取整到 10。

  | 原宽 | 改成                       |
  | ---- | -------------------------- |
  | 280  | `clamp(190px,22cqw,280px)` |
  | 340  | `clamp(230px,27cqw,340px)` |
  | 360  | `clamp(240px,29cqw,360px)` |
  | 380  | `clamp(260px,30cqw,380px)` |
  | 400  | `clamp(270px,32cqw,400px)` |
  | 420  | `clamp(290px,34cqw,420px)` |
  | 440  | `clamp(300px,35cqw,440px)` |

- 两侧栏的 cqw 加起来不超过 60，中间栏至少留主区的四成。
- 窄于这个范围（视口 < 1024，Tailwind 的 `lg` 以下）照旧上下排：栏 `w-full`，主区 `flex-wrap`；`lg:` 起才并排、才用 `clamp`。
- `cqw` 按最近的一个尺寸容器算，没有就按视口算：栏和 `<main>` 之间不再插别的 `@container`；`@container` 不加在靠内容撑宽的元素上（尺寸容器的宽不随内容变）。
- 宽屏要更宽就把 `clamp` 的上限调大，不再加 `xl:w-[Npx]` 把它盖回固定宽（那样 ≥ 1280 时中间栏又会被挤）。
- 栏变窄以后里面的内容要能换行：金额、标记放进一组 `ml-auto shrink-0`，行放不下时整组换到第二行靠右；金额不截断（例：`CashierDeskSide.tsx` 的团队手牌行）。
- 新做的三栏工作台照这个写。交之前在 1280 × 720 与 1024 宽两个窗口看中间栏的主要按钮都在屏幕里（`DEVICES.md`、`e2e/target-devices.spec.ts`）。
- 会员工作台照旧按视口断点（DESIGN「布局」：288 / 380、320 / 400），这一条不改它。

## 11. 哪些可以写成检查

同一类问题第二次出现就写成检查（`AGENTS.md`）。下面几条误报少、和业务界面相关，8.3.57 起已并进 `scripts/check-governance.mjs` 的约定检查（`CONVENTION_RULES`，`npm run check:gov`），存量记基线、只降不升。数字是 2026-12-04 在 `src/client` 上只读数的（`main` a7040d2；注释不算，小程序线的目录不查）。

| 检查                    | 判定                                                                                                                                                              | 现在 | 在哪                                                                |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ------------------------------------------------------------------- |
| `transition-all`        | `transition-all` 类，或 CSS 的 `transition: all`                                                                                                                  | 5    | 充值流程 3、规则页、商城购物车                                      |
| `transition-layout`     | `transition-[…]` 里有 width / height / top / left / margin / padding，或 CSS 的 `transition` 列了这些属性                                                         | 5    | `styles.css` 的 `.mo-indicator`、学院进度条、点菜单小票、电子菜单 2 |
| `slow-motion`           | 写死的超过 300ms 的时长：`duration-500`、`duration-[Nms]`、CSS 的 `transition` / `animation` 声明；`infinite` 的循环与平板电子菜单（版面另有规格）不算            | 5    | 学院、设备页、点菜单小票、商城、`styles.css` 勾选描线 0.5s          |
| `emoji-icon`            | 字符串、模板、JSX 文字里的 emoji 与图形符号（`\p{Extended_Pictographic}`；©®™ 与箭头不算）；员工通讯的表情面板除外                                                | 6    | 员工权限表 ✔✘、标签页 ❓、员工食堂 ❤️📝                             |
| `outline-none`          | 含 `outline-none` / `outline-0` 的字符串里没有 `focus-visible:`、`focus:ring/outline/border/shadow/bg`；整份用了 `focus-within:` 的文件、`Overlay` 自己的面板不算 | 3    | `TagExceptionsDialog.tsx`、`IssueDeskOrder.tsx`、商城下拉           |
| `screen-vh`             | `h-screen`、`min-h-screen`、`max-h-screen`、`100vh`                                                                                                               | 5    | 管家部工作台 CSS、对账 / 供应商 / 发票三个公开页、合同打印页        |
| `motion-hard`（硬规则） | `animate-bounce`、`scale-0`、`scale(0)`、`user-scalable=no`、`maximum-scale=1`                                                                                    | 0    | 一处都不许                                                          |

考虑过、暂不写成检查的：

- **输入法回车**：处理 `Enter` 却整份没有 `composing` / `isComposing` 的文件 47 个，多数是前台各台的扫码框与数字框、公共部件里按钮的回车，静态分不清会不会开输入法。先按第 4 节在审查里看；哪天抽出一个「回车提交」的公共写法，再查「没用它的」。
- **悬停位移**（`hover:-translate-*`、`hover:scale-*`，5 处）：Tailwind 4 的 `hover:` 已只在能悬停的设备上生效，多数无害。
- **前台栏宽**：固定宽的写法和输入条、底部框混在一起，按类名分不清哪个是侧栏，靠第 10 节与 `e2e/target-devices.spec.ts`。
- **4px 间距刻度、卡套卡**（hallmark sloplint 的 24b 746 处、4 号 22 处）：前者几乎都在管家部工作台的手写 CSS，后者按类名猜，误报多。

`GOVERNANCE.md` 第 8 节的表与 `DESIGN.md`「写成检查的约定」各有一行。存量以后顺手清：`transition-all` 换成具体属性、进度条与 `.mo-indicator` 改 `scaleX`、`duration-500` 换 `--dur-*`、✔✘❤📝 换 lucide 图标、公开页换 `min-h-dvh`。
