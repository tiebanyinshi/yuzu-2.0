// ERP 独立工作区（v0.7.3，店主 2026-10-30 定，见 docs/ERP.md）：财务、采购用的功能放在单独的 ERP 工作区，
// 门店主导航看不到；ERP 包含 SCM（供应商、采购、库存、应付货款）。模块按这张注册表配置、不写死：
// ERP 的导航与路由、服务端按接口前缀拦截关闭的模块、店主的模块开关都从这里来。以后同事提的新模块在这里加一条。

import type { Permission } from './permissions';

export const ERP_MODULE_KEYS = [
  'inventory',
  'info',
  'usage',
  'purchasing',
  'requests',
  'shop',
  'deptStock',
  'deptCost',
  'payables',
  'assets',
  'linen',
  'costCards',
  'approvals',
  'contracts',
  'payments',
  'expenses',
  'invoices',
  'salesInvoices',
  'receivables',
  'bank',
  'revenue',
  'canteen',
  'patrol',
] as const;
export type ErpModuleKey = (typeof ERP_MODULE_KEYS)[number];

export interface ErpModuleDef {
  label: string;
  /**
   * ERP 导航的分组（8.0.18 重排，docs/IA_V8017.md 第 3.3 节）：审批单列、应付归财务、「法务」改叫「合同」。
   * 「后台」= 已经挪到管理后台的（员工食堂、安保巡场在「人员与行政」，营业数据在数据看板）：
   * 模块开关与接口拦截照旧按这张表，ERP 导航里只留一条跳转
   */
  group: '审批' | '供应链' | '财务' | '合同' | '后台';
  description: string;
  /** 模块的入口页面 */
  path: string;
  /** 属于这个模块的页面（路径前缀）：在 ERP 外壳里打开，模块关闭时不能打开 */
  pages: readonly string[];
  /** 属于这个模块的接口（路径前缀）：模块关闭时一律拒绝（`ERP_MODULE_DISABLED`） */
  apis: readonly string[];
  /** 看得到这个模块要有的权限（有其中一个即可） */
  perms: readonly Permission[];
  /** 新装的门店默认开不开 */
  defaultEnabled: boolean;
  /** 依赖的模块：被依赖的模块关着时，这个模块也用不了 */
  requires: readonly ErpModuleKey[];
}

export const ERP_MODULES: Record<ErpModuleKey, ErpModuleDef> = {
  inventory: {
    label: '库存',
    group: '供应链',
    description: '总仓与部门小仓两级库存；初始库存、收货、领料、退回、报损、盘点；库存报表',
    path: '/inventory',
    pages: ['/inventory'],
    apis: ['/api/inventory'],
    // 有「看成本」没有「查看库存」的（店总默认如此）只看得到「成本」一个页签
    perms: ['inventory.read', 'inventory.cost'],
    defaultEnabled: true,
    requires: [],
  },
  // 信息管理（店主 2026-12-09《ERP 供应链模块优化》需求 4，docs/ERP_SUPPLY_1209.md 第 5 节）：物料、供应商、部门档案与用料扣料
  // 原来在「库存」的「档案」「用料与扣料」两个页签里，采购商城还有一份供应商档案；现在收成一个模块。接口照旧是库存与商城的，
  // 跟着那两个模块拦，这里不另列接口。店主 2026-12-10 又把采购商城的「SKU 维护」收进来（第 13 节），开着采购商城时才有
  info: {
    label: '信息管理',
    group: '供应链',
    description: '物料档案、供应商档案、商城 SKU 维护、部门档案；档案停用而不删除，历史单据始终可追溯',
    path: '/erp/info',
    pages: ['/erp/info'],
    apis: [],
    perms: ['inventory.read'],
    defaultEnabled: true,
    requires: ['inventory'],
  },
  // 用料与扣料（店主 2026-12-13「用料与扣料这个帮我拎出来放在成本卡上面」，docs/ERP_SUPPLY_1209.md 第 26 节）：
  // 原来是「信息管理」的一个页签，拎出来做成导航里单独的一项，排在「成本卡」上面。页面还是原来那一页，
  // 接口照旧是库存的（/api/inventory/usage、/api/inventory/recipes，跟着库存模块拦），这里不另列接口
  usage: {
    label: '用料与扣料',
    group: '供应链',
    description: '菜品、项目卖出去时扣哪些物料、扣多少（配方与损耗），待扣料与最近的扣料记录；出品或结账时自动扣库存',
    path: '/erp/usage',
    pages: ['/erp/usage'],
    apis: [],
    perms: ['inventory.read'],
    defaultEnabled: true,
    requires: ['inventory'],
  },
  purchasing: {
    label: '采购',
    group: '供应链',
    description: '采购单的编制、确认、修订与按单收货',
    path: '/purchasing',
    pages: ['/purchasing'],
    // 图片（v0.7.8）：采购单与需求单的行都用，跟采购模块走（需求单依赖采购）
    // 补货建议、询价比价、价格曲线（v0.7.29 ERP 采购五项）也跟采购模块走
    // 供应商比价看板（8.0.1 采购组整改 07）也跟采购模块走
    // 采购流程图（8.0.17）也跟采购模块走；只有需求单权限的部门同事从需求单里看（需求单依赖采购）
    // 供应商门户的链接（8.0.21）也跟采购模块走；供应商打开的公开接口在 /api/public/supplier，采购关着时 404
    apis: [
      '/api/purchase-orders',
      '/api/purchase-baseline',
      '/api/erp/images',
      '/api/purchase-suggestions',
      '/api/purchase-sourcing',
      '/api/purchase-price-history',
      '/api/purchase-compare',
      '/api/purchase-flow',
      '/api/purchase-supplier-links',
    ],
    // 物资经办要看采购单、按单收货（采购单的读接口按「查看库存与物资单据」开放）
    perms: ['inventory.read', 'purchase.manage', 'inventory.approve', 'payable.read'],
    defaultEnabled: true,
    requires: ['inventory'],
  },
  requests: {
    label: '采购需求单',
    group: '供应链',
    description: '部门提采购需求（链接、详情、图片），采购审核后一键转采购单，下单 / 到货 / 退货自动回写（v0.7.8，飞书需求 RQ-005）',
    path: '/erp/requests',
    // 一键申购（docs/DEPT_ASSETS.md 第 7.2 节）也跟需求单模块走
    pages: ['/erp/requests', '/erp/dept-request'],
    apis: ['/api/erp/requests', '/api/erp/mall', '/api/erp/dept-request'],
    perms: ['request.create', 'request.review', 'request.stock'],
    defaultEnabled: true,
    requires: ['inventory', 'purchasing'],
  },
  // 采购商城（8.1.32，店主 2026-11-24：商城模块并进柚子，docs/MALL_V8132.md）：部门在这里选品、比价、加清单、提需求；
  // 提交生成的就是采购需求单（来源「商城」），所以依赖「采购需求单」
  shop: {
    label: '采购商城',
    group: '供应链',
    description: '部门选品与多供应商比选、采购清单、商城外自主申请、我的采购需求；采购维护供应商 SKU（上架审核、改价审核）、看需求池（8.1.32）',
    path: '/erp/shop',
    pages: ['/erp/shop'],
    apis: ['/api/erp/shop'],
    perms: ['request.create', 'request.review', 'request.stock', 'purchase.manage', 'purchase.rules'],
    defaultEnabled: true,
    requires: ['requests'],
  },
  deptStock: {
    label: '部门资产',
    group: '供应链',
    description: '部门自己的东西：现有多少、签收仓库发来的、用掉了、报损、盘点、退库，软件会员与设备也在这里；管所有小仓的可以看每个部门',
    path: '/erp/dept-assets',
    pages: ['/erp/dept-assets', '/erp/dept-stock', '/erp/dept-count', '/erp/dept-inbound'],
    apis: ['/api/erp/dept-stock', '/api/erp/dept-count', '/api/erp/dept-inbounds'],
    perms: ['deptStock.operate', 'deptStock.audit'],
    defaultEnabled: true,
    // 补采购单另要采购模块开着（接口里核对）
    requires: ['inventory'],
  },
  // 每月使用成本（店主 2026-12-25，docs/DEPT_ASSETS.md 第 3.2 节）：部门主管没有单独的权限，按部门档案里的主管认（SessionInfo.headOf），
  // 导航与页面准入见 features/erp/access.ts 的 moduleAllowed；接口自己核对，员工直接访问也拒绝
  deptCost: {
    label: '每月使用成本',
    group: '供应链',
    description: '每个部门一个月用掉多少：耗用、报损、盘点差异、虚拟资产，全公司加总，点进去看到每样东西、每张单；部门主管只看自己部门',
    path: '/erp/dept-cost',
    pages: ['/erp/dept-cost'],
    apis: ['/api/erp/dept-cost'],
    perms: ['deptCost.read'],
    defaultEnabled: true,
    requires: ['inventory'],
  },
  payables: {
    label: '应付货款',
    group: '财务',
    description: '供应商应付、期初未付、付款登记与对账单',
    path: '/payables',
    pages: ['/payables'],
    apis: ['/api/payables'],
    perms: ['payable.read'],
    defaultEnabled: true,
    requires: ['inventory'],
  },
  assets: {
    label: '资产与易耗',
    group: '供应链',
    description: '资产卡片（固定资产、低值易耗）：从收货转资产建卡或手工建卡，调拨、改状态、报废都留记录；打印资产标签，扫码盘点（8.0.7）',
    path: '/erp/assets',
    pages: ['/erp/assets'],
    apis: ['/api/erp/assets'],
    perms: ['asset.read'],
    defaultEnabled: true,
    requires: ['inventory'],
  },
  linen: {
    label: '布草洗涤',
    group: '供应链',
    description: '布草（浴巾、浴衣、床品）的在店 / 在洗台账：送洗、收回（破损、丢失）、新增、报废；按洗涤厂、按月的洗涤费对账表（8.0.20）',
    path: '/erp/linen',
    pages: ['/erp/linen'],
    apis: ['/api/erp/linen'],
    perms: ['linen.read'],
    defaultEnabled: true,
    // 洗涤厂用供应商档案
    requires: ['inventory'],
  },
  // 成本卡系统（店主 2026-12-06；2026-12-09 按店主样稿重做，docs/COST_CARDS.md 第 10 节）：各部门点原料出成本卡、当日一键出单、按日期回溯；
  // 外联部填单换价（成本卡自己的原料表与采购价，不再用 ERP 物料）、看价格浮动。页面是整屏的（不套 ERP 侧栏），照样稿
  costCards: {
    label: '成本卡',
    group: '供应链',
    description: '餐饮、娱乐、康美、每日用品四个板块各自点原料、填用量出成本卡；当日勾选一键出单、导出、打印；按日期回溯，改价后自动重算；外联部填单换价、看价格浮动',
    path: '/erp/cost-cards',
    pages: ['/erp/cost-cards'],
    apis: ['/api/erp/cost-cards'],
    perms: ['costcard.dining', 'costcard.ent', 'costcard.kangmei', 'costcard.daily', 'costcard.price', 'costcard.all'],
    defaultEnabled: true,
    // 原料与采购价是成本卡自己的（2026-12-09 起），不依赖库存模块
    requires: [],
  },
  approvals: {
    label: '审批中心',
    group: '审批',
    description:
      '审批规则（单据类型 × 金额 × 部门 → 一到三级审批链）、待我审批、批量同意、超时提醒、代理人，手机上也能审；采购、报损、盘点差异、退货、付款、期初、报销都走这里（v0.7.30）。' +
      '旧的「审批待办」页照常在。关掉只是不显示这两页，各单据里的确认照常走审批规则',
    path: '/approvals',
    pages: ['/approvals', '/todo'],
    apis: ['/api/approvals'],
    perms: ['approval.act', 'inventory.approve', 'expense.approve'],
    defaultEnabled: true,
    requires: ['inventory'],
  },
  contracts: {
    label: '合同',
    group: '合同',
    description:
      '合同台账与四要素（单价表、付款节点、质保、验收标准），审查走审批中心（财务 → 法务 → 负责人，法务按审查清单逐条给意见），' +
      '签署、用印、归档，变更单，到期前 60 天提醒；采购单可以挂合同、按单价表核对（v0.7.31）',
    path: '/erp/contracts',
    pages: ['/erp/contracts'],
    apis: ['/api/erp/contracts'],
    perms: ['contract.read'],
    defaultEnabled: true,
    // 相对方、物料在库存模块的档案里；审查走审批中心的接口（审批中心关着时各单据照常走审批规则）
    requires: ['inventory'],
  },
  payments: {
    label: '付款',
    group: '财务',
    description:
      '付款申请（从合同的付款节点或没挂合同的应付发起，走审批中心：财务 → 负责人，提前付款多一级店主），批了以后按申请登记付款；' +
      '发票登记与三单匹配（差额默认超过 1% 或 ¥50 挂起、财务放行），质保金台账（默认到期前 30 天提醒），本周应付（默认四周、资金缺口、导出）（v0.7.32）；' +
      '这几个数、加店主一级的金额与「挂合同的货款要先提申请」在「付款规则」里改（8.0.6）',
    path: '/erp/payments',
    pages: ['/erp/payments'],
    apis: ['/api/erp/payments'],
    perms: ['payable.read', 'payment.request'],
    defaultEnabled: true,
    // 付款登记、供应商往来在应付货款模块里；合同的付款计划、验收在合同模块里（合同模块关着时只能对没挂合同的应付提申请）
    requires: ['inventory', 'payables'],
  },
  expenses: {
    label: '费用与备用金',
    group: '财务',
    description:
      '费用报销（按采购单或按次；发票、税点、科目、用途）、备用金打款与退回、每日平账（v0.7.7，飞书需求 RQ-005）；备用金申用：申用占用部门备用金的可用额度、提交报销、确认后不再占用（8.1.42）',
    path: '/erp/expenses',
    // 旧账对照（v0.7.10）：8–10 月旧账只读，不进正式账
    pages: ['/erp/expenses', '/erp/petty', '/erp/ledger', '/erp/audit', '/erp/legacy'],
    apis: ['/api/erp/expenses', '/api/erp/petty', '/api/erp/ledger', '/api/erp/audit', '/api/erp/legacy'],
    // 8.1.42：只有「备用金申用」的岗位（采购）也进得来，只看得到申用那一页
    perms: ['expense.read', 'petty.use'],
    defaultEnabled: true,
    // 部门、供应商档案在库存模块里；按采购单报销读采购单（采购模块关着时只能按次报销）
    requires: ['inventory'],
  },
  // 进项发票台账（8.0.3，docs/BUDGET_INVOICES.md 第 3 节）：三单的供应商发票、报销的专票普票、直接登记的都在这里
  invoices: {
    label: '发票台账',
    group: '财务',
    description:
      '进项发票台账：三单匹配登记的供应商发票、报销单上的专票与普票、直接登记的；认证状态与所属期、认证期限到期前提醒、' + '异常票（重号、税额税率不符、过期、与报销金额不符）标记、拍照上传（8.0.3）',
    path: '/erp/invoices',
    pages: ['/erp/invoices'],
    apis: ['/api/erp/invoices'],
    perms: ['payable.read', 'expense.read', 'invoice.manage'],
    defaultEnabled: true,
    // 开票方可以是供应商档案里的供应商
    requires: ['inventory'],
  },
  // 8.0.21 开票（docs/FINANCE_V8021.md 第 3 节，CW-B）：客人的开票申请（销项）
  salesInvoices: {
    label: '开票',
    group: '财务',
    description: '给客人开票：前台在结账记录、充值记录上申请，协议单位按回款申请；财务登记已开、交给开票服务商开（先带模拟的）、驳回、作废红冲（8.0.21）',
    path: '/erp/sales-invoices',
    pages: ['/erp/sales-invoices'],
    apis: ['/api/erp/sales-invoices'],
    perms: ['invoice.issue'],
    defaultEnabled: true,
    requires: [],
  },
  // 8.0.21 银行账户与网银流水（docs/FINANCE_V8021.md 第 4 节，CW-C）
  bank: {
    label: '银行流水',
    group: '财务',
    description: '本公司的银行账户（只记后四位），导入网银导出的对账单，与付款、回款、备用金、平台打款勾对；超过 7 天没对上的进待办（8.0.21）',
    path: '/erp/bank',
    pages: ['/erp/bank'],
    apis: ['/api/erp/bank'],
    perms: ['payable.read'],
    defaultEnabled: true,
    requires: ['payables'],
  },
  receivables: {
    label: '应收与挂账',
    group: '财务',
    description: '协议单位与挂账额度，前台结账挂账、回款登记与核销、平台团购回款、账龄与逾期提醒（8.0.7）',
    path: '/erp/receivables',
    pages: ['/erp/receivables'],
    apis: ['/api/erp/receivables'],
    perms: ['ar.read'],
    defaultEnabled: true,
    requires: [],
  },
  revenue: {
    label: '营业数据',
    group: '后台',
    description: '只读：每天的营业收入、收款构成、部门构成与日结情况（门店的流水、日结、交班仍在门店办理）。8.0.18 起在后台「数据看板 → 营业数据」',
    // 8.0.18：并进后台的数据看板；旧地址 /erp/revenue 跳过去
    path: '/admin/dashboard/revenue',
    pages: ['/erp/revenue'],
    apis: ['/api/erp/revenue'],
    perms: ['erp.revenue'],
    defaultEnabled: true,
    requires: [],
  },
  // 员工食堂 · 柚子饭堂（店主 2026-11-06，docs/CANTEEN.md）：默认关；关着时员工端口也回「饭堂还没开张」
  canteen: {
    label: '员工食堂',
    group: '后台',
    description: '员工手机上的「柚子饭堂」：看菜单、点赞、亮饭卡码；食堂负责人扫码打卡、厨师发布菜单。这里管员工名单、打印开通卡片、看用餐记录、设开饭时间',
    // 8.0.18：页面在后台「人员与行政 → 员工食堂」；旧地址 /erp/canteen 跳过去
    path: '/admin/canteen',
    pages: ['/erp/canteen'],
    apis: ['/api/erp/canteen'],
    // 8.2.44：只有柚子信箱权限的（人事）也进得来，只看柚子信箱；
    // 2026-12-20：有 canteen.menu（出品部负责人）也进得来，只看菜单（含导入一周菜单）与开饭时间
    perms: ['canteen.manage', 'canteen.menu', 'canteen.mailbox'],
    defaultEnabled: true,
    requires: [],
  },
  patrol: {
    label: '安保巡场',
    group: '后台',
    description:
      '安保部门在柚子饭堂「工作台 → 巡场」扫场所二维码打卡；这里生成、打印场所二维码，看每天的巡场清单（还没人巡的场所标出来）与记录、导出，' +
      '设巡场部门与手机上能看记录的人（8.0.9，docs/PATROL_V809.md）。员工端口、员工账号都在员工食堂里，要先开员工食堂',
    // 8.0.18：页面在后台「人员与行政 → 安保巡场」；旧地址 /erp/patrol 跳过去
    path: '/admin/patrol',
    pages: ['/erp/patrol'],
    apis: ['/api/erp/patrol'],
    perms: ['patrol.read', 'patrol.manage'],
    defaultEnabled: true,
    requires: ['canteen'],
  },
};

/**
 * ERP 导航的分组与顺序（8.0.18，docs/IA_V8017.md 第 3.3 节）。模块在注册表里的先后是按依赖排的（被依赖的在前），
 * 不等于导航里想要的顺序，所以单独列。每个模块必须在且只在一个分组里（tests/erp-ia.test.ts 核对）。
 */
export const ERP_NAV_GROUPS: readonly { key: string; title: string; modules: readonly ErpModuleKey[] }[] = [
  { key: 'approvals', title: '审批', modules: ['approvals'] },
  // 采购商城排第一（店主 2026-11-26：「采购商城是目前进采购的第一项」，8.1.50）
  // 信息管理（2026-12-09）排在库存后面；用料与扣料（2026-12-13 从信息管理拎出来）排在成本卡上面
  { key: 'supply', title: '供应链', modules: ['shop', 'inventory', 'info', 'purchasing', 'requests', 'deptStock', 'deptCost', 'assets', 'linen', 'usage', 'costCards'] },
  { key: 'finance', title: '财务', modules: ['payments', 'payables', 'expenses', 'invoices', 'salesInvoices', 'receivables', 'bank'] },
  { key: 'contracts', title: '合同', modules: ['contracts'] },
  // 已经挪到后台的：页面不在 ERP 里。8.0.18 在 ERP 导航里各留了一条跳转，8.0.19 去掉；这一组留着是为了「每个模块都有归属」，
  // 模块开关页（ERP 设置 → 模块开关）仍按它列出这三个
  { key: 'moved', title: '已挪到后台', modules: ['revenue', 'canteen', 'patrol'] },
];

/** 信息管理的地址（2026-12-09 需求 4）：页签写进地址，/erp/info 是 SKU 维护（2026-12-10 物料档案并进来），/erp/info/suppliers、departments */
export const INFO_PATH = '/erp/info';
/** 用料与扣料的地址（2026-12-13 从信息管理的页签拎成单独一项）：旧地址 /erp/info/usage、/inventory/usage 跳过来 */
export const USAGE_PATH = '/erp/usage';

/**
 * 物料档案的入口（店主 2026-12-09《ERP 供应链模块优化》需求 1，docs/ERP_SUPPLY_1209.md；2026-12-10 起是「SKU 维护」的物品资料）：采购商城原来的「物料主档」与库存的物料档案去重，
 * 只留物料档案一份；商城里指向物料的地方都到这里。需求 4 起物料档案在「信息管理」（旧地址 /inventory/master 跳过来）
 */
export const MATERIAL_ARCHIVE_PATH = INFO_PATH;
export const SUPPLIER_ARCHIVE_PATH = `${INFO_PATH}/suppliers`;
/**
 * 采购商城的 SKU 维护（上架、改价审核）：店主 2026-12-10 收进信息管理（docs/ERP_SUPPLY_1209.md 第 13 节），旧地址 /erp/shop/skus 跳过来；
 * 同天物料档案也并进「SKU 维护」（第 14 节），报价是里面的「供应商报价」一块
 */
export const SKU_ADMIN_PATH = `${INFO_PATH}?view=quotes`;

/** 「ERP 设置」的地址（8.0.18）：各模块的规则收在这一页的页签里（「模块开关」页签 2026-12-09 移除） */
export const ERP_SETTINGS_PATH = '/erp/settings';

/** 店主保存的模块开关（只存改过的；没存的按默认） */
export type ErpModuleSwitches = Partial<Record<ErpModuleKey, boolean>>;

export interface ErpModuleState {
  key: ErpModuleKey;
  label: string;
  group: ErpModuleDef['group'];
  description: string;
  /** 店主的开关 */
  switchedOn: boolean;
  /** 实际能不能用：开关打开、依赖的模块也都能用 */
  enabled: boolean;
  requires: ErpModuleKey[];
}

export interface ErpModulesInfo {
  modules: ErpModuleState[];
  updatedAt: string | null;
  updatedBy: string | null;
}

/** 按开关与依赖算出实际能用的模块（依赖只指向排在前面的模块，按注册顺序算一遍即可） */
export function effectiveErpModules(switches: ErpModuleSwitches): Set<ErpModuleKey> {
  const on = new Set<ErpModuleKey>();
  for (const key of ERP_MODULE_KEYS) {
    const def = ERP_MODULES[key];
    if ((switches[key] ?? def.defaultEnabled) && def.requires.every((r) => on.has(r))) on.add(key);
  }
  return on;
}

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}?`);

/** 这个接口属于哪个 ERP 模块（不属于 ERP 的返回 null） */
export function erpModuleOfApi(url: string): ErpModuleKey | null {
  return ERP_MODULE_KEYS.find((k) => ERP_MODULES[k].apis.some((p) => under(url, p))) ?? null;
}

/** 这个页面属于哪个 ERP 模块 */
export function erpModuleOfPage(path: string): ErpModuleKey | null {
  return ERP_MODULE_KEYS.find((k) => ERP_MODULES[k].pages.some((p) => under(path, p))) ?? null;
}

/** 能进 ERP 的权限（有其一即可）：任一模块的权限，或店主的模块设置 */
export const ERP_PERMISSIONS: readonly Permission[] = [...new Set<Permission>([...ERP_MODULE_KEYS.flatMap((k) => ERP_MODULES[k].perms), 'settings.manage'])];

/**
 * ERP 单据的「结果待确认」（v0.7.8）：页面提交前把操作编号和原请求存在本机，断网后按编号查回，
 * 或在服务端确认作废（原请求晚到也不会登记）后再重新填写。
 */
export const ERP_OP_TYPES = [
  'expense_claim',
  'petty_advance',
  'petty_settlement',
  'purchase_request',
  'ap_offset',
  'supplier_refund',
  'erp_import',
  'supplier_recon',
  'supplier_recon_void',
  // 后台「空间台账」的导入（v0.7.14）与模拟刷卡（v0.7.17）：不属于 ERP 模块，借用同一套「结果待确认」
  'board_release',
  'space_import',
  'location_report',
  // 手牌按规则批量添加（Codex 审查 PR #189：回复丢了重提不能再建一批）
  'hand_tag_generate',
  // 券与会员权益（v0.7.20）：新建券模板、发券规则，生成无记名券，发券给会员（Codex 复审 6c3765c：断网后刷新也要能查回、重提或作废）
  'coupon_template',
  'coupon_rule',
  'coupon_batch',
  // 批量发券（8.0.4 需求表 06）：圈一批会员发券，没收到结果时查回、原样重提或确认作废
  'coupon_campaign',
  // 生成礼品卡（8.1.40，Codex 审查 8a7023d）：回复丢了查回、原样重提或确认作废，不会多生成一批
  'gift_card_batch',
  'coupon_issue',
  // 硬件连接（v0.7.21）：登记设备、打印任务（断网后刷新也要能查回、重提或作废）
  'device_create',
  'device_job',
  // 出单机配置表导入（店主 2026-12-19，#874）：常常只更新、一台都不新建，编号没有设备可挂，另立一类
  'device_config',
  // 免清洁卡衣柜清洁状态刷新（店主 2026-12-31，迁移 1196）：单柜与本区批量刷新待打扫/已打扫
  'locker_clean',
  // 供应商付款、期初未付登记（v0.7.22）：原来只放在页面内存里，刷新就丢、服务端也不能作废
  'payment',
  'opening_payable',
  // 会员体系 v2（v0.7.23）：店主手动调整档阶（Codex 自动审查 43d53e9：超时、回复 500 后也要能查回、重提或作废）
  'grade_adjust',
  // 会员体系 v2 第二期（v0.7.24）：登记服务类权益的使用（数次数，重复登记会多占次数）
  'benefit_use',
  // 会员体系 v2 第三期（v0.7.25）：邀请体验、赠送会籍（占每月次数、QY-042 的次数，重复发起会被拒）
  'member_trial',
  // 会员体系收尾（v0.7.26）：退储值（动的是钱）、停用 / 启用、合并会员（重复提交会被拒）
  'member_refund',
  // 退储值审批（迁移 1131）：申请单的每一步、每日核对
  'refund_request',
  'refund_check',
  'member_status',
  'member_merge',
  // 收银台改版 ⑦（Codex #334 第 1 轮）：设 / 改消费密码（前台，密码不存本机）、取消消费密码（会员管理页）
  'member_pay_pin',
  'member_pay_pin_cancel',
  // 次卡（v0.7.28）：售卡、退卡（动的是钱）
  'count_card_sale',
  'count_card_refund',
  // 平台核销补录（v0.7.28）：补登记、平台打款登记
  'platform_redemption',
  'platform_settlement',
  // 业务单据打到小票机（v0.7.28）
  'doc_print',
  // 会员实体卡：发卡、补卡（v0.7.28）
  'member_card',
  // 审批中心（v0.7.30）：新建审批规则、设代理人（Codex 自动审查 2cfd28b：没收到结果时刷新、关掉对话框后也要能查回、重提或作废）
  'approval_rule',
  'approval_delegation',
  // 合同与法务审查（v0.7.31）：新建合同、变更单、用印申请
  'contract_create',
  'contract_change',
  'contract_seal',
  // 付款流（v0.7.32）：付款申请、合同付款、验收登记、质量问题登记、登记发票（按申请登记的供应商往来付款用上面的 payment）
  'payment_request',
  'contract_payout',
  'contract_acceptance',
  'contract_quality',
  'supplier_invoice',
  // 员工食堂第二期：柚子信箱的回信（Codex 自动审查 3bc51e6：没收到结果时关掉对话框、刷新以后也要能查回、重提或作废）
  'canteen_reply',
  // 8.0.1 采购组整改：集采导入（06）、赠品登记（09）
  'request_import',
  'gift_receipt',
  // 8.0.7 ERP P2：回款登记（动的是钱）、资产建卡
  'ar_collection',
  'asset_card',
  'asset_stocktake',
  // 8.0.9 安保巡场：新建场所
  'patrol_point',
  // 8.0.20 布草洗涤：送洗、收回、新增、报废单
  'linen_doc',
  // 成本卡系统第一批（迁移 880）：建卡、一键出单
  'cost_card',
  'cost_card_issue',
  'cost_card_void',
  // 成本卡按店主样稿重做（迁移 883）：新增原料、改采购价、删除原料；转交记录
  'cost_item',
  'cost_item_price',
  'cost_item_delete',
  'cost_card_send',
  // 成本卡第三次开发（迁移 886）：修改卡（原卡作废、改好的接替）、移除快捷成本卡
  'cost_card_revise',
  'cost_card_quick',
  // 成本卡导入的后台页面入口（迁移 888）：上传厨房的成本卡表导成原料与快捷成本卡
  'cost_card_import',
  // 8.0.21 开票申请（前台、财务申请；动的是给客人开的发票）
  'invoice_request',
  // 8.0.21 网银流水导入
  'bank_import',
  // 8.0.21 批量付款：生成一批
  'payment_batch',
  // 8.0.21 渠道订单导入（前台「预约 → 渠道订单」；Codex 审查 e64932b 后补，接进同一套「结果待确认」）
  'ota_import',
  'customer_note',
  'customer_binding_request',
  'customer_binding_review',
  'customer_credit_claim',
  'customer_credit_review',
  'customer_target',
  // 8.0.22 门店间调拨（迁移 155）
  'stock_transfer',
  // 8.1.1 UI 工作台：发布、回滚（迁移 164；编号记在 studio_versions.client_key）
  'studio_publish',
  // 备用金申用（8.1.42；原来 8.1.9 零采备用金的 pool_use）：占额度，断网后刷新也要能查回、重提或作废
  'petty_use',
  // 8.1.9 库管入库台账导入（一次进很多库存，断网后也要能查回、重提或作废）
  'receipt_import',
  // 8.1.20 出入库台账导入（入库、领料一次进很多单）
  'ledger_import',
  // 8.3.60 采购商城 SKU 批量导入（一次建很多条 SKU，可选同时提交审核）
  'mall_sku_import',
  // 8.1.9 签赠：新建签赠券类型、签赠发放
  'gift_type',
  'gift_issue',
  // 8.1.10 核库转领用：库管核库完成（开领料单）、部门答复替代提议
  'request_stock',
  // 8.1.15 会员建档（匿名卡没有手机号去重、实体卡同时收押金）、退卡退押金（动的是钱）
  'member_create',
  'member_card_return',
  'oa_staff_import',
  // OA-04 考勤设置：新建班次、打卡点、考勤组（一类：请求散列带着是哪一样）
  'oa_attendance_setup',
  // OA-05 排班保存（一批格子一个编号）
  'oa_schedule_save',
  // 员工办公 v1.1 第 2 批：排班发布、排班授权
  'oa_schedule_publish',
  'oa_schedule_grant',
  // OA-06 打卡
  'oa_punch',
  // OA-07 提交人脸录入
  'oa_face_enroll',
  // OA-07 人脸审核（通过、退回、停用）
  'oa_face_review',
  // 价目表录入（PR #160 审查）：导入草稿、整体回滚；编号记在 price_catalog_import_ops / price_catalog_set_ops
  'price_import',
  'price_rollback',
  // 价目表单条新增、修改、停用 / 启用：编号记在改动留痕上
  'price_entry',
  // 价目表切换生效、放弃草稿：编号记在 price_catalog_set_ops
  'price_set',
  // 价目表对接收银项目（第四批）：编号记在 price_catalog_link_ops
  'price_link',
  'oa_leave_type',
  'oa_leave_adjust',
  'oa_approval_submit',
  'oa_approval_act',
  // OA-14 建群
  'oa_im_group',
  // 员工办公 v1.1 第 5 批：公司公告（发布 / 撤回）
  'oa_announcement',
  // 采购商城 V1.1：主数据维护（供应商编辑 / 启停、物料编辑 / 启停、批量改分类）
  'shop_master',
  // 部门资产 A 线（迁移 1099）：物品分类的增改、导入、整批归类；新增与修改 SKU（自动编号，重提不能编出两个）
  'material_category',
  'material_save',
  // 旧货入库的临时入口、新建的并到已有物品（迁移 1090，docs/OLD_STOCK.md）
  'old_stock',
  'old_stock_out',
  'material_merge',
  // 8.1.51 商城试点（Codex 审查）：供应链 BP 记成交方案（按采购权限查回、作废）、提单人原单补资料重提（只能查回、作废自己的）
  'mall_quote',
  'mall_resubmit',
  // 8.2.6：补发物料、终止申购（docs/MALL_V826.md）
  'request_dispatch',
  'mall_terminate',
  // 接单 / 放回、选定 / 撤下方案（部门确认、BP 代记微信确认、BP 撤下）：只能查回、作废自己的
  'mall_quote_act',
  // 8.2.32：采购单行拒收后「要求补发」「按实收关闭」（docs/V8232_PROCUREMENT.md 第 7 节）
  'po_reject_followup',
  // WCP RD-04 新建部门（Codex 审查 4acb976 的 P1，迁移 772）
  'oa_org_dept_create',
  // WCP 组织架构调整层级（迁移 920）
  'oa_org_layout',
  // 人脸审核批量通过、批量退回（迁移 960）
  'oa_face_review_batch',
  // 8.2.46 业财法审批：发起（合同、付款、报销、出差、招待等）与处理（同意、退回、驳回），只能查回、作废自己的（迁移 782）
  'gf_create',
  'gf_act',
  'gf_advance',
  // 部门自己的东西（迁移 1083）：虚拟资产、部门退库，只能查回、作废自己的
  'virtual_asset',
  'dept_return',
  // 部门按位置盘点（迁移 1108）：只能查回、作废自己的
  'stock_count',
  // 申请后终止（迁移 1085），只能查回、作废自己的
  'request_stop',
  // 部门入库（迁移 1114），只能查回、作废自己的
  'dept_inbound',
  // 部门最低数量（只能查回、作废自己的）、库管直接下单（迁移 1120）
  'dept_minimum',
  'keeper_order',
  // 小仓的位置（迁移 1104），只能查回、作废自己的
  'dept_place',
  // 部门资产页上直接填的耗用、报损（迁移 1104），只能查回、作废自己的
  'inv_doc',
  // 部门的设备（迁移 1106），只能查回、作废自己的
  'dept_asset',
  // 入库价格差（迁移 1112），只能查回、作废自己的
  'receipt_price',
  // 申购留货（迁移 1117），只能查回、作废自己的
  'request_hold',
] as const;
export type ErpOpType = (typeof ERP_OP_TYPES)[number];
export const ERP_OP_LABELS: Record<ErpOpType, string> = {
  customer_note: '客户部服务记录',
  customer_binding_request: '客户维护绑定申请',
  customer_binding_review: '客户维护绑定审核',
  customer_credit_claim: '充值归属认领',
  customer_credit_review: '充值归属核验',
  customer_target: '客户部月目标',
  expense_claim: '费用报销',
  petty_advance: '备用金打款',
  petty_settlement: '备用金退回 / 补付',
  purchase_request: '部门需求单',
  ap_offset: '核销',
  supplier_refund: '供应商退款',
  erp_import: '批量导入',
  supplier_recon: '对账登记',
  supplier_recon_void: '撤销对账登记',
  board_release: '董事会经营报表',
  space_import: '空间台账导入',
  hand_tag_generate: '手牌批量添加',
  location_report: '模拟刷卡',
  coupon_template: '新建券模板',
  coupon_rule: '加发券规则',
  coupon_batch: '生成无记名券',
  coupon_campaign: '批量发券',
  gift_card_batch: '生成礼品卡',
  coupon_issue: '发券给会员',
  device_create: '登记设备',
  device_job: '测试打印',
  device_config: '出单机配置表导入',
  locker_clean: '衣柜清洁刷新',
  payment: '供应商付款',
  opening_payable: '期初未付登记',
  grade_adjust: '手动调整会员档阶',
  benefit_use: '登记权益使用',
  member_trial: '邀请体验 / 赠送会籍',
  member_refund: '退储值',
  refund_request: '退储值申请',
  refund_check: '退储值核对',
  member_status: '停用 / 启用会员',
  member_merge: '合并会员',
  member_pay_pin: '设 / 改消费密码',
  member_pay_pin_cancel: '取消消费密码',
  count_card_sale: '售次卡',
  count_card_refund: '退次卡',
  platform_redemption: '平台核销补登记',
  platform_settlement: '平台打款登记',
  doc_print: '打印单据',
  member_card: '发卡、补卡',
  approval_rule: '新建审批规则',
  approval_delegation: '设代理人',
  contract_create: '新建合同',
  contract_change: '新建变更单',
  contract_seal: '用印申请',
  payment_request: '付款申请',
  contract_payout: '合同付款',
  contract_acceptance: '验收登记',
  contract_quality: '质量问题登记',
  supplier_invoice: '登记发票',
  canteen_reply: '柚子信箱回信',
  request_import: '集采导入',
  gift_receipt: '赠品登记',
  ar_collection: '回款登记',
  asset_card: '资产建卡',
  asset_stocktake: '开始扫码盘点',
  virtual_asset: '虚拟资产登记与处理',
  dept_return: '部门退库',
  stock_count: '部门盘点',
  request_stop: '申购终止',
  dept_place: '小仓位置',
  inv_doc: '库存单据',
  dept_asset: '部门设备',
  receipt_price: '入库价格差',
  request_hold: '调整申购留货',
  dept_inbound: '部门入库',
  dept_minimum: '设部门最低数量',
  keeper_order: '库管下单',
  patrol_point: '新建巡场场所',
  linen_doc: '布草单据',
  cost_card: '建成本卡',
  cost_card_issue: '成本卡出单',
  cost_card_void: '删除成本卡',
  cost_item: '新增原料',
  cost_item_price: '原料换价',
  cost_item_delete: '删除原料',
  cost_card_send: '成本卡转交',
  cost_card_revise: '修改成本卡',
  cost_card_quick: '修改或移除快捷成本卡',
  cost_card_import: '导入成本卡表',
  invoice_request: '开票申请',
  bank_import: '网银流水导入',
  payment_batch: '批量付款',
  ota_import: '渠道订单导入',
  stock_transfer: '门店间调拨',
  studio_publish: '工作台发布 / 回滚',
  petty_use: '备用金申用',
  receipt_import: '库管入库台账导入',
  ledger_import: '出入库台账导入',
  mall_sku_import: '商城 SKU 批量导入',
  gift_type: '新建签赠券类型',
  gift_issue: '签赠发放',
  request_stock: '需求单核库 / 答复替代',
  member_create: '新建会员',
  member_card_return: '退卡退押金',
  oa_staff_import: '批量开通员工账号',
  oa_attendance_setup: '新建班次 / 打卡点 / 考勤组',
  oa_schedule_save: '保存排班',
  oa_schedule_publish: '发布排班',
  oa_schedule_grant: '排班授权',
  oa_punch: '打卡',
  oa_face_enroll: '提交人脸录入',
  oa_face_review: '人脸审核',
  price_import: '价目导入',
  price_rollback: '价目回滚',
  price_entry: '价目改动',
  price_set: '价目切换',
  price_link: '价目对接',
  oa_leave_type: '新建假种',
  oa_leave_adjust: '调整假期余额',
  oa_approval_submit: '提交审批',
  oa_approval_act: '处理审批',
  oa_im_group: '建群',
  oa_announcement: '公司公告',
  shop_master: '商城主数据维护',
  material_category: '物品分类',
  material_save: 'SKU 资料',
  old_stock: '旧货入库',
  old_stock_out: '旧货出库',
  material_merge: '物品合并',
  mall_quote: '商城需求记成交方案',
  mall_resubmit: '商城需求补资料重提',
  request_dispatch: '补发物料',
  mall_terminate: '终止申购',
  mall_quote_act: '商城需求接单 / 选定、撤下方案',
  po_reject_followup: '拒收后处理（要求补发 / 按实收关闭）',
  oa_org_dept_create: '新建部门',
  oa_org_layout: '调整组织架构层级',
  oa_face_review_batch: '批量人脸审核',
  gf_create: '业财法审批发起',
  gf_act: '业财法审批处理',
  gf_advance: '借款与备用金登记',
};
export interface ErpOpLookup {
  /** 已经登记成功：refId 是那张单据（退回 / 补付另给所在的打款） */
  found: boolean;
  /** 已在服务端确认作废，原请求不会再登记 */
  abandoned: boolean;
  refId?: number;
  advanceId?: number;
}

/** 营业数据（只读）：任选时段 */
export interface ErpRevenue {
  from: string;
  to: string;
  days: number;
  /** 净营业额 = 应收 − 优惠；结账客人、客单价、充值收款（与经营总览同一口径） */
  kpis: Pick<import('./reports').PeriodKpis, 'receivable' | 'discount' | 'coupon' | 'memberDiscount' | 'refund' | 'net' | 'guests' | 'checkouts' | 'perGuest' | 'rechargePaid' | 'memberRefund'>;
  trend: { date: string; net: number; guests: number; rechargePaid: number }[];
  byMethod: { method: import('./checkout').CheckoutMethod; amount: number }[];
  departments: import('./reports').DepartmentRevenue[];
  /** 已确认日结的营业日 */
  settlements: { date: string; closedAt: string; closedByName: string }[];
}
