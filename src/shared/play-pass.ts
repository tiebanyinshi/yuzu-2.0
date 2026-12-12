// 6 小时浴票 + 畅玩券（店主 2026-12-10，WQ1–WQ18，docs/PLAY_PASS.md）。前后端共用：规则、名称、页面上的说明与统计的形状。
//
//   · 畅玩券跟着门票（WQ4）：一张门票最多配一张，管这张票的时间。6 小时票一定含（套餐）；单独卖的「畅玩卷」那一行管它所在的那张票，
//     同样随门票结、买单时核算（店主 2026-12-11，WQ15）：那张票收一张，6 小时内走按套餐收的不另收；
//     一张票最多配一张，分几次买、落在同一张票里多出来的照价收（与一次挂好几份照价收的一样多）。
//   · 团队（店主 2026-12-11，WQ19、WQ20）：套餐清单每人配了「畅玩卷」的，从入场起那张票就有一张、玩不玩都收，分账时主手牌付；
//     没配的，自动收的畅玩券、随票娱乐费团员自己付（分账时从门票里拆出来，按套餐清单判）。
//   · 休闲娱乐的费用「随门票结」（WQ5）：结束使用时那几行记原价、同一笔里自动折成 0（自动折扣规则 play_pass）；
//     结账时每张票：有畅玩券的不收；没有、娱乐费（原价）不到券价的另记一行「随票娱乐费」；超过券价的自动收一张畅玩券（并进门票那一行）。
//   · 新生乐园（WQ6）：娱乐接待台录一张「新生乐园门票」（同样记原价、折成 0），录了的那张票一定收一张畅玩券，套餐含了的不重复收。
//   · 只有选了票种的客人才随门票结（WQ16）；规则关着、没设畅玩券项目（价目表里没有「畅玩卷」）时什么都不做，娱乐照价收。

/** 畅玩券规则（settings 的 play_pass_rules，按店分）：价钱只在价目表「畅玩卷」那一行管（WQ11） */
export interface PlayPassRules {
  /** 总开关（功能开关默认开；没设畅玩券项目时照样什么都不做） */
  enabled: boolean;
  /** 哪几类娱乐（业态）随门票结、有畅玩券免费；null = 休闲娱乐页上的全部 */
  freeTypes: string[] | null;
  /** 畅玩券是哪个收银项目；null = 价目表「畅玩卷」那一项（分类 ent.pass、名字带「畅玩」的第一个在用项目） */
  passItemId: number | null;
  /** 新生乐园门票是哪个收银项目；null = 还没设（娱乐接待台录不了） */
  parkItemId: number | null;
  /** 娱乐费超过券价自动换一张畅玩券（默认开） */
  autoSwap: boolean;
}

export const DEFAULT_PLAY_PASS_RULES: PlayPassRules = { enabled: true, freeTypes: null, passItemId: null, parkItemId: null, autoSwap: true };

/** 一张票上的畅玩券从哪来：6 小时套餐含的、单独买的、娱乐费超过券价自动换的、录了新生乐园门票收的、团队套餐清单里配的 */
export type PlayPassSource = 'package' | 'manual' | 'auto' | 'park' | 'team';

export const PLAY_PASS_SOURCE_LABELS: Record<PlayPassSource, string> = {
  package: '套餐含',
  manual: '单独买',
  auto: '娱乐费超过券价自动换',
  park: '去了新生乐园',
  team: '团队套餐含',
};

/** 门票那一行的名字后面：并进去的畅玩券 */
export const PLAY_PASS_SUFFIX = ' + 畅玩券';

/** 「随票娱乐费 · 网吧、PS5」（业态去重，最多 48 字） */
export const leisureExtraName = (types: readonly string[]) => `随票娱乐费 · ${[...new Set(types)].join('、') || '休闲娱乐'}`.slice(0, 48);

/** 页面、账单上写的规则（「畅玩券」页、休闲娱乐页「这一页的规矩」） */
export const PLAY_PASS_RULE_TEXTS: readonly string[] = [
  '一张手牌同时只开一个项目：开着一台设备时不能再开第二台，也不能录新生乐园门票，先结束那一台',
  '畅玩券跟着门票：一张门票最多一张，管这张票的时间（6 小时套餐管 6 小时，24 小时票加一张管 24 小时）；在店超过 24 小时另起的那一张另算',
  '娱乐费随门票结：开台记原价、自动折成 0，结账时这张票有畅玩券的不收；没有的，娱乐费不到券价照实收「随票娱乐费」，超过券价自动收一张畅玩券、娱乐费不收',
  '录了新生乐园门票的那张票一定收一张畅玩券，套餐含了的不重复收',
  '6 小时套餐超过 6 小时：换成 12 小时票，玩了娱乐的照上面算，没玩的不收畅玩券',
  '买 12 / 24 小时票、6 小时内走、玩了娱乐的：与套餐比，哪个便宜收哪个',
  '单独买的畅玩券也随门票结、买单时一起算：那张票收一张；6 小时内走按套餐收的，单独买的不另收；分几次买了好几张的，一张票只配一张、多的照价收（与一次买好几份一样）',
  '团队套餐每人配了畅玩券的：从入场起就有一张，玩不玩都收，由主手牌付；没配的，自动收的畅玩券和随票娱乐费团员自己付',
];

/** 「畅玩券」页的统计（一段营业日） */
export interface PlayPassStats {
  from: string;
  to: string;
  /** 按来源几张、多少钱（并进门票的按券价记；套餐含的按券价折算，单独买的按实收那一行） */
  sources: { source: PlayPassSource; count: number; amount: number }[];
  /** 随门票结的娱乐（记原价、折成 0 的那几行，分），按业态；其中没有畅玩券、不到券价的另收了随票娱乐费 */
  leisure: { businessType: string; amount: number; count: number }[];
  /** 随票娱乐费：几笔、多少钱 */
  leisureExtra: { count: number; amount: number };
  /** 新生乐园门票：几张 */
  parkTickets: number;
}

/** 「畅玩券」页：规则、畅玩券与新生乐园门票项目、哪几类娱乐 */
export interface PlayPassView {
  rules: PlayPassRules;
  /** 现在按哪一项当畅玩券（没有为 null：规则不生效，页面写「还没配置」） */
  passItem: { id: number; name: string; price: number } | null;
  parkItem: { id: number; name: string; price: number } | null;
  /** 休闲娱乐页上的业态（可勾的） */
  leisureTypes: string[];
  /** 可选当畅玩券、新生乐园门票的项目（娱乐类的在用项目） */
  items: { id: number; name: string; price: number; category: string }[];
  /** 规则生效：开着、有畅玩券项目且价大于 0 */
  active: boolean;
}

/**
 * 团队分账（店主 2026-12-11，WQ19、WQ20）：门票那一行（并进了几张畅玩券，WQ8）拆成门票一笔 + 每张畅玩券一笔。
 * 门票打过折的（net 是折后、gross 是折前）按金额比例分摊：先乘后除、向下取整，尾差落在门票那一笔；几笔加起来正好是 net，都不是负数
 */
export function splitPassFromTicket(net: number, gross: number, passes: readonly number[]): { ticket: number; passes: number[] } {
  const parts = passes.map((g) => (gross > 0 && net > 0 ? Math.floor((g * net) / gross) : 0));
  return { ticket: net - parts.reduce((n, x) => n + x, 0), passes: parts };
}
