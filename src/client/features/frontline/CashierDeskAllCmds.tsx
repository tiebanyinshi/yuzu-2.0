/**
 * 收银台「全部功能」（店主 2026-12-13「改到小学生用着都不会出错、也不会找不到」，收银改版第一批 CX84，docs/CASHIER_REVAMP.md 第 14.2 节）：
 * 原来「更多 39」一排平铺、没有分类也没有说明，团员先走藏在里面叫「本人买单（团队先离场）」找不到。
 * 改成按要做的事分 8 组，每个写一句干什么；顶上敲字找（名字、说明、旧叫法、拼音首字母都认），回车做第一个。F 键照旧。
 * XD8（店主 2026-12-20「把用不到的指令去掉」）：重复的并成一条——打单和锁账 4 条并成「打单」「解锁」，备注 2 条并成 1 条，
 * 外出清单和外出记录并成 1 条，全组离场、全部不管只留左栏按钮和 Ctrl+A。
 */
import { useEffect, useRef, useState } from 'react';
import { normalizeQuery } from '@shared/pinyin-initials';
import { Kbd } from '../../components/ui';
import { cmdHit, type Cmd } from './cashierDeskModel';
import { autoFocusField } from '../../lib/keysMode';

/** 分组：每个命令只在一组里（tests/cashier-go-label-unit.test.ts 核对 CMDS 一个不漏、不重） */
export const CMD_GROUPS: readonly { title: string; ids: readonly string[] }[] = [
  { title: '客人要走', ids: ['checkout', 'leave', 'stay', 'proxy', 'single'] },
  { title: '改账', ids: ['discount', 'reduce', 'comp', 'price', 'round', 'void', 'move', 'ticket'] },
  { title: '会员和券', ids: ['member', 'coupon', 'benefit', 'gift'] },
  { title: '加东西', ids: ['order', 'add'] },
  { title: '手牌', ids: ['swap', 'merge', 'remove', 'away', 'awayList', 'overtime', 'note', 'care', 'complain'] },
  { title: '押金和预付', ids: ['deposit', 'prepay', 'refund'] },
  { title: '打单和锁账', ids: ['print', 'unlock'] },
  { title: '查和其他', ids: ['history', 'records', 'undo', 'find', 'tables', 'risk', 'trial', 'checks', 'backfill', 'handover', 'layout', 'keys'] },
];

/** 按钮下面那句小字：做什么、对谁 */
export const CMD_HINTS: Readonly<Record<string, string>> = {
  checkout: '左边勾上的人结账走（右下角大按钮）',
  leave: '只付自己的，挂主的记到主手牌；牌收回可再发',
  stay: '现在付清，人还在店里玩',
  proxy: '这张牌的账让另一张牌付',
  single: '同一组里只结开着的这张',
  discount: '给选中的那一项或整单打折',
  reduce: '整单少收一点，要写原因',
  comp: '选中的那一项不要钱',
  price: '改选中那一项的价',
  round: '去掉零头',
  void: '选中的那一项点错了、没上，退掉',
  move: '选中的那一项记到另一张牌上',
  ticket: '换一种门票',
  member: '刷会员卡或扫码，用会员价',
  coupon: '美团、抖音这些平台的券',
  benefit: '会员的免费次数、礼包',
  gift: '经理签字送的',
  order: '要后厨现做、进钟房的：菜出厨房单，按摩进钟房等上钟',
  add: '客人已经吃完、做完的：只记账，不出单',
  backfill: '断网、停电以后照手写单补进系统，按纸上的时间入账',
  swap: '换一张手牌，账跟着走',
  merge: '别组的牌加进这次一起结',
  remove: '这张牌从同行里分出去',
  away: '客人出去一下：勾上的牌押在前台、收预付，回来再按 F2',
  awayList: '谁出去了、几点回来（左栏）；里面点「外出记录」看以前的、能导出',
  overtime: '这张牌这次不再提醒超时',
  note: '给这张牌记一句；记错的也在这里撤掉',
  care: '重要客人，提醒大家',
  complain: '记一条客人投诉',
  deposit: '先押一笔，走时退',
  prepay: '人还在，先收一部分钱，走时抵',
  refund: '退给客人；退预付要经理同意',
  print: '打给客人核对：回车打完把账锁住，也能选只打不锁、只锁不打',
  unlock: '要改账先解锁',
  history: '以前结过的账单',
  records: '结过的单：查、退款',
  undo: '这张牌谁做了什么',
  find: '按名字、手机号找在店客人',
  tables: '散桌、包厢、水吧的餐费在桌台收；直接敲桌号回车也能到那张桌',
  risk: '满 24 小时、挂账多、上报、未结离店的客人',
  trial: '先算一算多少钱（只看不改）',
  checks: '核对前台的账（只看不改）',
  handover: '收工交班',
  layout: '选下面常驻哪几个按钮',
  keys: '所有键盘快捷键',
};

/** 敲的字配不配：名字、旧叫法、拼音首字母、键（同「/」命令），或说明里有 */
export function allCmdHit(c: Cmd, raw: string): boolean {
  const t = raw.trim();
  if (!t) return true;
  return cmdHit(c, t, normalizeQuery(t)) || (CMD_HINTS[c.id] ?? '').includes(t);
}

export function CashierDeskAllCmds({
  cmds,
  runCmd,
  close,
  barEdit,
  pinned,
  savePinned,
}: {
  cmds: readonly Cmd[];
  runCmd: (id: string) => void;
  close: () => void;
  barEdit: boolean;
  pinned: readonly string[];
  savePinned: (next: string[]) => void;
}) {
  const [q, setQ] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => autoFocusField(ref.current), []);
  const run = (id: string) => {
    if (id !== 'layout') close();
    runCmd(id);
  };
  const groups = CMD_GROUPS.map((g) => ({ title: g.title, cmds: g.ids.map((id) => cmds.find((c) => c.id === id)).filter((c): c is Cmd => !!c && allCmdHit(c, q)) })).filter((g) => g.cmds.length);
  const first = groups[0]?.cmds[0];
  return (
    <div
      className="absolute right-0 bottom-full left-0 z-30 mb-2 flex max-h-[min(72vh,600px)] flex-col overflow-hidden rounded-[18px] border border-pine bg-card shadow-lift"
      role="region"
      aria-label="全部功能"
      data-testid="cmd-more-list"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        <span className="text-[16px] font-bold">全部功能</span>
        <input
          ref={ref}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && first) {
              e.preventDefault();
              run(first.id);
            }
          }}
          placeholder="敲字找，例如：先走、押金、退；回车做第一个"
          aria-label="找功能"
          autoComplete="off"
          className="h-10 min-w-[200px] flex-1 rounded-[10px] border border-line-strong bg-paper px-3 text-[15px] outline-none focus:border-pine"
          data-testid="cmd-all-q"
        />
        <button type="button" onClick={close} className="h-10 rounded-[10px] bg-paper-2 px-3 text-[13px] font-semibold text-ink-2">
          关上 <Kbd>Esc</Kbd>
        </button>
      </div>
      <div className="grid flex-1 grid-cols-1 content-start gap-3 overflow-auto px-4 py-3 sm:grid-cols-2 lg:grid-cols-4">
        {groups.length ? (
          groups.map((g) => (
            <div key={g.title} data-testid={`cmd-group-${g.title}`}>
              <p className="mb-1.5 text-[13px] font-bold text-pine">{g.title}</p>
              <div className="space-y-1.5">
                {g.cmds.map((c) => (
                  <div key={c.id} className="flex items-stretch gap-1">
                    <button
                      type="button"
                      onClick={() => run(c.id)}
                      className="min-h-11 min-w-0 flex-1 rounded-[10px] border border-line bg-paper px-2.5 py-1.5 text-left hover:border-pine"
                      data-testid={`cmd-all-${c.id}`}
                    >
                      <span className="flex items-center gap-1.5 text-[13.5px] font-semibold text-ink">
                        {c.name}
                        {c.key && <Kbd className="ml-auto">{c.key}</Kbd>}
                      </span>
                      <span className="block text-[12px] leading-snug text-ink-3">{CMD_HINTS[c.id]}</span>
                      {c.id === 'leave' && <span className="block text-[12px] text-ink-3">原来叫「本人买单（团队先离场）」</span>}
                    </button>
                    {barEdit && (
                      <button
                        type="button"
                        onClick={() => savePinned(pinned.includes(c.id) ? pinned.filter((x) => x !== c.id) : [...pinned, c.id])}
                        className="shrink-0 px-1 text-[12px] font-semibold text-pine"
                      >
                        {pinned.includes(c.id) ? '收起' : '放到外面'}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))
        ) : (
          <p className="col-span-full py-6 text-center text-[14px] text-ink-3">没找到「{q}」。换个字试试，比如「退」「券」「牌」</p>
        )}
      </div>
    </div>
  );
}
