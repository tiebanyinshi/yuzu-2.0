/**
 * 前端线第三波：桌台新版的桌格子、分区标题与右栏几块（只管显示；动作都在 TableDeskPage 里，按钮等于按对应的键）。
 * 右栏常驻：「刚刚」、选中这桌（菜的出品状态，↑↓ 选菜）、要常看的（待催、待清台、维修过期、待审批）、这一页的规矩（照 demo，不弹窗）。
 */
import type { ReactNode } from 'react';
import { formatYuan } from '@shared/money';
import { cn, formatDateTime } from '../../lib/utils';
import { Money } from '../../components/Money';
import { Kbd } from '../../components/ui';
import {
  BUFFET_MODE_TEXT,
  guestOf,
  LINE_TONE_TEXT,
  mainTagOf,
  minutesLabel,
  PAY_MODE_TEXT,
  payModeOf,
  TILE_META,
  waitedMinutes,
  type LineTone,
  type Tile,
  type TileState,
  type ZoneStats,
} from './tableDeskModel';

const box = 'rounded-[14px] border border-line bg-card px-4 py-3';
/** 矮屏（1280×720 这种）把长句藏起来，给菜的明细留地方 */
const TALL_ONLY = '[@media(max-height:820px)]:hidden';

/** 「暂未开放」的小章（demo 里标「要主线补」的入口） */
export function Soon({ children = '暂未开放' }: { children?: ReactNode }) {
  return <span className="ml-1 inline-flex h-5 items-center rounded-full bg-paper-3 px-1.5 text-[12px] font-semibold whitespace-nowrap text-ink-3">{children}</span>;
}

/** 一张桌：桌号、状态、手牌或结账方式、待催几分钟 / 待上几份 / 消费、几位、开台多久 */
export function TableTile({
  t,
  st,
  now,
  mainName,
  subCount,
  selected,
  just,
  dirtyAlert,
  onPick,
}: {
  t: Tile;
  st: TileState;
  now: number;
  mainName: string | null;
  subCount: number;
  selected: boolean;
  just: boolean;
  dirtyAlert: number;
  onPick: () => void;
}) {
  const s = t.session;
  const m = TILE_META[st];
  const tag = mainTagOf(s?.guestLabel);
  let line1 = '';
  let line2 = '';
  let late = false;
  if (s) {
    const who = tag ? `手牌 ${tag}` : s.memberName || s.guestLabel ? guestOf(s) : '';
    const buffet = s.kind === 'buffet';
    line1 = [buffet ? '自助' : payModeOf(t.area) === 'bill' ? '桌台结账' : '', who, subCount ? `并着 ${subCount} 桌` : ''].filter(Boolean).join(' · ') || '散客';
    const w = waitedMinutes(t, now);
    if (mainName) line2 = `并入 ${mainName}，在那边结账`;
    else if (st === 'late') {
      late = true;
      line2 = `待催 ${w} 分钟 · 待上 ${s.pendingDishes}`;
    } else if (s.lineCount === 0) line2 = '回车加菜';
    // 自助桌的菜不收钱：不写消费，上齐了提示吃完清台
    else if (buffet) line2 = s.pendingDishes ? `待上 ${s.pendingDishes}` : '上齐了 · 吃完 F9 清台';
    else line2 = s.pendingDishes ? `待上 ${s.pendingDishes} · ${formatYuan(s.amount)}` : `上齐了 · ${formatYuan(s.amount)}`;
  } else if (t.state === 'maintenance') {
    line1 = t.maintenanceReason ?? '没写原因';
    const over = t.maintenanceUntil ? new Date(t.maintenanceUntil).getTime() < now : false;
    line2 = t.maintenanceUntil ? `预计 ${formatDateTime(t.maintenanceUntil)}${over ? ' · 已过时间' : ''}` : '';
    late = over;
  } else if (t.state === 'dirty') {
    const mins = t.stateSince ? Math.max(0, Math.floor((now - new Date(t.stateSince).getTime()) / 60_000)) : null;
    line1 = '已结账，还没收拾';
    line2 = mins !== null ? `${minutesLabel(mins)}${mins >= dirtyAlert ? '（久了）' : ''} · 按 F9 清台` : '按 F9 清台';
    late = mins !== null && mins >= dirtyAlert;
  } else line1 = `${t.seats} 座`;
  const openMin = s ? Math.max(0, Math.floor((now - new Date(s.openedAt).getTime()) / 60_000)) : null;
  return (
    <button
      type="button"
      onClick={onPick}
      data-testid={`tables-tile-${t.name}`}
      data-state={st}
      data-selected={selected ? 'true' : undefined}
      aria-label={`${t.name} ${m.label}`}
      className={cn('tap relative flex min-h-[104px] w-full flex-col rounded-xl border px-3 py-2 text-left transition-colors', m.card, selected && 'ring-2 ring-ink ring-offset-1')}
    >
      <span className="flex w-full items-center gap-2">
        <b className="num min-w-0 flex-1 truncate text-[18px] leading-tight">{t.name}</b>
        {just && <span className="rounded-full bg-yuzu px-1.5 text-[12px] font-bold text-ink">刚刚</span>}
        <span className={cn('shrink-0 text-[13px] font-bold', m.text)}>{m.label}</span>
      </span>
      <span className="mt-0.5 w-full truncate text-[12.5px] text-ink-2">{line1}</span>
      {line2 && <span className={cn('w-full truncate text-[12.5px] font-semibold', late ? 'text-clay' : 'text-ink')}>{line2}</span>}
      <span className="mt-auto flex w-full items-center justify-between pt-1 text-[12px] text-ink-3">
        <span className="num">
          {s ? s.guests : 0}/{t.seats} 位{(t.shared?.length ?? 0) > 0 && ` · 拼台 +${t.shared!.length}`}
          {!t.active && ' · 已停用'}
        </span>
        {openMin !== null && <span className="num">{openMin} 分钟</span>}
      </span>
    </button>
  );
}

/** 分区标题：几桌在用、几人、待上几份、消费，空闲、待清台、维修各几桌（8.3.25 照旧版分区卡片），以及这一区怎么结账 */
export function ZoneHead({ label, area, stats, buffet = false }: { label: string; area: string; stats: ZoneStats; /** 自助餐区（餐厅第 3 批） */ buffet?: boolean }) {
  return (
    <h3 className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[14px] font-bold" data-testid={`tables-zone-head-${label}`}>
      {label}
      <span className="text-[12.5px] font-normal text-ink-2">
        {[
          stats.busy ? `${stats.busy} 桌在用 · ${stats.guests} 人 · 待上 ${stats.pending} 份 · 消费 ${formatYuan(stats.amount)}` : '',
          stats.free ? `空闲 ${stats.free}` : '',
          stats.dirty ? `待清台 ${stats.dirty}` : '',
          stats.fix ? `维修 ${stats.fix}` : '',
        ]
          .filter(Boolean)
          .join(' · ') || '都空着'}{' '}
        · {buffet ? BUFFET_MODE_TEXT : PAY_MODE_TEXT[payModeOf(area)]}
      </span>
    </h3>
  );
}

/** 六种状态的色点与数量 */
export function Legend({ counts, warnMinutes }: { counts: Record<TileState, number>; warnMinutes: number }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-ink-2" data-testid="tables-legend">
      {(Object.keys(TILE_META) as TileState[]).map((k) => (
        <span key={k} className="flex items-center gap-1">
          <span className={cn('size-2.5 rounded-full', TILE_META[k].dot)} aria-hidden />
          {k === 'dirty' ? '已去结账 / 待清台' : TILE_META[k].label}
          <b className="num text-ink">{counts[k]}</b>
        </span>
      ))}
      <span>待催：下单 {warnMinutes} 分钟没出餐（餐厅、水吧共用）</span>
      <span>
        已去结账（客人在收银台结了账，桌子自动变）
        <Soon />
      </span>
    </div>
  );
}

export type Recent = { title: string; body?: string; tableId: number | null; name: string | null; tone: 'ok' | 'warn' | 'error'; at: number };

/** 「刚刚」：一直留着，写上一次操作的结果（再列前面几条）；点它选中刚动过的那桌 */
export function RecentBox({ list, onGo }: { list: Recent[]; onGo: (r: Recent) => void }) {
  const r = list[0];
  if (!r) {
    return (
      <div className={box} data-testid="tables-recent">
        <h2 className="text-[13px] font-bold">刚刚</h2>
        <p className="mt-0.5 text-[12.5px] text-ink-3">还没有。开台、加菜、划菜、退菜、清台……做完这里写清做了什么。</p>
      </div>
    );
  }
  return (
    <div className={cn('rounded-[14px] border px-4 py-2.5', r.tone === 'error' ? 'border-clay bg-clay-soft' : 'border-yuzu bg-yuzu-soft/40')} data-testid="tables-recent">
      <button type="button" onClick={() => onGo(r)} className="tap relative block w-full text-left">
        <span className={cn('text-[12px] font-semibold', r.tone === 'error' ? 'text-clay' : 'text-yuzu-deep')}>刚刚</span>
        <span className="mt-0.5 block text-[13.5px] font-bold text-ink">{r.title}</span>
        {r.body && <span className="mt-0.5 block text-[12.5px] text-ink-2">{r.body}</span>}
        {r.name && <span className="mt-1 block text-[12px] font-semibold text-yuzu-deep">点这里选中 {r.name}</span>}
      </button>
      {list.length > 1 && (
        <ul className={cn('mt-1.5 grid gap-0.5 border-t border-dashed border-line pt-1.5 text-[12px] text-ink-3', TALL_ONLY)}>
          {list.slice(1, 4).map((x) => (
            <li key={x.at + x.title} className="truncate">
              {x.title}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface DetailLine {
  id: number;
  name: string;
  quantity: number;
  amount: number;
  sub: string;
  state: { text: string; tone: LineTone };
  voided: boolean;
  gift: boolean;
}

/** 选中这桌：桌号、状态、金额、几位、开台多久、手牌或结账方式；菜的明细（↑↓ 选菜）；一排动作键 */
export function DetailBox({
  title,
  amount,
  info,
  note,
  lines,
  cur,
  onLine,
  acts,
  empty,
  children,
}: {
  title: string;
  amount: number | null;
  info: string;
  note?: ReactNode;
  lines: DetailLine[] | null;
  cur: number;
  onLine: (i: number) => void;
  acts: { key: string; label?: string; name: string; on: boolean; why?: string }[];
  empty?: string;
  children?: ReactNode;
}) {
  return (
    <div className={cn(box, 'flex flex-col')} data-testid="tables-detail">
      <h2 className="text-[13px] font-bold">选中这桌</h2>
      <div className="mt-1 flex items-baseline gap-2">
        <b className="min-w-0 flex-1 text-[17px]">{title}</b>
        {amount !== null && <Money cents={amount} size="key" />}
      </div>
      <p className="text-[12.5px] text-ink-2" data-testid="tables-detail-info">
        {info}
      </p>
      {note}
      {/* grid-cols-1（一列 minmax(0, 1fr)）：长菜名截断，不把右栏撑宽（商米 V3 上原来横向溢出，8.3.25 三台目标设备核出来的） */}
      {lines && (
        <div className="mt-2 grid max-h-[40vh] min-h-0 grid-cols-1 gap-1 overflow-y-auto lg:max-h-none" role="listbox" aria-label="这一桌的菜" data-testid="tables-lines">
          {lines.length === 0 && <p className="px-1 py-2 text-[12.5px] text-ink-3">{empty ?? '还没点菜，按回车加菜。'}</p>}
          {lines.map((l, i) => (
            <button
              key={l.id}
              type="button"
              role="option"
              aria-selected={i === cur}
              onClick={() => onLine(i)}
              data-testid={`tables-line-${l.name}`}
              className={cn(
                'tap relative flex w-full items-center gap-2 rounded-[10px] border px-2.5 py-1.5 text-left',
                i === cur ? 'border-yuzu bg-yuzu-soft/40' : 'border-transparent',
                l.voided && 'opacity-60',
              )}
            >
              <span className="min-w-0 flex-1">
                <span className={cn('block truncate text-[13.5px] font-semibold', l.voided && !l.gift && 'line-through')}>
                  {l.name} <span className="num text-ink-3">×{l.quantity}</span>
                </span>
                {l.sub && <span className="block truncate text-[12px] text-ink-3">{l.sub}</span>}
              </span>
              <span className={cn('shrink-0 text-[12.5px] font-semibold', LINE_TONE_TEXT[l.state.tone])}>{l.state.text}</span>
              <span className="num w-16 shrink-0 text-right text-[13px] font-bold">{l.gift ? '赠' : formatYuan(l.amount)}</span>
            </button>
          ))}
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-1.5" data-testid="tables-acts">
        {acts.map((a) => (
          <button
            key={a.key}
            type="button"
            title={a.on ? undefined : a.why}
            onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: a.key, bubbles: true }))}
            className={cn(
              'tap relative flex h-8 items-center gap-1.5 rounded-full border border-line bg-paper-2 px-2.5 text-[12.5px] font-semibold',
              a.on ? 'text-ink-2 hover:border-line-strong' : 'text-ink-4',
            )}
          >
            <Kbd>{a.label ?? a.key}</Kbd> {a.name}
          </button>
        ))}
      </div>
      {children}
    </div>
  );
}

export interface WatchItem {
  tableId: number;
  text: string;
  side: string;
  late: boolean;
}
/** 要常看的：待催、已去结账 / 待清台（久了标红）、维修过了预计时间、待审批（暂未开放）；点一条选中那桌 */
export function WatchBox({ late, dirty, overdue, onGo }: { late: WatchItem[]; dirty: WatchItem[]; overdue: WatchItem[]; onGo: (tableId: number) => void }) {
  const list = (items: WatchItem[], testId: string) =>
    items.length ? (
      <ul className="grid grid-cols-1 gap-0.5" data-testid={testId}>
        {items.map((x) => (
          <li key={x.tableId + x.text} className="flex items-baseline gap-2 text-[12.5px]">
            <button type="button" onClick={() => onGo(x.tableId)} className="tap relative min-w-0 flex-1 truncate text-left font-semibold hover:underline">
              {x.text}
            </button>
            <span className={cn('shrink-0', x.late ? 'font-semibold text-clay' : 'text-ink-3')}>{x.side}</span>
          </li>
        ))}
      </ul>
    ) : (
      <p className="text-[12.5px] text-ink-3">没有</p>
    );
  return (
    <div className={box} data-testid="tables-watch">
      <h2 className="text-[13px] font-bold">要常看的</h2>
      <h3 className="mt-1 text-[12px] font-semibold text-ink-3">待催</h3>
      {list(late, 'tables-watch-late')}
      <h3 className="mt-1 text-[12px] font-semibold text-ink-3">已去结账 / 待清台</h3>
      {list(dirty, 'tables-watch-dirty')}
      {overdue.length > 0 && (
        <>
          <h3 className="mt-1 text-[12px] font-semibold text-ink-3">维修过了预计时间</h3>
          {list(overdue, 'tables-watch-overdue')}
        </>
      )}
      <h3 className="mt-1 text-[12px] font-semibold text-ink-3">
        待审批（退菜、赠送）
        <Soon />
      </h3>
    </div>
  );
}

const RULES = [
  '敲桌号回车：空桌就开台，在用的桌就选中；感应手牌（或敲牌号）找它当主牌的那桌。',
  '开台：散桌、景观包厢三步（桌号 → 人数，回车按座位数 → 感应主牌）；别的区两步（桌号 → 人数）。不问称呼、会员，要登记在 F5 第三步。挂手牌、收银台一起结暂未开放：主牌先记在称呼里，账照旧记在桌上、在这里结。',
  '一张手牌不能在两张桌当主牌；没有在店客人的手牌不能挂。',
  '回车加菜：跳到新版点单页，带着这一桌；能点哪些出品口照点单页（你的岗位不能下的菜在那边灰掉）。',
  'F2 起菜：这一桌（含并进来的桌）等叫的菜一起起。F3 催菜：催选中的这道。F4 划菜：厨房出餐以后才能划，几份的问上了几份，一次输完。',
  'Del 退菜：照柚子选责任岗位、写原因；不超过小额上限直接退，超过的经理当场授权（经理输自己的账号密码）。按出品状态分（没出品直接撤、水吧制作中撤单）、只退其中几份、提交审批、退菜单暂未开放。没有那个出品口退菜权限的退不了。',
  'F5 人数备注：人数 → 桌台备注（暂未开放）→ 称呼、会员（只对桌台结账的桌）。F6 转台：只能转到空闲桌、结账方式要一样，原因必填（数字键选）。F7 并台：一组最多 10 桌，结账时在主台一起结。',
  'F8 更多：结账、合并结账（敲另外几桌的桌号，一张结账单）、赠送选中的这道、这道菜的标记（等叫 / 起菜、加急、打包、整单等叫）、拆台、撤台（还没点菜时，原因必填）、转挂账、拼台、换到同桌另一张单、看小票、设为维修（原因、预计恢复时间都必填）、恢复使用、桌台历史；待清台的桌有返台补低消、结账单（补打、反结账）。没选桌时按 F8 看挂账中的单、结账记录。',
  '结账：每桌写服务费、房费、低消；低消不够的选「补足低消」一起收，或转挂账；收款可以人民币现金、POS机、会员储值、用券（会员的券或敲券码，一单 1 张，余下的再选）；没点菜、菜都退了的能结 ¥0。组合收款、优惠、免单、扫码打开柚子的结账面板。补打结账单、反结账在页头「结账记录」。',
  '挂账中（右栏）：转了挂账的单桌台已经空出来，只能结账、退菜、催菜、划菜、改标记；低消没够的可以返台补低消（要「返台」权限）。待清台的桌刚补了低消结账的，返台同时反结账那张结账单（还要「反结账」权限）。',
  'F9 清台：结了账的桌（待清台）收拾好清台。挂手牌的桌不等结账直接清暂未开放。',
  '自助桌（后台「电子菜单 → 自助餐」勾的自助餐区开的台，格子上写「自助」）：只能点餐厅的菜、自动不收钱，平板上只填桌号就能点；不结账、不并台、不转挂账，转台只能转到自助餐区的空桌。吃完按 F9 清台，桌子直接空出来；还有没上的菜会先问：按 Esc 先去上菜，或写原因全部退掉（厨房出退菜单）再清台。',
  '读卡器刷卡等于敲了这个牌号，光标在不在输入框里都认；开台问主牌时刷卡就填进去；同一次开台再刷这一张只提示「本次已刷」；问人数、桌号、原因时刷卡不读。卡没绑手牌的到后台「手牌与前台 → 手牌池」绑定，这一次先手输牌号。',
  '开台、清台、维修、恢复、并台、拆台、结账、返台带操作编号：网络断了没收到结果的，右下「结果待确认」查回、按原内容重提或确认作废，处理完之前不能做别的写操作；顶上提醒的「去处理」也回到这里。',
];

/** 这一页的规矩：收起来，点开看 */
export function RulesBox() {
  return (
    <details className={box} data-testid="tables-rules">
      <summary className="cursor-pointer text-[13px] font-bold">
        这一页的规矩 <span className="font-normal text-ink-3">{RULES.length} 条，点开看</span>
      </summary>
      <ol className="mt-1.5 grid list-decimal gap-1 pl-5 text-[12.5px] text-ink-2">
        {RULES.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ol>
    </details>
  );
}
