// 「谁在写、谁在读、写完刷哪里」登记表（docs/DATA_CONSUMERS.md）。检查在 scripts/check-data-consumers.mjs，由 `npm run check:code` 当第 13–15 条跑。
// 检查红了先看它列出的消费方、领域、同步，逐个核对，再回来改这里的一行；别先改这里把它变绿。

/** 种子、演示数据不算：它们只在新库里跑 */
export const SERVER_SKIP = /(?:^|\/)(?:seed|demo)[^/]*(?:\/|\.ts$)|\/seed\/|\/demo\//;

// ---------- 13. 页面缓存 ----------

/** 写着价格、名称、上下架的那些缓存：只刷其中一份，别的页面就是旧的。所以只经 invalidateDomain 失效 */
export const NARROW_KEYS = [
  ['catalog'],
  ['price-catalog'],
  ['items'],
  ['service-fee-exempt'],
  ['group-packages'],
  ['frontdesk', 'ticket-types'],
  ['admin', 'price-catalog'],
  ['admin', 'catalog-official'],
  ['admin', 'item-room-groups'],
  ['admin', 'product-library'],
  ['admin', 'room-categories'],
  ['admin', 'room-price-table'],
  ['admin', 'table-prices'],
  ['admin', 'play-pass'],
  ['admin', 'usage-rules'],
  ['admin', 'emenu'],
  ['dining', 'dishes'],
  ['dining', 'menu'],
  ['room-center', 'order-menu'],
  ['emenu', 'menu'],
];

/** 确实只要重取这一份、不是「改了价格名称」的：没改东西（价格变了重取、对时）、改的不是价格名称 */
export const DIRECT_OK = [
  { file: 'src/client/features/emenu/EmenuAdminSection.tsx', key: ['admin', 'emenu'], why: '每隔一会儿再取一次选菜的下拉，没写东西' },
  { file: 'src/client/features/emenu/EmenuPage.tsx', key: ['emenu', 'menu'], why: '平板下单以后、被拒以后重取菜单（沽清、点单密码）' },
  { file: 'src/client/features/flows/ConsumeFlow.tsx', key: ['catalog'], why: '服务端说价变了、项目停了：重取价目' },
  { file: 'src/client/features/flows/RechargeFlow.tsx', key: ['catalog'], why: '服务端说充值套餐变了：重取价目' },
  { file: 'src/client/features/frontline/OrderDeskPage.tsx', key: ['dining', 'menu'], why: '下单被拒：重取菜单（价格、沽清）' },
  { file: 'src/client/features/frontline/barDeskOrder.ts', key: ['dining', 'menu'], why: '下单被拒：重取菜单（价格、沽清）' },
];

/** 回包里有价格、名称、上下架的接口：读它们的查询，键必须在某个领域里。结尾 /* 连下级一起算 */
export const PRICE_READS = [
  '/api/catalog',
  '/api/items/*',
  '/api/price-catalog/*',
  '/api/admin/overview',
  '/api/admin/catalog/*',
  '/api/admin/price-catalog/*',
  '/api/admin/product-library/*',
  '/api/admin/item-room-groups/*',
  '/api/admin/service-fee-exempt',
  '/api/admin/table-prices',
  '/api/admin/usage-rules/*',
  '/api/admin/play-pass/*',
  '/api/admin/room-price-table/*',
  '/api/admin/room-categories/*',
  '/api/admin/room-center-rules/*',
  '/api/admin/room-fee-plans/*',
  '/api/admin/rooms/*',
  '/api/admin/spaces/*',
  '/api/admin/hall-zones/*',
  '/api/admin/locations',
  '/api/admin/technicians',
  '/api/admin/dining/*',
  '/api/admin/emenu/*',
  '/api/dining/dishes/*',
  '/api/dining/menu',
  '/api/kitchen',
  '/api/emenu/menu',
  '/api/emenu/menus',
  '/api/studio/emenu/*',
  '/api/room-center/*',
  '/api/usages/*',
  '/api/leisure/*',
  '/api/clockroom/*',
  '/api/technician-admin/*',
  '/api/frontdesk/technicians',
  '/api/frontdesk/ticket-types',
  '/api/frontdesk/rules',
  '/api/frontdesk/checkout-preview',
  '/api/coupons/templates',
  '/api/coupons/meta',
  '/api/coupons/plan-gifts',
  '/api/gifts/types',
  '/api/gifts/meta',
  '/api/count-card-types',
  '/api/benefits/*',
  '/api/group-packages/*',
];

/** 读的是那一刻的预览或打印件，关了就扔，不用刷新 */
export const READ_OK = [
  { file: 'src/client/features/admin/RoomPriceDialogs.tsx', url: '/api/admin/room-price-table/rows/*', why: '删除前的预览，打开一次取一次' },
  { file: 'src/client/features/print/PrebillPrintPage.tsx', url: '/api/room-center/rooms/*', why: '预结单打印件，打开就取' },
  { file: 'src/client/features/print/PrepayPrintPage.tsx', url: '/api/frontdesk/checkout-preview', why: '预付单打印件，打开就取' },
];

/** 领域里有、但查询在小程序线的文件里（主线检查不读那些文件） */
export const UNSEEN_KEYS = [
  ['mp', 'food'],
  ['mp', 'admin'],
];

/** 改价格、名称、上下架的接口 → 保存成功以后失效哪个领域。从上往下先对上的算；动到几个领域的写成一组，每个都要失效；domain: null 是不改这些的，写明为什么 */
export const PRICE_WRITES = [
  { url: '/api/admin/price-catalog/import/preview', domain: null, why: '只预览，不写' },
  { url: '/api/admin/price-catalog/*', domain: 'prices' },
  { url: '/api/admin/catalog/*', domain: 'prices' },
  { url: '/api/admin/item-room-groups/*', domain: 'prices' },
  { url: '/api/admin/service-fee-exempt', domain: 'prices' },
  { url: '/api/admin/room-item-matrix', domain: 'prices' },
  { url: '/api/admin/technicians/items', domain: 'prices' },
  { url: '/api/items/*', domain: 'prices' },
  { url: '/api/frontdesk/ticket-types/*', domain: 'tickets' },
  { url: '/api/admin/dining/rules', domain: 'meals' },
  { url: '/api/dining/dishes/images', domain: null, why: '只上传图片，存到菜上是下一步' },
  { url: '/api/dining/dishes/media-sheet/preview', domain: null, why: '只预览，不写' },
  { url: '/api/dining/dishes/sheet/preview', domain: null, why: '只预览，不写' },
  { url: '/api/dining/dishes/sheet/rollback/preview', domain: null, why: '只预览，不写' },
  { url: '/api/dining/dishes/ops/*/abandon', domain: null, why: '作废一次没提交成的保存，没改菜' },
  { url: '/api/dining/dishes/*', domain: 'dishes' },
  { url: '/api/kitchen/limits/*', domain: 'soldout' },
  { url: '/api/admin/emenu/images', domain: null, why: '只上传图片' },
  { url: '/api/admin/emenu/rules', domain: null, why: '点单平板的开关，不动菜和版面' },
  { url: '/api/admin/emenu/*', domain: 'emenu' },
  { url: '/api/admin/room-price-table/import/preview', domain: null, why: '只预览，不写' },
  { url: '/api/admin/room-price-table/room-list/preview', domain: null, why: '只预览，不写' },
  { url: '/api/admin/room-price-table/rows/*/delete/preview', domain: null, why: '只预览，不写' },
  { url: '/api/admin/room-price-table/rows/*/rooms/preview', domain: null, why: '只预览，不写' },
  { url: '/api/admin/room-price-table/*', domain: 'rooms' },
  { url: '/api/admin/room-categories/*', domain: 'rooms' },
  { url: '/api/admin/room-center-rules/*', domain: 'rooms' },
  { url: '/api/admin/room-fee-plans', domain: 'rooms' },
  { url: '/api/admin/hall-zones/*', domain: 'rooms' },
  { url: '/api/admin/usage-rules/open', domain: null, why: '保存前先看哪几间还开着，不写' },
  { url: '/api/admin/usage-rules', domain: 'rooms' },
  { url: '/api/admin/play-pass', domain: 'rooms' },
  { url: '/api/admin/rooms/*', domain: 'rooms' },
  { url: '/api/admin/spaces/import/preview', domain: null, why: '只预览，不写' },
  { url: '/api/admin/spaces/*', domain: 'rooms' },
  { url: '/api/plans/*', domain: 'packages' },
  { url: '/api/coupons/templates/*', domain: 'packages' },
  { url: '/api/gifts/types/*', domain: 'packages' },
  { url: '/api/count-card-types/*', domain: 'packages' },
  { url: '/api/group-packages/*', domain: 'packages' },
  { url: '/api/admin/product-library/import/preview', domain: null, why: '只预览，不写' },
  // 导入会新建、改名、改价、启停收银项目和菜品，不只是商品库自己
  { url: '/api/admin/product-library/import', domain: ['prices', 'library'] },
  { url: '/api/admin/product-library/*', domain: 'library' },
];

// ---------- 14. 跨模块读清单 ----------

export const TABLES = {
  service_items: {
    what: '收银项目，菜品也在这张表',
    watch: ['name', 'category', 'price', 'duration_minutes', 'active', 'dish_deleted_at'],
    readersWith: /\bprice\b/,
    domains: ['prices', 'dishes'],
    after: '名称、分类、价格变了，价目表对接上的台位计费、按摩项目分类跟着对（price-catalog/sync-run.ts）',
    outside: '顾客小程序的菜单、预约项目（src/gateway、src/server/modules/mp），最多晚 5 分钟',
    library: {
      'src/server/modules/price-catalog/audit.ts': { why: '只从命令行跑（价目核对），每分钟的同步接着补' },
      'src/server/modules/price-catalog/massage-sync.ts': {
        by: 'src/server/modules/price-catalog/edit.ts',
        why: '切换、回滚、改条目的路由里做，正式表套用在 catalog-official.ts 的路由里做；每分钟的自动停用由每分钟的同步接着补',
      },
      'src/server/modules/price-catalog/materialize.ts': { by: 'src/server/modules/price-catalog/edit.ts', why: '切换、回滚的路由里做' },
    },
    writers: {
      'src/server/modules/catalog-official.ts': ['UPDATE name category duration_minutes'],
      'src/server/modules/catalog.ts': ['INSERT name category price duration_minutes active', 'UPDATE *', 'UPDATE active dish_deleted_at', 'UPDATE dish_deleted_at'],
      'src/server/modules/dish-cleanup.ts': ['UPDATE active dish_deleted_at'],
      'src/server/modules/dish-sheet.ts': ['UPDATE *', 'UPDATE dish_deleted_at'],
      'src/server/modules/dishes.ts': ['INSERT name category price active', 'UPDATE *', 'UPDATE active', 'UPDATE active dish_deleted_at', 'UPDATE dish_deleted_at', 'UPDATE price'],
      'src/server/modules/item-room-groups.ts': ['UPDATE active', 'UPDATE category'],
      'src/server/modules/price-catalog/audit.ts': ['UPDATE active'],
      'src/server/modules/price-catalog/edit.ts': ['UPDATE *'],
      'src/server/modules/price-catalog/links.ts': ['UPDATE price'],
      'src/server/modules/price-catalog/massage-sync.ts': ['INSERT *', 'UPDATE *', 'UPDATE active'],
      'src/server/modules/price-catalog/materialize.ts': ['INSERT *', 'UPDATE active', 'UPDATE category', 'UPDATE name duration_minutes active'],
      'src/server/modules/technicians.ts': ['UPDATE category'],
    },
    readers: {
      'src/server/modules/benefit-tiers.ts': '按档阶算权益、赠券值多少钱',
      'src/server/modules/coupon-campaigns.ts': '批量发券的成本：兑换项目按最高一档算',
      'src/server/modules/frontdesk/group-reception.ts': '团队套餐能选的项目与参考价',
      'src/server/modules/frontdesk/refund-covered.ts': '退款核对按类别认团购券、次卡抵的是结账单哪一项（不取价，每次开退款区、开退款单现读）',
      'src/server/modules/guest-massage-catalog.ts': '对客按摩平板的项目目录',
      'src/server/modules/kangmei-sales.ts': '康美出单统计的项目与标价',
      'src/server/modules/orders.ts': '订单查询里没留快照的旧明细，显示项目名',
      'src/server/modules/product-library/sources.ts': '商品库的档案来源',
      'src/server/modules/reports.ts': '经营总览按项目归类',
      'src/server/modules/room-center.ts': '虫洞、开台费按项目收',
      'src/server/modules/service-fee-exempt.ts': '不收服务费的项目清单',
      'src/server/modules/stock-usage.ts': '配方页的售价与成本率',
    },
  },
  service_item_prices: {
    what: '收银项目分档的价（普通、专业、资深）',
    watch: ['tier', 'price'],
    domains: ['prices', 'dishes'],
    library: {
      'src/server/modules/price-catalog/massage-sync.ts': { by: 'src/server/modules/price-catalog/edit.ts', why: '切换、回滚、改条目的路由里做' },
      'src/server/modules/price-catalog/materialize.ts': { by: 'src/server/modules/price-catalog/edit.ts', why: '切换、回滚的路由里做' },
    },
    writers: {
      'src/server/modules/catalog.ts': ['DELETE', 'INSERT tier price'],
      'src/server/modules/dishes.ts': ['DELETE', 'INSERT tier price'],
      'src/server/modules/price-catalog/links.ts': ['DELETE', 'INSERT tier price'],
      'src/server/modules/price-catalog/massage-sync.ts': ['INSERT tier price'],
      'src/server/modules/price-catalog/materialize.ts': ['INSERT tier price'],
    },
    readers: {
      'src/server/modules/clockroom-extend.ts': '加钟按哪一档挂账',
      'src/server/modules/clockroom.ts': '派钟按技师等级选档',
      'src/server/modules/coupon-campaigns.ts': '批量发券的成本',
      'src/server/modules/guest-massage-catalog.ts': '对客按摩平板的分档价',
      'src/server/modules/price-catalog/audit.ts': '价目核对：项目与价目表的价对不对得上',
      'src/server/modules/pricing.ts': '挂账、消费的唯一计价入口',
      'src/server/modules/product-library/sources.ts': '商品库里各档的价',
    },
  },
  service_item_store_prices: {
    what: '本店价（与统一价不同的才有）',
    watch: ['price'],
    domains: ['prices'],
    writers: {
      'src/server/modules/catalog.ts': ['DELETE', 'INSERT price'],
      'src/server/modules/price-catalog/links.ts': ['INSERT price'],
    },
    readers: {
      'src/server/modules/coupon-campaigns.ts': '批量发券的成本',
      'src/server/modules/guest-massage-catalog.ts': '对客按摩平板的本店价',
      'src/server/modules/pricing.ts': '挂账、消费先认本店价',
    },
  },
  ticket_types: {
    what: '门票票种',
    watch: ['name', 'price_12h', 'price_24h', 'meal_prices', 'active'],
    domains: ['tickets', 'meals'],
    outside: '顾客小程序的门票页（src/gateway、src/server/modules/mp），最多晚 5 分钟',
    library: {
      'src/server/modules/frontdesk/tickets.ts': { by: 'src/server/modules/frontdesk/routes.ts', why: '路由在那里' },
    },
    writers: {
      'src/server/modules/frontdesk/tickets.ts': ['INSERT name price_12h price_24h meal_prices active', 'UPDATE name price_12h price_24h meal_prices active'],
    },
    readers: {
      'src/server/modules/admin.ts': '后台首页数票种',
      'src/server/modules/benefit-tiers.ts': '按档阶算赠票值多少钱',
      'src/server/modules/count-cards.ts': '次卡能抵哪些票',
      'src/server/modules/coupon-campaigns.ts': '批量发券的成本',
      'src/server/modules/coupon-checkout.ts': '结账用券：兑换的票名',
      'src/server/modules/coupons.ts': '券模板能兑换的票',
      'src/server/modules/dashboard.ts': '经营看板在店票种',
      'src/server/modules/dining-meals.ts': '餐票价与含餐抵扣',
      'src/server/modules/frontdesk/checkout-preview.ts': '结账核对里的票',
      'src/server/modules/frontdesk/discount-pool.ts': '收银优惠统一池算本单门票原价',
      'src/server/modules/frontdesk/group-reception.ts': '团队套餐的票价',
      'src/server/modules/frontdesk/group-team-card.ts': '团队手牌上的票名',
      'src/server/modules/frontdesk/ticket-pick.ts': '按实际定票种',
      'src/server/modules/frontdesk/visits.ts': '来访、改票记录里的票名',
      'src/server/modules/gifts.ts': '签赠能送的票',
      'src/server/modules/pool.ts': '泡池面板显示票名',
      'src/server/modules/price-catalog/store-linked.ts': '价目表「门店价格」里的门票与餐价',
      'src/server/ops/recon.ts': '对账导出里的票名',
    },
  },
  price_catalog_entries: {
    what: '全品类价目表的条目',
    watch: ['name', 'price_cents', 'price2_cents', 'extra_price_cents', 'cap_cents', 'variants', 'active', 'deleted_at'],
    domains: ['prices'],
    after: '台位计费、按摩项目分类、「项目与房间」经 price-catalog/sync-run.ts 跟着做，没做成要留痕亮提示',
    library: {
      'src/server/modules/price-catalog/index.ts': { by: 'src/server/modules/price-catalog/edit.ts', why: '只导进草稿，草稿不进商品库；切换生效时同步' },
    },
    writers: {
      'src/server/modules/price-catalog/edit.ts': ['INSERT *', 'UPDATE *', 'UPDATE active'],
      'src/server/modules/price-catalog/index.ts': ['INSERT *'],
    },
    readers: {
      'src/server/modules/item-room-groups.ts': '改分类名或项目换类时同步刷新按摩条目 section 与 room_group_id',
      'src/server/modules/price-catalog/item-codes.ts': '发项目编码',
      'src/server/modules/price-catalog/read.ts': '价目表页面、对接、试算都从这里读',
      'src/server/modules/product-library/sources.ts': '商品库的档案来源',
      'src/server/modules/room-price.ts': '旧「房间价格」，见 RETIRED',
    },
  },
  price_catalog_links: {
    what: '价目表条目对接到哪个收银项目',
    watch: ['item_id', 'entry_key'],
    domains: ['prices'],
    writers: {
      'src/server/modules/item-room-groups.ts': ['UPDATE entry_key'],
      'src/server/modules/price-catalog/edit.ts': ['UPDATE entry_key'],
      'src/server/modules/price-catalog/links.ts': ['DELETE', 'INSERT item_id entry_key'],
      'src/server/modules/price-catalog/massage-sync.ts': ['DELETE', 'INSERT item_id entry_key'],
      'src/server/modules/price-catalog/materialize.ts': ['INSERT item_id entry_key'],
    },
    readers: {
      'src/server/modules/catalog.ts': '消费项目列表标「价目表管着」',
      'src/server/modules/leisure.ts': '娱乐条目对应的台费项目',
      'src/server/modules/price-catalog/audit.ts': '价目核对',
      'src/server/modules/price-catalog/checks.ts': '分类核对',
      'src/server/modules/price-catalog/linked.ts': '价目表管着的字段不许在别处改',
    },
  },
  price_catalog_sets: {
    what: '价目表的哪一份在用',
    watch: ['status'],
    readersWith: /^$/,
    domains: ['prices'],
    after: '切换、回滚以后走 syncAfterSwitch',
    writers: {
      'src/server/modules/price-catalog/edit.ts': ['DELETE', 'UPDATE status'],
      'src/server/modules/price-catalog/index.ts': ['DELETE', 'INSERT status'],
    },
    readers: {},
  },
  room_category_fee_plans: {
    what: '房间价格表每一行怎么收',
    watch: ['price_mode', 'plan_hour_price', 'start_price', 'cap_price', 'overnight_price', 'tiers', 'hour_price', 'night_price', 'packages'],
    domains: ['rooms'],
    after: '开着的单照开单、开始计费那一刻的快照，不能跟着变',
    library: {
      'src/server/modules/room-fee-plans.ts': { why: '只存旧计费那几格，商品库读的是新收法（price_mode）' },
    },
    writers: {
      'src/server/modules/room-fee-plans.ts': ['INSERT hour_price night_price packages'],
      'src/server/modules/room-price-table.ts': [
        'INSERT price_mode plan_hour_price start_price cap_price overnight_price tiers',
        'UPDATE price_mode plan_hour_price start_price cap_price overnight_price tiers',
      ],
    },
    readers: {
      'src/server/modules/play-pass-data.ts': '畅玩券认哪些计时房',
      'src/server/modules/product-library/sources.ts': '房型在商品库里的价',
      'src/server/modules/room-price-import.ts': '导入价格表时锁住各行',
    },
  },
  room_types: {
    what: '客房房型与价',
    watch: ['name', 'price', 'active'],
    domains: ['rooms'],
    writers: {
      'src/server/modules/rooms.ts': ['INSERT name price active', 'UPDATE name price active'],
    },
    readers: {
      'src/server/modules/bookings.ts': '客房预约选房型',
      'src/server/modules/concierge/native-links.ts': '礼宾页的客房房型',
      'src/server/modules/frontdesk/risk.ts': '风险提示里的预约房型',
      'src/server/modules/ota.ts': '渠道订单对房型',
      'src/server/modules/room-fee-convert.ts': '从旧设置换算收费方案',
      'src/server/modules/room-hotel-link.ts': '价格表的客房挂哪个客房房型',
      'src/server/modules/rooms-808.ts': '客房清洁单上的房型名',
    },
  },
  room_type_member_prices: {
    what: '客房会员价',
    watch: ['price'],
    domains: ['rooms'],
    writers: {
      'src/server/modules/rooms.ts': ['DELETE', 'INSERT price'],
    },
    readers: {},
  },
  room_categories: {
    what: '房型',
    watch: ['name', 'active', 'deleted_at', 'group_id', 'group_name'],
    readersWith: /^$/,
    domains: ['rooms'],
    after: '房型改名、停用会改旧「房间价格」按名字对上哪一行（docs/ROOM_PRICE_TABLE.md 第 4.7 节）',
    writers: {
      'src/server/modules/room-center.ts': ['INSERT name', 'INSERT name active group_name', 'UPDATE name active group_name'],
      'src/server/modules/room-price-import.ts': ['INSERT name group_id group_name', 'UPDATE active deleted_at', 'UPDATE deleted_at', 'UPDATE name', 'UPDATE name active group_id group_name'],
      'src/server/modules/room-price-rooms.ts': ['UPDATE active deleted_at'],
      'src/server/modules/room-price-table.ts': ['INSERT name group_id group_name', 'UPDATE group_name', 'UPDATE name group_id group_name'],
      'src/server/modules/room-tree.ts': ['UPDATE group_name'],
      'src/server/modules/room-types.ts': ['INSERT name group_name', 'UPDATE active', 'UPDATE active deleted_at', 'UPDATE active group_name'],
      'src/server/modules/space-delete.ts': ['UPDATE deleted_at'],
    },
    readers: {},
  },
  room_groups: {
    what: '房间类型（价格表的组头）',
    watch: ['name', 'business_type', 'active', 'deleted_at'],
    readersWith: /^$/,
    domains: ['rooms'],
    writers: {
      'src/server/modules/room-price-import.ts': ['INSERT name business_type', 'UPDATE active deleted_at'],
      'src/server/modules/room-price-table.ts': ['INSERT name business_type', 'UPDATE active deleted_at', 'UPDATE name business_type'],
    },
    readers: {},
  },
  spaces: {
    what: '房间、床位、台位的台账',
    watch: ['code', 'bed_no', 'display_name', 'business_type', 'room_category_id', 'active', 'sellable', 'deleted_at'],
    readersWith: /^$/,
    domains: ['rooms'],
    writers: {
      'src/server/modules/leisure.ts': ['INSERT code display_name business_type sellable'],
      'src/server/modules/room-center-hall.ts': ['INSERT code bed_no display_name business_type', 'UPDATE bed_no'],
      'src/server/modules/room-hotel-link.ts': ['UPDATE room_category_id'],
      'src/server/modules/room-list-import.ts': [
        'INSERT code bed_no display_name business_type room_category_id sellable',
        'UPDATE active deleted_at',
        'UPDATE bed_no display_name business_type room_category_id',
        'UPDATE bed_no display_name business_type room_category_id active deleted_at',
      ],
      'src/server/modules/room-price-import.ts': [
        'INSERT code display_name business_type room_category_id sellable',
        'UPDATE active deleted_at',
        'UPDATE business_type room_category_id active',
        'UPDATE display_name',
        'UPDATE room_category_id',
      ],
      'src/server/modules/room-price-rooms.ts': [
        'INSERT code display_name business_type room_category_id sellable',
        'UPDATE active',
        'UPDATE business_type room_category_id',
        'UPDATE business_type room_category_id active',
        'UPDATE display_name',
      ],
      'src/server/modules/room-price-settings.ts': ['UPDATE display_name'],
      'src/server/modules/room-price-table.ts': ['UPDATE business_type'],
      'src/server/modules/room-tree.ts': ['UPDATE code', 'UPDATE room_category_id'],
      'src/server/modules/room-types.ts': ['INSERT code display_name business_type room_category_id', 'UPDATE active deleted_at', 'UPDATE room_category_id active'],
      'src/server/modules/space-delete.ts': ['UPDATE deleted_at'],
      'src/server/modules/space-device-import.ts': ['INSERT code display_name business_type sellable', 'UPDATE display_name active'],
      'src/server/modules/spaces.ts': ['INSERT *', 'INSERT code display_name business_type sellable', 'UPDATE display_name business_type active sellable'],
    },
    readers: {},
  },
  rooms: {
    what: '客房房间',
    watch: ['room_no', 'room_type_id', 'active'],
    readersWith: /^$/,
    domains: ['rooms'],
    writers: {
      'src/server/modules/room-hotel-link.ts': ['INSERT *', 'INSERT room_no room_type_id active', 'UPDATE room_no room_type_id active', 'UPDATE room_type_id'],
      'src/server/modules/rooms.ts': ['INSERT room_no room_type_id active', 'UPDATE room_no room_type_id active'],
    },
    readers: {},
  },
};

/** 价目表后面跟着做的同步：只从登记的文件调，那里接得住没做成（docs/PRICE_CATALOG.md 第 18 节） */
export const SYNC_CALLERS = {
  syncLeisureTables: ['src/server/modules/price-catalog/sync-run.ts'],
};

// ---------- 15. 退役读取 ----------

/**
 * 迁走的数据：搬去哪、从哪天起、旧读取怎么关的。规矩（docs/DATA_CONSUMERS.md 第 4 节）：同一个 PR 里删掉或关死旧读取函数；
 * 非留不可的（开着的单要照旧价收完）写进 queries / callers，只减不增，用完了连函数一起删。
 *   values   用 SQL 条件藏起来的值（price-catalog/read.ts 的 PRICE_MANAGED_SHEETS、PRICE_MOVED_KINDS），藏一个就得登记一个
 *   sql      直接查这份旧数据的写法；queries 是还允许的文件与句数
 *   readers  还留着的旧读取函数；callers 是还允许用它们的文件
 */
export const RETIRED = [
  {
    id: 'price-room-sheet',
    what: '价目表里的「房间价格」',
    values: ['sheet:room'],
    since: '2026-12-19',
    to: '房间价格表 room_category_fee_plans（room-fee-plans.ts 的 pricePlansByCategory）',
    touch: /price_catalog_entries/,
    sql: /\bsheet\s*=\s*'room'|\bkind\s*(?:=|IN\s*\()\s*'(?:room_type|party_room)'/,
    queries: {
      'src/server/modules/price-catalog/read.ts': { n: 1, why: '只取编码与原来的名字给价格表的房型沿用，不取价' },
      'src/server/modules/room-price.ts': { n: 1, why: '旧读取函数在这里：还没纳入价格表的房、改动以前开着的单照旧价收完' },
    },
    readers: ['loadLegacyRoomEntries', 'catalogRoomPrices', 'catalogPartyRoomPrices', 'legacyRoomMatches', 'retiredRoomCodes'],
    callers: {
      'src/server/modules/price-catalog/index.ts': '把 retiredRoomCodes 交给商品库与价格表导入',
      'src/server/modules/price-catalog/read.ts': 'retiredRoomCodes 在这里',
      'src/server/modules/product-library/sources.ts': '房型沿用以前发的编码',
      'src/server/modules/room-center-fees.ts': '技师服务的房：「新房费计价」打开以前开的单（FJ47）',
      'src/server/modules/room-fee-convert.ts': '换算预览里列旧价，不算钱',
      'src/server/modules/room-legacy-scan.ts': '扫描还有哪些房照旧价收，不算钱',
      'src/server/modules/room-price-import.ts': '房型沿用以前发的编码',
      'src/server/modules/room-price.ts': '旧读取函数在这里',
      'src/server/modules/usages.ts': '开单计时的房：还没纳入价格表的、没有快照的旧单（JG59）',
    },
  },
  {
    id: 'price-dish-sheet',
    what: '价目表里的零点菜品',
    values: ['sheet:dish'],
    since: '菜品 SKU 表第 3 批（3c）',
    to: '菜品管理 service_items（modules/dishes.ts）',
    touch: /price_catalog_entries/,
    sql: /\bsheet\s*=\s*'dish'/,
    queries: {},
    readers: [],
    callers: {},
  },
  {
    id: 'price-moved-kinds',
    what: '价目表里的门票、夜间票、餐票',
    values: ['kind:ticket', 'kind:night_ticket', 'kind:meal_ticket'],
    since: '2026-12-06',
    to: '门票 ticket_types 与餐饮规则（price-catalog/store-linked.ts 的 storeLinkedRows）',
    touch: /price_catalog_entries/,
    sql: /\bkind\s*(?:=|IN\s*\()\s*'(?:ticket|night_ticket|meal_ticket)'/,
    queries: {},
    readers: [],
    callers: {},
  },
];

/** 查价目表条目的，都带公共的「还管着的」条件，不各写各的；下面几句按编号、按这一份取，读到搬走的行也不拿它当价 */
export const ENTRY_READS = {
  table: 'price_catalog_entries',
  filtered: /§[^§]*PRICE_(?:LIVE_ENTRY|MANAGED_SHEETS)[^§]*§/,
  hint: 'price-catalog/read.ts 的 PRICE_LIVE_ENTRY',
  allowed: {
    'src/server/modules/item-room-groups.ts': { n: 1, why: '项目换类时按 sheet = massage 刷新生效/草稿按摩条目镜像' },
    'src/server/modules/price-catalog/edit.ts': { n: 5, why: '按编号取一条（搬走的在后面拒绝）、同一张表里比重名、排在最后的序号' },
    'src/server/modules/price-catalog/item-codes.ts': { n: 1, why: '这一份里已经发过的编码，搬走的也占着号' },
    'src/server/modules/price-catalog/read.ts': { n: 1, why: 'retiredRoomCodes，见 RETIRED' },
    'src/server/modules/room-price.ts': { n: 1, why: '旧「房间价格」，见 RETIRED' },
  },
};
