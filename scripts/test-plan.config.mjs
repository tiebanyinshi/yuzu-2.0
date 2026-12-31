// 测试计划的配置（docs/TESTING.md 第 6 节）：哪些文件改了要全量、哪些只跑沾边的、哪些用例每次都跑。
// 只写规则，不写逻辑；逻辑在 scripts/test-plan.mjs。路径写法：** 跨目录，* 不跨目录。
// 拿不准的一律按高风险（全量）处理：这里漏写一条，最多是多跑，不会少跑。

/**
 * 高风险：改到就全量（集成测试、浏览器验收、演示数据、升级四样都跑）。
 * 资金与账本、加锁与幂等、权限与登录、数据结构与迁移、演示数据，以及测试与 CI 本身（改了它们，「挑哪些」的依据就变了）。
 */
export const HIGH_RISK = [
  { glob: 'src/server/migrations/**', why: '数据结构（迁移）' },
  { glob: 'src/server/migrate.ts', why: '数据结构（迁移）' },
  { glob: 'src/server/db.ts', why: '数据库连接与事务' },
  { glob: 'src/server/modules/wallet*', why: '会员钱包（唯一的储值账本）' },
  { glob: 'src/server/modules/ledger.ts', why: '账本流水' },
  { glob: 'src/server/modules/frontdesk/**', why: '前台收银核心' },
  { glob: 'src/server/modules/shifts.ts', why: '交班' },
  { glob: 'src/server/modules/settlement.ts', why: '日结' },
  { glob: 'src/server/auth/**', why: '登录与会话' },
  { glob: 'src/server/lib/idempotency.ts', why: '操作编号（幂等）' },
  { glob: 'src/server/lib/fences.ts', why: '确认作废' },
  { glob: 'src/shared/permissions.ts', why: '权限表' },
  { glob: 'src/shared/money.ts', why: '金额计算' },
  { glob: 'src/shared/deduction.ts', why: '扣款规则' },
  { glob: 'src/shared/types.ts', why: '前后端共用的类型（几乎处处在用）' },
  { glob: 'src/server/app.ts', why: '登记处：所有路由' },
  { glob: 'src/server/index.ts', why: '应用启动' },
  { glob: 'src/server/config.ts', why: '应用配置' },
  { glob: 'src/server/jobs.ts', why: '每分钟任务' },
  { glob: 'src/server/bootstrap.ts', why: '应用启动' },
  { glob: 'src/server/cli.ts', why: '运维入口、设备和离线命令' },
  { glob: 'src/server/cli/**', why: '运维命令（自检、演示数据、备份）' },
  { glob: 'src/server/ops/**', why: '运维（备份、对账包、自检）' },
  { glob: 'src/server/seed*.ts', why: '演示数据' },
  { glob: 'src/server/demo/**', why: '演示数据与固定预期' },
  { glob: 'src/client/App.tsx', why: '前端路由登记处' },
  { glob: 'src/client/main.tsx', why: '前端入口' },
  { glob: 'src/server/lib/http-kit.ts', why: '三个端口共享的请求与错误处理' },
  { glob: 'scripts/compress-assets.mjs', why: '所有前端入口和静态资源的预压缩' },
  { glob: '.dockerignore', why: '部署镜像的构建范围' },
  { glob: 'scripts/*.sh', why: '运维脚本' },
  { glob: 'scripts/lib/**', why: '运维脚本' },
  { glob: '.github/**', why: 'CI 本身', unless: /^\.github\/pull_request_template\.md$/ },
  { glob: 'scripts/ci/**', why: 'CI 本身' },
  { glob: 'scripts/test-plan*.mjs', why: '测试计划本身' },
  { glob: 'scripts/plan-rules.mjs', why: '测试计划本身' },
  { glob: 'scripts/test-tiers.mjs', why: '测试分档本身' },
  { glob: 'tests/helpers.ts', why: '集成测试的公共准备' },
  { glob: 'tests/test-db-mode.ts', why: '串行和并行测试的数据库边界' },
  { glob: 'scripts/workspace/pg-client.mjs', why: '备份与恢复用例调用的同版本客户端' },
  { glob: 'scripts/workspace/lab.mjs', why: '一次性集成测试库的创建与清理' },
  { glob: 'tests/test-db.ts', why: '集成测试的公共准备' },
  { glob: 'tests/global-setup.ts', why: '集成测试的公共准备' },
  { glob: 'scripts/workspace/run-lab.mjs', why: '本机集成测试的执行与结果核对' },
  { glob: 'tests/setup-*.ts', why: '每个测试文件的公共准备' },
  { glob: 'tests/steps.ts', why: '分步用例的执行和错误报告' },
  { glob: 'tests/store-fixture.ts', why: '集成测试的开店数据' },
  { glob: 'tests/upgrade-timeout.ts', why: '迁移用例的时限' },
  { glob: 'tests/app-only-env.ts', why: '集成测试的公共准备' },
  { glob: 'tests/fixtures/**', why: '集成测试的公共数据' },
  { glob: 'e2e/*.ts', why: '浏览器验收的公共部件', unless: /\.spec\.ts$/ },
  { glob: '*.config.ts', why: '构建或测试配置' },
  { glob: 'package.json', why: '依赖' },
  { glob: 'package-lock.json', why: '依赖' },
  { glob: 'tsconfig*.json', why: '编译配置' },
  { glob: 'Dockerfile', why: '镜像' },
  { glob: 'compose*.yaml', why: '部署编排' },
];

/** 只改这些不跑集成测试与浏览器验收（静态检查照跑：文档检查、排版、治理基线都在里面） */
export const DOCS_ONLY = ['docs/**', 'brand/**', '*.md', 'CHANGELOG*', 'changelog.d/**', '.env.example', 'LICENSE', '.claude/**', '.gemini/**', '.github/pull_request_template.md'];

/** 小程序线自己的包：只跑「小程序」那个 job（它每次都跑），主线的用例不受影响 */
export const MP_PACKAGE = ['miniprogram/**'];

/**
 * 员工小程序线自己的包（店主 2026-12-02，docs/REVIEW.md 第 6 节）：只跑「员工小程序」那个 job。
 * 原来认不出归属、每次都按全量跑（一个员工小程序 PR 跑满 9 台浏览器验收机器），改成与小程序包一样。
 */
export const STAFFMP_PACKAGE = ['staff-miniprogram/**'];

/** 两个小程序 job 什么时候跑：改到自己的包或它们引用的共用类型（src/shared/）时；全量时照跑 */
export const PACKAGE_JOBS = {
  miniprogram: ['miniprogram/**', 'src/shared/**'],
  staffmp: ['staff-miniprogram/**', 'src/shared/**'],
};

/** 员工食堂另有一套浏览器验收（e2e-canteen/ 的门口终端、staff 域名提示页）：改到这些才跑那个 job（全量时照跑） */
export const CANTEEN = [
  'src/server/modules/canteen/**',
  'src/client/features/canteen/**',
  'src/client/canteen-kit/**',
  'src/client/features/canteen-terminal/**',
  'src/shared/qr-svg.ts',
  'src/shared/canteen*.ts',
  'e2e-canteen/**',
  'playwright.canteen.config.ts',
];

/**
 * 顺着导入关系找「谁受影响」时不往上走的文件：它们引了几乎所有模块（登记处、入口、用例的公共准备），
 * 经过它们就等于全量；改到它们本身在 HIGH_RISK 里，直接全量。
 */
export const HUBS = [
  'src/server/app.ts',
  'src/server/index.ts',
  'src/server/cli.ts',
  'src/server/cli/database.ts',
  'src/server/jobs.ts',
  'src/server/seed*.ts',
  'src/server/ops/consistency.ts',
  'src/server/modules/mp/app.ts',
  'src/client/App.tsx',
  'src/client/main.tsx',
  'tests/helpers.ts',
];

/** 顺着「谁引了我」往上找几层（用例 → 模块 → 模块 → 改到的文件） */
export const AFFECT_DEPTH = 3;

/** 改到的文件与直接引它们的文件涉及的模块超过这么多，就当影响面太广，全量 */
export const BROAD_KEYWORDS = 25;
/** 挑出来的用例超过全部的这个比例，直接全量 */
export const BROAD_SHARE = 0.6;

/**
 * 每次都跑的核心回归（按改动挑选时也跑）：资金、并发、幂等与作废、迁移清单。
 * 只在「按改动挑选」时有意义；全量本来就包含。
 */
export const ALWAYS = {
  integration: [
    'tests/acceptance.test.ts',
    'tests/concurrency.test.ts',
    'tests/checkout.test.ts',
    'tests/op-fences-constraint.test.ts',
    'tests/wallet-abandon.test.ts',
    'tests/migrations-list.test.ts',
  ],
  // 完整收银流程（门店电脑）：前台开牌 → 消费 → 结账 → 交班
  e2e: ['e2e/flows.spec.ts'],
  // 改了页面（src/client/）另加：三台目标设备上各页面的布局、五个尺寸的视口冒烟（跨页面的，按文件名对不上）
  e2eClient: ['e2e/target-devices.spec.ts', 'e2e/viewports.spec.ts'],
};

/**
 * 改动的内容里有写数据的语句（下面任一条），就算「数据写入」：
 * 另加 DATA_WRITE_TESTS，计划里单列出来，测试 AI 按 docs/TESTING.md 第 6 节核对数据一致性。
 */
export const DATA_WRITE_PATTERNS = [
  /\bINSERT\s+INTO\b/i,
  /\bUPDATE\s+[a-z_."]+\s+SET\b/i,
  /\bDELETE\s+FROM\b/i,
  /\bON\s+CONFLICT\b/i,
  /\bFOR\s+(?:NO\s+KEY\s+)?UPDATE\b/i,
  /\bFOR\s+(?:KEY\s+)?SHARE\b/i,
  /\.begin\(/,
  /\bTRUNCATE\b/i,
];
export const DATA_WRITE_TESTS = ['tests/concurrency.test.ts', 'tests/acceptance.test.ts', 'tests/op-fences-constraint.test.ts', 'tests/recon.test.ts'];

/**
 * docs/TESTING.md 第 4 节「改了什么先跑哪些」那张对照表的每一行都在这里（Codex 审查 a88acd1：表里的行要一条不落地搬过来）。
 * 模块名对不上用例文件名的，在这里补（按改到的路径 → 额外要跑的集成测试与浏览器用例）。
 * 按文件名能对上的（例如 src/server/modules/dishes.ts → tests/dishes*.test.ts、e2e/dishes*.spec.ts）不用写。
 */
export const AREAS = [
  {
    name: '会员与储值',
    paths: [
      'src/server/modules/member*',
      'src/server/modules/membership*',
      'src/server/modules/bonus.ts',
      'src/server/modules/opening.ts',
      'src/client/features/membership/**',
      'src/client/features/workbench/**',
      'src/shared/member*.ts',
      'src/shared/membership.ts',
    ],
    tests: ['tests/wallet-*.test.ts', 'tests/deduction.test.ts', 'tests/bonus-expiry.test.ts', 'tests/opening-*.test.ts', 'tests/member-*.test.ts', 'tests/membership*.test.ts'],
    e2e: ['e2e/review-fixes.spec.ts', 'e2e/wallet-limits.spec.ts', 'e2e/member-*.spec.ts', 'e2e/membership*.spec.ts', 'e2e/storage-failure.spec.ts'],
  },
  {
    name: '登录与改密码',
    paths: ['src/client/features/auth/**'],
    tests: ['tests/login-throttle.test.ts', 'tests/auth-settlement.test.ts'],
    e2e: ['e2e/flows.spec.ts', 'e2e/resilience.spec.ts', 'e2e/review-v060.spec.ts'],
  },
  {
    name: '会员建档与会员卡押金',
    paths: [
      'src/server/modules/member-card*',
      'src/shared/member-cards.ts',
      'src/shared/member-form.ts',
      // 建档表单、会员卡与卡类型的页面（Codex 审查 a28c2c9）
      'src/client/features/workbench/MemberFormDialog.tsx',
      'src/client/features/workbench/MemberList.tsx',
      'src/client/features/workbench/MemberDetail.tsx',
      'src/client/features/admin/MemberFormCard.tsx',
      'src/client/features/membership/MemberCardsCard.tsx',
      'src/client/features/membership/MemberProfileExtras.tsx',
    ],
    tests: ['tests/member-card*.test.ts', 'tests/recon.test.ts', 'tests/upgrade-shift.test.ts'],
    e2e: ['e2e/member-card*.spec.ts', 'e2e/admin-v060.spec.ts', 'e2e/target-devices.spec.ts'],
  },
  {
    name: '退储值原路退回',
    paths: ['src/server/modules/member-refunds.ts', 'src/shared/member-refunds.ts'],
    tests: ['tests/member-refunds*.test.ts', 'tests/mp-refund.test.ts'],
    e2e: ['e2e/member-*.spec.ts'],
  },
  {
    name: '预约与登记消费',
    paths: ['src/server/modules/booking*', 'src/server/modules/usages*', 'src/client/features/bookings/**', 'src/shared/bookings.ts', 'src/shared/usages.ts'],
    tests: ['tests/bookings.test.ts', 'tests/usages.test.ts', 'tests/usage-charges.test.ts'],
    e2e: ['e2e/requests-1114.spec.ts', 'e2e/bookings.spec.ts', 'e2e/dining.spec.ts', 'e2e/emenu.spec.ts'],
  },
  {
    name: '技师与钟房',
    paths: [
      'src/server/modules/technician*',
      'src/server/modules/clock*',
      'src/server/modules/commission.ts',
      'src/client/features/technicians/**',
      'src/client/features/clockroom/**',
      // 8.3.23 起钟房是新版（旧版删了，QM9、QM10）
      'src/client/features/frontline/ClockDesk*',
      'src/client/features/frontline/clockDesk*',
      // 8.3.55 起上钟播报、上钟轮播是新版大屏的两块屏（旧版删了，QM15）
      'src/client/features/frontline/ScreenDesk*',
      'src/client/features/frontline/screenDesk*',
      'src/shared/technician*.ts',
      'src/shared/clockroom.ts',
      'src/shared/tech-board.ts',
      'src/shared/pinyin-initials.ts',
    ],
    tests: [
      'tests/technician*.test.ts',
      'tests/clockroom*.test.ts',
      'tests/tech-board.test.ts',
      'tests/frontline-screens.test.ts',
      'tests/catalog-tiers.test.ts',
      'tests/review-v071.test.ts',
      'tests/pinyin-initials.test.ts',
    ],
    e2e: ['e2e/technician*.spec.ts', 'e2e/frontline-clockroom.spec.ts', 'e2e/frontline-screens.spec.ts', 'e2e/announcer-820.spec.ts', 'e2e/target-devices.spec.ts'],
  },
  {
    name: '客户部',
    paths: ['src/server/modules/customer/**', 'src/client/features/customer/**', 'src/shared/customer*.ts'],
    tests: ['tests/customer-*.test.ts'],
    e2e: ['e2e/customer.spec.ts'],
  },
  {
    name: '前台与收银',
    paths: [
      'src/client/features/frontdesk/**',
      'src/client/features/settlement/**',
      'src/client/features/shift/**',
      'src/shared/frontdesk*.ts',
      'src/shared/checkout.ts',
      'src/shared/backfill.ts',
      'src/server/modules/refund*',
      'src/server/modules/print.ts',
      'src/server/modules/payments/**',
    ],
    tests: [
      'tests/frontdesk*.test.ts',
      'tests/checkout.test.ts',
      'tests/cashier.test.ts',
      'tests/cashier-characterization.test.ts',
      'tests/r1-funds.test.ts',
      'tests/backfill.test.ts',
      'tests/refund-drawer.test.ts',
      'tests/shift-*.test.ts',
      'tests/settlement-snapshot.test.ts',
      'tests/auth-settlement.test.ts',
      'tests/recon.test.ts',
      'tests/print*.test.ts',
    ],
    e2e: [
      'e2e/frontdesk*.spec.ts',
      // 8.3.23 起旧版发卡台、收银台删了（QM9）：两个台的浏览器用例是新版的
      'e2e/frontline-frontdesk.spec.ts',
      'e2e/frontline-cashier.spec.ts',
      'e2e/backfill.spec.ts',
      'e2e/print.spec.ts',
      'e2e/regression/**',
      'e2e/shift-drawers.spec.ts',
    ],
  },
  {
    name: '发卡台与收银台',
    paths: ['src/client/features/frontdesk/desks*', 'src/shared/frontdesk-risk.ts'],
    tests: ['tests/desks*.test.ts', 'tests/frontdesk-risk.test.ts'],
    e2e: ['e2e/frontline-frontdesk.spec.ts', 'e2e/frontline-cashier.spec.ts', 'e2e/admin-ia.spec.ts'],
  },
  {
    // CRM「客服」板块 · 差评评查（店主 2026-12-09，docs/CS_REVIEWS.md）
    name: '客服 · 差评评查',
    paths: ['src/server/modules/cs-reviews.ts', 'src/shared/cs-reviews.ts', 'src/client/features/cs-reviews/**', 'src/server/seed-cs-reviews.ts', 'src/server/demo/cs-reviews-*.json'],
    tests: ['tests/cs-reviews*.test.ts', 'tests/store-nav.test.ts'],
    e2e: ['e2e/cs-reviews.spec.ts'],
  },
  {
    // 新老页面合并（docs/FRONTLINE_MERGE.md）：页面地址的登记、「原地址-old」跳回原地址（8.3.25 起只剩这一条规则）、侧栏的权限拦截、餐饮页签的登记
    name: '新老页面合并的地址与权限',
    paths: ['src/client/features/frontline/frontlinePaths.ts', 'src/client/features/dining/diningTabs.ts', 'src/client/components/storeNav.ts', 'src/client/components/StoreRail.tsx'],
    tests: ['tests/old-addresses.test.ts', 'tests/store-nav.test.ts'],
    // 8.3.23 起房态、钟房换到原地址；8.3.24 起点单、后厨出品，8.3.25 起桌台换到餐饮页签下的原地址（QM10）：页签的登记也管着这三页；
    // 8.3.55 起大屏换到旧版三页的原地址（QM15），选哪块屏看登记里的 SCREEN_PATHS
    e2e: [
      'e2e/old-addresses.spec.ts',
      'e2e/frontline-screens.spec.ts',
      'e2e/frontline-frontdesk.spec.ts',
      'e2e/frontline-cashier.spec.ts',
      'e2e/frontline-rooms.spec.ts',
      'e2e/frontline-clockroom.spec.ts',
      'e2e/frontline-order.spec.ts',
      'e2e/frontline-kitchen.spec.ts',
      'e2e/frontline-tables.spec.ts',
    ],
  },
  {
    name: '餐饮与桌台',
    paths: [
      'src/server/modules/dining*',
      'src/server/modules/dish*',
      'src/server/modules/emenu/**',
      'src/client/features/dining/**',
      'src/client/features/emenu/**',
      'src/shared/dining*.ts',
      'src/shared/dishes.ts',
      'src/shared/emenu.ts',
      // 后厨总览（店主 2026-12-05，docs/KITCHEN_OVERVIEW.md）
      'src/server/modules/kitchen-overview.ts',
      'src/shared/kitchen-overview.ts',
      // 损耗快记、备菜到期（8.4.5）
      'src/server/modules/kitchen-waste.ts',
      'src/shared/kitchen-waste.ts',
      // 厨房单出纸与防漏单、总档口与传菜单、吧台浏览器 WebUSB 直连出单（餐厅第 1、2 批，docs/DINING_BUFFET_ROOM.md 第 4、5 节）
      'src/server/modules/kitchen-print.ts',
      'src/server/modules/kitchen-webusb.ts',
      'src/server/modules/kitchen-pass.ts',
      'src/server/devices/kitchen-slip.ts',
      'src/shared/kitchen-print.ts',
      'src/shared/kitchen-webusb.ts',
      'src/client/features/admin/KitchenPassCard.tsx',
    ],
    tests: [
      'tests/kitchen-overview*.test.ts',
      'tests/kitchen-print.test.ts',
      'tests/kitchen-webusb*.test.ts',
      'tests/kitchen-pass.test.ts',
      'tests/kitchen-slip.test.ts',
      'tests/kitchen-waste*.test.ts',
      'tests/kitchen-ops-format.test.ts',
      'tests/dining*.test.ts',
      'tests/dish*.test.ts',
      'tests/emenu*.test.ts',
      'tests/tables-*.test.ts',
      'tests/upgrade-dining-*.test.ts',
      'tests/upgrade-dishes.test.ts',
    ],
    // 8.3.24 起旧版点单、厨房出品删了，8.3.25 起旧版桌台删了（QM9、QM10）：餐饮页的点单、后厨出品、桌台是新版的三页
    e2e: [
      'e2e/kitchen-overview.spec.ts',
      'e2e/kitchen-waste.spec.ts',
      'e2e/kitchen-pass.spec.ts',
      'e2e/dining*.spec.ts',
      'e2e/dishes*.spec.ts',
      'e2e/emenu*.spec.ts',
      'e2e/frontline-order.spec.ts',
      'e2e/frontline-kitchen.spec.ts',
      'e2e/frontline-tables.spec.ts',
    ],
  },
  {
    name: '客房与房态中心',
    // 8.3.23 起房态是新版（旧版 rooms/、room-center/ 删了，QM9、QM10）；收银台退房、结束使用的两个框也在这里
    paths: [
      'src/server/modules/room*',
      'src/client/features/frontline/Room*',
      'src/client/features/frontline/room*',
      'src/client/features/frontline/Close*',
      'src/client/lib/rooms.ts',
      'src/shared/room*.ts',
    ],
    tests: [
      'tests/rooms*.test.ts',
      'tests/room-center.test.ts',
      'tests/room-center-v8237.test.ts',
      'tests/room-inspectors.test.ts',
      'tests/futian-1126.test.ts',
      'tests/upgrade-room-center.test.ts',
      'tests/tag-scan.test.ts',
      'tests/store-nav.test.ts',
    ],
    e2e: [
      'e2e/frontline-rooms.spec.ts',
      'e2e/room-records.spec.ts',
      'e2e/room-inspectors.spec.ts',
      'e2e/room-categories.spec.ts',
      'e2e/frontline-cashier.spec.ts',
      'e2e/room-center-v8237.spec.ts',
      'e2e/room-orders-820.spec.ts',
      'e2e/futian-1126.spec.ts',
      'e2e/frontdesk-808.spec.ts',
      'e2e/floormap.spec.ts',
      'e2e/locations.spec.ts',
    ],
  },
  {
    name: '空间、底图、房态图、实时位置',
    paths: [
      'src/server/floorplan/**',
      'src/server/modules/floor*',
      'src/server/modules/locations.ts',
      'src/server/modules/spaces*',
      'src/client/features/spaces/**',
      // 对客导览的导览图（8.3.55 起导览屏是新版大屏的一块屏，导览图、图例留在这里，后台「对客导览」也用）
      'src/client/features/guide/**',
      'src/shared/guide.ts',
      'src/shared/floor*.ts',
      'src/shared/spaces.ts',
      'src/shared/locations.ts',
    ],
    tests: ['tests/spaces.test.ts', 'tests/floorplan*.test.ts', 'tests/floormap.test.ts', 'tests/locations.test.ts', 'tests/upgrade-floor*.test.ts', 'tests/guide.test.ts'],
    e2e: ['e2e/spaces.spec.ts', 'e2e/floorplans.spec.ts', 'e2e/floormap.spec.ts', 'e2e/locations.spec.ts', 'e2e/guide.spec.ts'],
  },
  {
    name: 'ERP（库存、采购、应付、报销）',
    paths: [
      'src/server/modules/inventory/**',
      'src/server/modules/purchas*',
      'src/server/modules/request*',
      'src/server/modules/expenses.ts',
      'src/server/modules/erp*',
      'src/server/modules/petty*',
      'src/server/modules/receivables.ts',
      'src/server/modules/invoices.ts',
      'src/server/modules/budgets.ts',
      'src/server/modules/legacy/**',
      'src/client/features/inventory/**',
      'src/client/features/purchasing/**',
      'src/client/features/erp/**',
      'src/client/features/requests/**',
      'src/client/features/expenses/**',
      'src/client/features/dept-stock/**',
      'src/client/features/payables/**',
      'src/client/features/legacy/**',
      'src/shared/inventory.ts',
      'src/shared/purchasing.ts',
      'src/shared/erp.ts',
      'src/shared/requests.ts',
      'src/shared/supply.ts',
      'src/shared/dispatch.ts',
    ],
    tests: [
      'tests/inventory*.test.ts',
      'tests/purchas*.test.ts',
      'tests/supplier-*.test.ts',
      'tests/stock-*.test.ts',
      'tests/warehouses.test.ts',
      'tests/expenses.test.ts',
      'tests/request*.test.ts',
      'tests/procurement-*.test.ts',
      'tests/erp*.test.ts',
      'tests/replenish-mode.test.ts',
      'tests/auto-replenish.test.ts',
      'tests/legacy.test.ts',
      'tests/petty-uses.test.ts',
      'tests/upgrade-petty-merge.test.ts',
    ],
    e2e: [
      'e2e/inventory.spec.ts',
      'e2e/warehouses.spec.ts',
      'e2e/supplier-*.spec.ts',
      'e2e/stock-cycles.spec.ts',
      'e2e/expenses.spec.ts',
      'e2e/request*.spec.ts',
      'e2e/procurement-*.spec.ts',
      'e2e/purchase-*.spec.ts',
      'e2e/erp*.spec.ts',
      'e2e/legacy.spec.ts',
    ],
  },
  {
    // 硬件连接（v0.7.21）、网口打印机、USB 打印中继与本机打印设置（店主 2026-12-10，docs/HARDWARE.md 第 11 节）
    name: '硬件、打印机与本机打印',
    paths: [
      'src/server/devices/**',
      'src/server/modules/devices.ts',
      // 两种设备表格的导入（#706、#874）：不列的话，改导入窗口选不到服务端用例，改出单机配置表的服务端选不到设备页的浏览器用例
      'src/server/modules/device-sheet-import.ts',
      'src/server/modules/printer-config-import.ts',
      'src/shared/devices.ts',
      'src/shared/device-sheet.ts',
      'src/shared/printer-config.ts',
      'src/shared/label-paper.ts',
      'src/shared/mac-usb-print.ts',
      'src/client/features/devices/**',
      'src/client/features/print/**',
      'src/client/features/admin/DevicesSection.tsx',
      'src/client/features/admin/DeviceSheetImportDialog.tsx',
      'src/client/features/admin/PrinterConfigImportDialog.tsx',
      'src/client/features/assets/AssetLabelsPrintPage.tsx',
      'src/client/public/tools/**',
    ],
    tests: ['tests/devices.test.ts', 'tests/device-sheet*.test.ts', 'tests/usb-relay.test.ts', 'tests/mac-usb-print.test.ts', 'tests/print*.test.ts', 'tests/cup-labels*.test.ts'],
    e2e: ['e2e/devices.spec.ts', 'e2e/netprint.spec.ts', 'e2e/local-print.spec.ts', 'e2e/print.spec.ts', 'e2e/cup-labels-netprint.spec.ts'],
  },
  {
    name: '后台、岗位权限、看板',
    paths: [
      'src/server/modules/admin.ts',
      'src/server/modules/staff*',
      'src/server/modules/roles*',
      'src/server/modules/dashboard.ts',
      'src/client/features/admin/**',
      'src/client/features/dashboard/**',
      'src/shared/admin.ts',
      'src/shared/instance.ts',
    ],
    tests: ['tests/admin-*.test.ts', 'tests/roles.test.ts', 'tests/instance.test.ts', 'tests/regression/**'],
    e2e: ['e2e/admin-*.spec.ts', 'e2e/review-v060.spec.ts', 'e2e/viewports.spec.ts', 'e2e/pending-marks.spec.ts', 'e2e/regression/**'],
  },
  {
    name: '请求层、连接状态、页面不白屏、服务端防护',
    paths: ['src/client/lib/**', 'src/client/components/**', 'src/server/lib/protect*', 'src/shared/resilience.ts'],
    tests: ['tests/client-*.test.ts', 'tests/protection.test.ts', 'tests/check-code.test.ts'],
    e2e: ['e2e/resilience.spec.ts', 'e2e/flows.spec.ts', 'e2e/storage-failure.spec.ts', 'e2e/viewports.spec.ts', 'e2e/target-devices.spec.ts'],
  },
  {
    name: '页面样式与视口',
    paths: ['src/client/styles.css', 'src/client/index.html', 'src/client/public/**'],
    tests: ['tests/theme-contrast.test.ts', 'tests/dvh-fallback.test.ts'],
    e2e: ['e2e/viewports.spec.ts', 'e2e/target-devices.spec.ts', 'e2e/ys-v8117.spec.ts', 'e2e/motion.spec.ts'],
  },
  {
    // 店主 2026-11-29《WCP 端需求开发文档》RD-01–RD-06（docs/V8232_WCP.md）
    name: 'WCP：冲正确认、分摊冻格、员工账号筛选、组织架构、打卡围栏、移动端排版',
    paths: [
      'src/client/features/govflow/HrPages.tsx',
      'src/server/modules/govflow/hr.ts',
      'src/client/features/oa/PunchPage.tsx',
      'src/client/features/admin/StaffTab.tsx',
      'src/server/modules/oa/punches.ts',
      'src/client/features/oa/OrgSection.tsx',
      'src/server/modules/oa/org.ts',
      'src/client/features/oa/WcpShell.tsx',
      'src/client/features/oa/wcpNav.ts',
      'src/client/features/oa/MePage.tsx',
      'src/client/features/oa/MyScheduleCalendar.tsx',
      'src/client/features/oa/OfficePages.tsx',
      'src/server/modules/oa/schedules.ts',
    ],
    tests: ['tests/wcp-rd-*.test.ts', 'tests/govflow-p07.test.ts', 'tests/oa-punch*.test.ts', 'tests/oa-org*.test.ts'],
    e2e: ['e2e/wcp-rd-*.spec.ts', 'e2e/oa-punch.spec.ts', 'e2e/oa-org.spec.ts', 'e2e/oa-mobile.spec.ts', 'e2e/oa-schedule.spec.ts'],
  },
  {
    name: '文档与治理检查脚本',
    paths: ['scripts/check-*.mjs', 'scripts/governance-baseline.json', 'AGENTS.md', 'GEMINI.md'],
    tests: ['tests/check-*.test.ts', 'tests/version-source.test.ts', 'tests/line-scope.test.ts', 'tests/test-tiers.test.ts', 'tests/test-plan.test.ts'],
    e2e: [],
  },
];
