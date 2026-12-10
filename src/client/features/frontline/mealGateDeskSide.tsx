/**
 * 前端线第三波：餐厅入口新版的今天登记的列表与右栏几块（只管显示；动作都在 MealGateDeskPage 里，按钮等于按对应的键）。
 * 右栏常驻：「刚刚」、这一组、选中的这一行、这一页的规矩（照 demo，不弹窗）。
 */
import type { ReactNode } from 'react';
import { AUTO_DISCOUNT_LABELS, MEAL_PERIOD_LABELS, type MealEntryRow } from '@shared/dining-meals';
import { cn, formatTime } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { GuestStay } from '../../components/GuestStay';
import { Money } from '../../components/Money';
import { Kbd } from '../../components/ui';
import { chargeText, groupPaid, type Member } from './mealGateDeskModel';

const box = 'rounded-[14px] border border-line bg-card px-4 py-3';

/** 一条「刚刚」：上一步做了什么；有对应的那一行时点一下选回那一行 */
export interface Recent {
  title: string;
  body?: string;
  /** 一位位写的（登记整组时，登上的、没登上的各一行） */
  lines?: { text: string; ok: boolean }[];
  tone: 'ok' | 'warn' | 'error';
  /** 点一下选回的那一行：哪次来访的哪一餐（列表刷新以后按它找） */
  go: { visitId: number; period: string } | null;
  /** 列表里标「刚刚」的那几行 */
  marks: { visitId: number; period: string }[];
  at: number;
}

/** 「刚刚」：一直留着，写上一次操作的结果；点它（或「跳到那一行」）选回那一行 */
export function RecentBox({ recent, onGo }: { recent: Recent | null; onGo: () => void }) {
  if (!recent) {
    return (
      <div className={box} data-testid="mealgate-recent">
        <h2 className="text-[13px] font-bold">刚刚</h2>
        <p className="mt-0.5 text-[12.5px] text-ink-3">还没有操作。一起来的连着刷手牌，刷完按 Enter 登记整组；结果写在这里。</p>
      </div>
    );
  }
  const tone = recent.tone === 'error' ? 'border-clay bg-clay-soft' : 'border-yuzu bg-yuzu-soft/40';
  return (
    <button type="button" onClick={onGo} className={cn('tap relative rounded-[14px] border px-4 py-2.5 text-left', tone)} data-testid="mealgate-recent">
      <span className={cn('text-[12px] font-semibold', recent.tone === 'error' ? 'text-clay' : 'text-yuzu-deep')}>刚刚 · {formatTime(new Date(recent.at).toISOString())}</span>
      <span className="mt-0.5 block text-[13.5px] font-bold text-ink">{recent.title}</span>
      {recent.body && <span className="mt-0.5 block text-[12.5px] text-ink-2">{recent.body}</span>}
      {!!recent.lines?.length && (
        <ul className="mt-1 grid gap-0.5 text-[12.5px]" data-testid="mealgate-recent-lines">
          {recent.lines.map((l) => (
            <li key={l.text} className={l.ok ? 'text-ink-2' : 'font-semibold text-clay'}>
              {l.ok ? '✓ ' : '✗ '}
              {l.text}
            </li>
          ))}
        </ul>
      )}
      {recent.go && (
        <span className="mt-1 inline-flex items-center gap-1 text-[12px] font-semibold text-yuzu-deep" data-testid="mealgate-recent-go">
          <Kbd>↗</Kbd> 跳到那一行
        </span>
      )}
    </button>
  );
}

/** 手机宽：输入框上方一行「刚刚」摘要，点了也跳到那一行 */
export function RecentStrip({ recent, onGo }: { recent: Recent | null; onGo: () => void }) {
  if (!recent) return null;
  return (
    <button
      type="button"
      onClick={onGo}
      className={cn(
        'tap relative mb-2 block w-full truncate rounded-[10px] border px-3 py-1.5 text-left text-[12.5px] font-semibold lg:hidden',
        recent.tone === 'error' ? 'border-clay bg-clay-soft text-clay' : 'border-yuzu bg-yuzu-soft/40 text-ink',
      )}
      data-testid="mealgate-recent-strip"
    >
      刚刚：{recent.title}
    </button>
  );
}

/** 这一组：连着刷进来的几位，每位怎么收；下面写照价合计、Esc 去掉最后一位 */
export function GroupBox({ group, waitingCode }: { group: Member[]; waitingCode: string | null }) {
  return (
    <div className={box} data-testid="mealgate-group">
      <h2 className="text-[13px] font-bold">
        这一组 <span className="num font-normal text-ink-3">{group.length} 位</span>
      </h2>
      {group.length ? (
        <>
          <ol className="mt-1 grid gap-1 text-[12.5px]">
            {group.map((m, i) => (
              <li key={m.code} className="grid grid-cols-[1.25rem_1fr] gap-x-1" data-testid={`mealgate-member-${m.code}`}>
                <span className="num text-ink-3">{i + 1}</span>
                <span className="min-w-0">
                  <b className="num text-[14px]">{m.code}</b> {m.preview.guest}
                  {m.preview.ticketName ? ` · ${m.preview.ticketName}` : ''}
                  {waitingCode === m.code && <span className="ml-1 rounded-full bg-yuzu px-1.5 text-[12px] font-bold text-ink">结果待确认</span>}
                  <span className={cn('block', m.preview.kind === 'paid' ? 'text-ink-2' : 'text-pine')}>{chargeText(m.preview)}</span>
                  {/* 1205-13：入场时间与在场时长 */}
                  <GuestStay checkedInAt={m.preview.checkedInAt} className="block" testId={`mealgate-stay-${m.code}`} />
                </span>
              </li>
            ))}
          </ol>
          <p className="mt-1.5 text-[12px] text-ink-3">
            {groupPaid(group) > 0 ? (
              <>
                照价合计 <Money cents={groupPaid(group)} className="font-bold text-ink" />
                ，挂到各自手牌
              </>
            ) : (
              '都含餐，不另收'
            )}{' '}
            · 刷错了按 <Kbd>Esc</Kbd> 去掉最后一位
          </p>
        </>
      ) : (
        <p className="mt-0.5 text-[12.5px] text-ink-3">一起来的连着刷手牌，每刷一张加进这一组；刷完按 Enter 一次登记整组。</p>
      )}
    </div>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ink-3">{k}</dt>
      <dd className="min-w-0 text-ink">{children}</dd>
    </>
  );
}

/**
 * 选中的这一行：这一餐怎么收、谁几点登的、作废了没有（作废的写「原因 · 作废人 时间」，照 demo）、坐在哪桌（暂未开放）；两个键。
 * voided：页面读客人账单那一行拼好的一句（没有前台读的权限、对不上那一行时写为什么看不到）
 */
export function DetailBox({ e, acts, voided }: { e: MealEntryRow; acts: { key: string; name: string; on: boolean; why: string }[]; voided: string | null }) {
  return (
    <div className={box} data-testid="mealgate-detail">
      <div className="flex flex-wrap items-center gap-2">
        <b className="num text-[17px]">手牌 {e.tagCode}</b>
        <span className="text-[14px] font-bold">· {MEAL_PERIOD_LABELS[e.period]}</span>
        <span className={cn('rounded-full px-2 py-0.5 text-[12px] font-bold', e.voided ? 'bg-paper-3 text-ink-3' : e.kind === 'paid' ? 'bg-paper-3 text-ink-2' : 'bg-pine-tint text-pine')}>
          {e.voided ? '已作废' : e.kind === 'included' ? '含餐' : e.kind === 'ticket' ? '随门票结' : '照价'}
        </span>
      </div>
      <p className="text-[12.5px] text-ink-3">{e.guest}</p>
      <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-[12.5px]">
        <Row k="这一餐">
          {e.voided ? (
            <span className="text-ink-2">
              {e.kind === 'included' ? (
                <>
                  原来含餐抵扣，折 0（原价 <Money cents={e.price} />
                  ）；已作废，含的那一餐还回去了
                </>
              ) : (
                <>
                  原来照价 <Money cents={e.price} />
                  （已作废，不收）
                </>
              )}
            </span>
          ) : e.kind === 'included' ? (
            <>
              含餐抵扣，折 0（原价 <Money cents={e.price} />）
            </>
          ) : (
            <>
              照价 <Money cents={e.price} />
              ，挂在手牌上
            </>
          )}
        </Row>
        <Row k="登记">
          {formatTime(e.at)} · {e.staffName}
        </Row>
        {e.voided && (
          <Row k="作废">
            <span data-testid="mealgate-detail-void">{voided ?? '正在取作废原因…'}</span>
          </Row>
        )}
        <Row k="坐在">
          <span className="text-ink-3">暂未开放</span>
        </Row>
      </dl>
      <div className="mt-2 flex flex-wrap gap-1.5" data-testid="mealgate-acts">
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
            <Kbd>{a.key}</Kbd> {a.name}
          </button>
        ))}
      </div>
    </div>
  );
}

const RULES = [
  '所有进餐厅的人都刷手牌登记：按此刻的餐段在手牌上记一行餐费，含餐的（按票种 12 / 24 小时档含几餐）这一行折 0，用完了或票里不含餐的照这一餐的价收。登记以后在点单页点餐厅的菜也不另收（自助）。',
  '一起来的连着刷，每刷一张加进这一组，刷完按 Enter 一次登记整组；刷错了按 Esc 去掉最后一位。',
  '读卡器刷卡等于敲了这个牌号，光标在不在输入框里都认；同一组里再刷同一张只提示「本次已刷」；卡没绑手牌的到后台「手牌与前台 → 手牌池」绑定，这一次先手输牌号。底部那一行写读卡器连没连上和最近一次读到的。',
  '同一位客人同一餐只登记一次；已经登记过、锁牌外出、已经结账离店（不在店）的牌加不进这一组，写原因。',
  '一组里有人登记不上（刚在别处登记过、刚结账离店……）：能登的照样登上，没登上的在「刚刚」里一位位写原因。',
  '不在供餐时间不能登记（餐段在后台「餐饮 → 餐饮设置」里设），会写下一餐几点开始。',
  '登记错了选中那一行按 F8 作废：写原因。小额（不超过餐饮规则里的小额退菜上限）直接作废；本人规定时间内登记的直接作废；其余要值班经理及以上当场授权。作废后照价的不再收、含的那一餐还回去，之后点的餐厅菜不再按自助折 0。',
  '空桌数、排队叫号（F9）、坐在哪桌暂未开放：满座时请客人稍等，有空桌了再登记。',
];

/** 这一页的规矩：收起来，点开看 */
export function RulesBox() {
  return (
    <details className={box} data-testid="mealgate-rules">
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

/** 今天登记的列表：手牌、客人·票种（列表只回客人）、哪一餐、怎么收、经办、时间；作废的划线排在后面，刚做过的标「刚刚」 */
export function EntryTable({
  rows,
  selId,
  marked,
  onPick,
  failed,
  onRetry,
}: {
  rows: MealEntryRow[] | undefined;
  selId: number | null;
  marked: (e: MealEntryRow) => boolean;
  onPick: (e: MealEntryRow) => void;
  failed: boolean;
  onRetry: () => void;
}) {
  const columns: DataColumn<MealEntryRow>[] = [
    {
      key: 'tag',
      header: '手牌',
      className: 'pl-4 whitespace-nowrap',
      cell: (e) => (
        <>
          <b className={cn('num text-[15px]', e.voided && 'line-through')}>{e.tagCode}</b>
          {marked(e) && <span className="ml-1.5 rounded-full bg-yuzu px-1.5 text-[12px] font-bold text-ink">刚刚</span>}
          <span className="block text-[12px] text-ink-3 sm:hidden">
            {e.guest} · {MEAL_PERIOD_LABELS[e.period]} · {formatTime(e.at)}
          </span>
        </>
      ),
    },
    { key: 'guest', header: '客人', className: 'hidden sm:table-cell', cellClassName: (e) => cn('text-ink-2', e.voided && 'line-through'), cell: (e) => e.guest },
    { key: 'period', header: '哪一餐', className: 'hidden whitespace-nowrap sm:table-cell', cell: (e) => MEAL_PERIOD_LABELS[e.period] },
    {
      key: 'charge',
      header: '怎么收',
      className: 'whitespace-nowrap',
      cell: (e) =>
        e.voided ? (
          <span className="text-ink-3">已作废</span>
        ) : e.kind === 'included' ? (
          <b className="text-pine">{AUTO_DISCOUNT_LABELS.included_meal} · 折 0</b>
        ) : (
          <b>
            照价 <Money cents={e.price} />
          </b>
        ),
    },
    { key: 'staff', header: '经办', className: 'hidden md:table-cell', cellClassName: 'text-ink-3', cell: (e) => e.staffName },
    { key: 'at', header: '时间', align: 'right', className: 'hidden pr-4 sm:table-cell', cellClassName: 'num text-ink-3', cell: (e) => formatTime(e.at) },
  ];
  return (
    <DataTable
      columns={columns}
      rows={rows}
      failed={failed}
      onRetry={onRetry}
      failedTitle="今天登记的没取到"
      rowKey={(e) => e.id}
      variant="plain"
      stickyHeader
      onRowClick={onPick}
      rowLabel={(e) => `手牌 ${e.tagCode}，${MEAL_PERIOD_LABELS[e.period]}，${e.voided ? '已作废' : e.kind === 'included' ? '含餐' : '照价'}`}
      rowClassName={(e) => cn(e.voided && 'text-ink-3', e.id === selId && 'bg-yuzu-soft/40 outline outline-1 -outline-offset-1 outline-yuzu')}
      rowTestId={(e) => `mealgate-row-${e.id}`}
      empty="今天还没有人登记进餐"
      caption="今天登记进餐的"
      tableClassName="w-full"
    />
  );
}
