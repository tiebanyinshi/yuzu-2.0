/**
 * 前端线第三波：平板点餐与上菜新版的「每桌还差几道」表格与右栏几块（只管显示；动作都在 TabletDeskPage 里，按钮等于按对应的键）。
 * 右栏常驻：「刚刚」、通知、卡住了（领班看）、选中这一桌（照 demo，不弹窗）。
 */
import type { ReactNode } from 'react';
import type { KitchenItem } from '@shared/dining';
import { cn, formatTime } from '../../lib/utils';
import { Badge, Kbd } from '../../components/ui';
import { SERVE_LIMIT_MIN, sortForDetail, stepText, stuckOf, waitedOf, type DeskRow, type Stuck } from './tabletDeskModel';

const box = 'rounded-[14px] border border-line bg-card px-4 py-3';
const press = (key: string) => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

const DOT: Record<DeskRow['tone'], string> = { bad: 'bg-clay', warn: 'bg-yuzu-deep', busy: 'bg-lake', ok: 'bg-pine' };

/**
 * 表头与行用同一套列宽，按左边这一块有多宽排（容器查询，外层是 @container）：
 * 宽的（≥ 672px）七列一张表；中等的（≥ 448px，平板横屏、矮屏电脑）四列：桌、还差（带等叫几道）、已出餐待上、提醒；窄的（手机）每行叠成两三行
 */
const FULL = '@2xl:grid-cols-[minmax(104px,1.4fr)_minmax(56px,0.7fr)_40px_minmax(64px,0.8fr)_minmax(64px,0.8fr)_minmax(96px,1.3fr)_minmax(120px,1.8fr)]';
const MID = '@md:grid-cols-[minmax(96px,1.2fr)_minmax(84px,0.9fr)_minmax(96px,1.2fr)_minmax(110px,1.6fr)]';
const WIDE_ONLY = 'hidden @2xl:inline';

/** 一行「平板单」那一列：等叫几道（平板单待确认要主线补：需求方 2 B，开了点单密码时服务员在平板上输） */
const padText = (r: DeskRow) => (r.hold.length ? `${r.hold.length} 道等叫` : '—');
const readyText = (r: DeskRow) => (r.ready.length ? `${r.ready.length} 道：${r.ready.map((k) => k.name).join('、')}` : '—');

/** 提醒那一列：卡住的最久那一道，没有就写结账离店、整单备注 */
function alertOf(r: DeskRow): ReactNode {
  if (r.stuck.length)
    return (
      <span className="block truncate font-semibold text-clay">
        {r.stuck[0]!.item.name} {r.stuck[0]!.text}
        {r.stuck.length > 1 ? ` 等 ${r.stuck.length} 道` : ''}
      </span>
    );
  if (r.closedTags.length) return <span className="block truncate font-semibold text-yuzu-deep">手牌 {r.closedTags.join('、')} 已结账离店</span>;
  if (r.notes.length) return <span className="block truncate text-ink-3">备注：{r.notes.join('；')}</span>;
  return <span className="text-ink-4">—</span>;
}

export function BoardHead() {
  return (
    <div className={cn('hidden border-b border-line px-4 py-2 text-[12.5px] font-semibold text-ink-3 @md:grid @md:items-center @md:gap-x-3', MID, FULL)} data-testid="tablet-thead">
      <span>桌</span>
      <span className={WIDE_ONLY}>区</span>
      <span className={WIDE_ONLY}>人数</span>
      <span className={WIDE_ONLY}>平板单</span>
      <span>还差</span>
      <span>已出餐待上</span>
      <span>提醒</span>
    </div>
  );
}

export function BoardRow({ row: r, selected, just, onPick }: { row: DeskRow; selected: boolean; just: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      onClick={onPick}
      data-testid={`tablet-row-${r.label}`}
      data-tone={r.tone}
      data-selected={selected ? 'true' : undefined}
      className={cn(
        'tap relative grid min-h-12 w-full grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 border-b border-line px-4 py-2.5 text-left text-[13.5px] last:border-b-0 @md:items-center',
        MID,
        FULL,
        selected ? 'bg-pine-tint' : 'hover:bg-paper-2',
        just && 'ring-2 ring-yuzu ring-inset',
      )}
    >
      <span className="flex min-w-0 items-center gap-2 font-bold">
        <i className={cn('size-2.5 shrink-0 rounded-full', DOT[r.tone])} aria-hidden />
        <span className="num truncate text-[15px]" title={r.label}>
          {r.label}
        </span>
      </span>
      <span className={cn('truncate text-ink-3', WIDE_ONLY)}>{r.area || '—'}</span>
      <span className={cn('num text-ink-2', WIDE_ONLY)}>{r.guests ?? '—'}</span>
      <span className={cn(WIDE_ONLY, r.hold.length ? 'font-semibold text-yuzu-deep' : 'text-ink-4')}>{padText(r)}</span>
      <span className={cn('text-right @md:text-left', r.open.length ? 'text-ink' : 'font-semibold text-pine')}>
        {r.open.length ? (
          <>
            还差 <b className="num">{r.open.length}</b> 道
          </>
        ) : (
          '上齐了'
        )}
        {r.hold.length > 0 && <span className="block text-[12px] font-semibold text-yuzu-deep @2xl:hidden">{padText(r)}</span>}
      </span>
      <span className={cn('min-w-0 truncate @max-md:col-span-2', r.ready.length ? 'text-ink-2' : 'text-ink-4 @max-md:hidden')}>
        <span className="@md:hidden">已出餐待上 </span>
        {readyText(r)}
      </span>
      <span className="min-w-0 truncate text-[13px] @max-md:col-span-2">{alertOf(r)}</span>
    </button>
  );
}

export type Recent = { title: string; body?: string; rowKey: string | null; label: string | null; tone: 'ok' | 'warn' | 'error'; at: number };

/** 「刚刚」：一直留着，写上一次操作的结果；点它选中刚动过的那一桌 */
export function RecentBox({ recent, onGo }: { recent: Recent | null; onGo: () => void }) {
  if (!recent) {
    return (
      <div className={box} data-testid="tablet-recent">
        <h2 className="text-[13px] font-bold">刚刚</h2>
        <p className="mt-0.5 text-[12.5px] text-ink-3">还没有操作。选一桌按 Enter 划菜，或 F2 平板开台；结果写在这里。</p>
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onGo}
      className={cn('tap relative rounded-[14px] border px-4 py-2.5 text-left', recent.tone === 'error' ? 'border-clay bg-clay-soft' : 'border-yuzu bg-yuzu-soft/40')}
      data-testid="tablet-recent"
    >
      <span className={cn('text-[12px] font-semibold', recent.tone === 'error' ? 'text-clay' : 'text-yuzu-deep')}>刚刚 · {formatTime(new Date(recent.at).toISOString())}</span>
      <span className="mt-0.5 block text-[13.5px] font-bold text-ink">{recent.title}</span>
      {recent.body && <span className="mt-0.5 block text-[12.5px] whitespace-pre-line text-ink-2">{recent.body}</span>}
      {recent.label && <span className="mt-1 block text-[12px] font-semibold text-yuzu-deep">点这里选中 {recent.label}</span>}
    </button>
  );
}

/** 通知：退菜审批批了、档口缺料退回（demo 里有，要主线补） */
export function NoticeBox() {
  return (
    <div className={box} data-testid="tablet-notices">
      <h2 className="text-[13px] font-bold">
        通知 <span className="font-normal text-ink-3">暂未开放</span>
      </h2>
      <p className="mt-0.5 text-[12.5px] text-ink-3">「退菜已批准」「档口缺料退回，问客人要不要换一道」这两种通知暂未开放；现在缺料由厨房在沽清页设，已下的单请服务员按 F8 退菜。</p>
    </div>
  );
}

/** 卡住了（领班看）：默认列最久的 3 条，可以展开全部；点「去这桌」选中那一桌 */
export function StuckBox({ list, all, warnMinutes, onMore, onGo }: { list: (Stuck & { row: DeskRow })[]; all: boolean; warnMinutes: number; onMore: () => void; onGo: (row: DeskRow) => void }) {
  const show = all ? list : list.slice(0, 3);
  return (
    <div className={cn(box, list.length && 'border-clay/60')} id="tablet-stuck" data-testid="tablet-stuck">
      <h2 className="text-[13px] font-bold">
        卡住了（领班看） <span className="num font-normal text-ink-3">{list.length}</span>
      </h2>
      <p className="mt-0.5 text-[12px] text-ink-3">
        待做、制作中：下单 {warnMinutes} 分钟还没出餐；已出餐：{SERVE_LIMIT_MIN} 分钟还没上。每个档口自己的标准出品时长暂未开放
      </p>
      {list.length ? (
        <ul className="mt-1.5 grid gap-1.5 text-[13px]">
          {show.map((s) => (
            <li key={s.item.id} className="flex flex-wrap items-center gap-x-2 border-b border-dashed border-line pb-1.5 last:border-0 last:pb-0">
              <span className="min-w-0 flex-1">
                <b className="num">{s.row.label}</b> · {s.item.name} ×{s.item.quantity}
                <span className="block text-[12.5px] text-clay">{s.text}</span>
              </span>
              <button type="button" onClick={() => onGo(s.row)} className="tap relative h-9 rounded-full border border-line px-3 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong">
                去这桌
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-[12.5px] text-ink-3">没有卡住的</p>
      )}
      {list.length > 3 && (
        <button type="button" onClick={onMore} className="tap relative mt-1.5 text-[12.5px] font-semibold text-pine" data-testid="tablet-stuck-more">
          {all ? '只看最久的 3 条' : `还有 ${list.length - 3} 条，全部列出`}
        </button>
      )}
    </div>
  );
}

function Fact({ k, children }: { k: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ink-3">{k}</dt>
      <dd className="min-w-0 text-ink">{children}</dd>
    </>
  );
}

function DishLine({ k, now, warnMinutes }: { k: KitchenItem; now: number; warnMinutes: number }) {
  const s = stuckOf(k, now, warnMinutes);
  const gone = k.status === 'served' || k.status === 'cancelled';
  return (
    <li className={cn('border-b border-dashed border-line pb-1.5 last:border-0 last:pb-0', k.status === 'cancelled' && 'text-ink-4 line-through')} data-testid={`tablet-dish-${k.id}`}>
      <span className="flex flex-wrap items-center gap-1.5">
        <b className="text-[13.5px]">
          {k.name} ×{k.quantity}
        </b>
        {k.hold && k.status === 'queued' && <Badge tone="lake">等叫</Badge>}
        {k.urgent && !gone && <Badge tone="clay">加急</Badge>}
        {k.rushCount > 0 && !gone && <Badge tone="yuzu">催过{k.rushCount > 1 ? ` ${k.rushCount} 次` : ''}</Badge>}
        {k.status === 'done' && (k.servedQty ?? 0) > 0 && (
          <Badge tone="pine">
            已上 {k.servedQty}/{k.quantity}
          </Badge>
        )}
      </span>
      <span className={cn('block text-[12.5px]', s ? 'text-clay' : 'text-ink-3')}>
        {stepText(k)} · {k.stationName}
        {!gone && ` · ${waitedOf(k, now)} 分钟`}
        {s && ` · ${s.text}`}
        {k.note && ` · ${k.note}`}
      </span>
    </li>
  );
}

/** 选中这一桌：客人、开台、整单备注、结账离店、桌上的平板、每道菜的状态；底下一排键 */
export function DetailBox({ row: r, now, warnMinutes, acts }: { row: DeskRow; now: number; warnMinutes: number; acts: { key: string; name: string; dim: boolean; off?: boolean }[] }) {
  const items = sortForDetail(r.items);
  return (
    <div className={box} data-testid="tablet-detail">
      <h2 className="flex flex-wrap items-center gap-2">
        <b className="num text-[17px]">{r.label}</b>
        {r.area && <span className="text-[12.5px] text-ink-3">{r.area}</span>}
        <Badge tone={r.stuck.length ? 'clay' : r.open.length ? 'lake' : 'pine'}>{r.open.length ? `还差 ${r.open.length} 道` : '上齐了'}</Badge>
      </h2>
      <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-[12.5px]">
        <Fact k="客人">
          {r.guests !== null ? `${r.guests} 位 · ` : ''}
          {r.tags.length ? `手牌 ${r.tags.join('、')}` : r.kind === 'table' ? '桌台开的（没挂手牌）' : '—'}
        </Fact>
        {r.openedAt && (
          <Fact k="开台">
            {formatTime(r.openedAt)}（{Math.max(0, Math.floor((now - new Date(r.openedAt).getTime()) / 60_000))} 分钟）
          </Fact>
        )}
        <Fact k="整单备注">
          {r.notes.length ? <span className="font-semibold text-yuzu-deep">{r.notes.join('；')}</span> : <span className="text-ink-3">没有</span>}
          <span className="text-ink-4">（下单以后改：暂未开放）</span>
        </Fact>
        {r.closedTags.length > 0 && (
          <Fact k="结账">
            <span className="font-semibold text-yuzu-deep">手牌 {r.closedTags.join('、')} 已结账离店：还没上的菜先和前台确认</span>
          </Fact>
        )}
        {r.kind === 'table' && (
          <Fact k="桌上的平板">
            <span className="text-ink-2">客人在平板上下单时输手牌、桌号、人数；开台时记住手牌（清台前不用再输）暂未开放</span>
          </Fact>
        )}
      </dl>
      {items.length ? (
        <ul className="mt-2 grid gap-1.5" data-testid="tablet-dishes">
          {items.map((k) => (
            <DishLine key={k.id} k={k} now={now} warnMinutes={warnMinutes} />
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-[12.5px] text-ink-3">这一桌还没点菜</p>
      )}
      {r.items.some((k) => k.status !== 'cancelled') && (
        <p className="mt-1.5 text-[12px] text-ink-3">
          {r.items.filter((k) => k.status === 'served').length} 道已上 · {r.open.length} 道没上
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-1.5" data-testid="tablet-acts">
        {acts.map((a) => (
          <button
            key={a.key}
            type="button"
            onClick={() => press(a.key)}
            className={cn(
              'tap relative flex h-10 items-center gap-1.5 rounded-full border border-line bg-paper-2 px-3 text-[13px] font-semibold',
              a.dim ? 'text-ink-4' : 'text-ink-2 hover:border-line-strong',
            )}
          >
            <Kbd>{a.key}</Kbd> {a.name}
            {a.off && <span className="text-[12px] font-normal text-ink-4">暂未开放</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

/** 这一页的规矩：收起来，点开看 */
const RULES = [
  '照柚子四步：待做 → 制作中 → 已出餐 → 已上菜。厨房出餐了，送到桌上按 Enter 划掉；一道几份的可以先上几份（问「上了几份」，空着回车是全部）。',
  '划错了按 F7 撤回：一次上齐的菜回到「已出餐」（已上份数清零）；分次上了几份、还没上齐的撤回暂未开放，请厨房在出品屏上撤回。',
  'F3 起菜：这一桌等叫的菜一起进厨房。F4 催菜、F5 加急：这一桌还在等厨房的菜一起标（厨房屏上标出来）。',
  'F8 退菜：选哪一道、是谁的原因、写原因（至少 2 个字）；小额（后台「餐饮」设的上限，默认 ¥50）以内直接退，超过的请值班经理及以上当场授权。已经上桌的也能退（记一笔退菜，不用收回）。',
  'F2 平板开台：选桌（或底部只敲空桌的桌号回车）、刷这一桌客人的手牌（一张一张刷，只敲数字也行，重复的不再读）、人数（默认手牌张数）；这一餐没登记的就地登记（含餐的折 0、裸票照价）；不在供餐时间只有今天登记过进餐的能开。开台记到桌上、平板记住手牌暂未开放，客人下单时照旧在平板上输手牌、桌号、人数。',
  '开了点单密码（后台「电子菜单 → 设置」，默认不要）：客人点完，服务员到桌边在平板上输自己的 6 位点单密码才进厨房；只有店长能切换（F10）。',
  '读卡器刷卡等于敲了这个牌号，光标在不在输入框里都认：平时刷卡找这张手牌的菜在哪一桌；平板开台问手牌时刷卡加进这一桌，同一桌再刷同一张只提示「本次已刷」。',
];
export function RulesBox() {
  return (
    <details className={box} data-testid="tablet-rules">
      <summary className="cursor-pointer text-[13px] font-bold">
        这一页的规矩 <span className="font-normal text-ink-3">{RULES.length} 条，点开看</span>
      </summary>
      <ol className="mt-1.5 grid list-decimal gap-1 pl-5 text-[12.5px] text-ink-2">
        {RULES.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ol>
    </details>
  );
}
