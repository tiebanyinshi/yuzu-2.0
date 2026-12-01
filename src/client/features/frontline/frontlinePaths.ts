/**
 * 前端线各页现在的地址（docs/FRONTLINE.md 第 5 节；第二波加了房态、钟房，第 8 节）。
 *
 * 第一步：新版在 /crm/new/*，旧版在原地址。店主说「换」以后，主线把新版换到原地址、旧版移到 -old，
 * 这里的两张表跟着改（另外要改的只有 App.tsx 的路由与 StoreRail.tsx 的「默认收起侧栏」名单）。
 * 新版页面里互相跳转、转回旧版处理，都从这里取地址，不在页面里另写。
 */
export const FRONTLINE_PATHS = {
  frontdesk: '/crm/new/frontdesk',
  cashier: '/crm/new/cashier',
  order: '/crm/new/order',
  rooms: '/crm/new/rooms',
  clockroom: '/crm/new/clockroom',
  leisure: '/crm/new/leisure',
  soldout: '/crm/new/soldout',
} as const;
export const LEGACY_PATHS = {
  frontdesk: '/crm/frontdesk',
  cashier: '/crm/cashier',
  order: '/crm/dining/order',
  rooms: '/crm/room-center',
  clockroom: '/crm/clockroom',
  leisure: '/crm/leisure',
  soldout: '/crm/dining/limits',
} as const;
