/**
 * 发卡台（IssueDeskPage）「这一单」的三块画面：左上手牌区域、底部输入区和 F 键、右下接待单。
 * 只管画：状态、处理函数、按键都在 IssueDeskPage 里，这里全靠 props。
 */
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react';
import { areaLabel, AREA_BUSY_WINDOW_MINUTES, type AreaStatus } from '@shared/desk-areas';
import { normalizeTagCode, tagArea, tagBlockedText, tagIssuable, ZONE_LABELS, type BoardTag, type CheckinResult } from '@shared/frontdesk';
import { crowdAdvice, type GuestRules } from '@shared/frontdesk-v8223';
import { cn } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import type { useToast } from '../../components/Toast';
import { Button, Kbd, Notice, Skeleton } from '../../components/ui';
import { AskPanel, type useAsk } from './deskKit';
import { areaKey, areaText, byCode, KEYS, SEXES, type IssueMember, type IssuePlan, type Sex, type View } from './issueDeskModel';
import { PendingPanel, type useFrontdeskOp } from '../frontdesk/pending';
import { ReaderStatusLine, type CardMessage } from '../frontdesk/TagCardInput';
import { IssueDeskBoard } from './IssueDeskBoard';
import { KID_CAT } from './issueDeskCats';
import type { useBoard, useTicketTypes } from '../frontdesk/queries';

/** 左上：手牌区域（区域 / 手牌两个视图） */
export function IssueDeskAreas({
  board,
  tags,
  areas,
  plan,
  focus,
  view,
  setView,
  areaTab,
  setAreaTab,
  serving,
  typedCount,
  manual,
  pref,
  setPref,
  mine,
  now,
  sense,
  cardId,
  companions,
}: {
  board: ReturnType<typeof useBoard>;
  tags: BoardTag[];
  areas: AreaStatus[];
  plan: IssuePlan;
  focus: Sex;
  view: View;
  setView: (v: View) => void;
  areaTab: string | null;
  setAreaTab: (key: string) => void;
  serving: boolean;
  typedCount: (s: Sex) => number;
  manual: Record<Sex, string[]>;
  pref: Record<Sex, string | null>;
  setPref: (p: Record<Sex, string | null>) => void;
  mine: Set<string>;
  now: number;
  sense: (raw: string) => Promise<unknown>;
  /** 客人卡开着的那一位、和他同一组的：「全部」页签的手牌板上描边 */
  cardId: number | null;
  companions: ReadonlySet<number>;
}) {
  // 男宾的区排前面（和区域视图、人数格的顺序一样）；每个分区里照推荐顺序
  const shownAreas = [...areas.filter((a) => a.zone === 'male'), ...areas.filter((a) => a.zone === 'female')];
  const orderArea = plan[focus].areas[0] !== undefined ? areaKey(focus, plan[focus].areas[0]!) : null;
  // VIP 柜的牌号所在的区如果没有普通柜（比如普通柜都带字母、VIP 柜不带），上面的页签里就没有它：每个分区补一个「VIP 柜」页签，免得点不到
  const vipTabs = SEXES.flatMap((z) => {
    const list = tags.filter((t) => t.zone === z && t.kind === 'vip' && !shownAreas.some((a) => a.zone === z && a.area === tagArea(t.code))).sort((a, b) => byCode(a.code, b.code));
    return list.length ? [{ zone: z, key: `${z}:vip-only`, list }] : [];
  });
  // 「全部」（key all）：整页手牌板与筛选（店主 2026-12-02，IssueDeskBoard）
  const tabKey =
    areaTab === 'all' || (areaTab && (shownAreas.some((a) => areaKey(a.zone, a.area) === areaTab) || vipTabs.some((v) => v.key === areaTab)))
      ? areaTab
      : (orderArea ?? (shownAreas[0] ? areaKey(shownAreas[0].zone, shownAreas[0].area) : null));
  const tabArea = shownAreas.find((a) => areaKey(a.zone, a.area) === tabKey);
  const vipTab = vipTabs.find((v) => v.key === tabKey);
  const tabTags = vipTab ? vipTab.list : tabArea ? tags.filter((t) => t.zone === tabArea.zone && tagArea(t.code) === tabArea.area).sort((a, b) => byCode(a.code, b.code)) : [];
  return (
    <section className="flex min-h-0 min-w-0 flex-1 basis-[480px] flex-col rounded-[14px] border border-line bg-card" data-testid="issue-areas">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
        <div role="tablist" className="flex gap-1">
          {(
            [
              ['areas', '区域'],
              ['tags', '手牌'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={view === k}
              onClick={() => setView(k)}
              className={cn('h-9 rounded-full px-3.5 text-[13px] font-semibold', view === k ? 'bg-pine text-paper' : 'text-ink-2 hover:bg-paper-2')}
              data-testid={`view-${k}`}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="text-[12px] text-ink-3">
          <Kbd>F7</Kbd> 切换
        </span>
        <span className="ml-auto flex flex-wrap items-center gap-x-3 text-[12px] text-ink-3">
          <span>
            <i className="mr-1 inline-block size-2.5 rounded-sm bg-pine-soft align-middle" />
            空闲：{AREA_BUSY_WINDOW_MINUTES} 分钟没发过牌
          </span>
          <span>
            <i className="mr-1 inline-block size-2.5 rounded-sm bg-clay-soft align-middle" />
            繁忙：{AREA_BUSY_WINDOW_MINUTES} 分钟内发了 3 张以上
          </span>
          <span>
            <i className="mr-1 inline-block size-2.5 rounded-sm bg-yuzu-soft align-middle" />
            本单
          </span>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {board.isPending ? (
          <Skeleton className="h-48" />
        ) : board.isError && !board.data ? (
          <LoadFailed title="手牌没有取回来" onRetry={() => void board.refetch()} />
        ) : view === 'areas' ? (
          SEXES.map((s) => {
            const list = shownAreas.filter((a) => a.zone === s);
            const used = list.reduce((n, a) => n + a.inStore, 0);
            const total = list.reduce((n, a) => n + a.total, 0);
            const n = plan[s].codes.length;
            return (
              <div key={s} className="mb-5">
                <div className="mb-2 flex flex-wrap items-baseline gap-x-3">
                  <h2 className="text-[14px] font-bold">{ZONE_LABELS[s].title}区</h2>
                  <span className="num text-[12.5px] text-ink-3">
                    在用 {used} / {total}
                  </span>
                  <span className="text-[12.5px] text-ink-3">
                    {n === 0
                      ? serving
                        ? `这一单没有${ZONE_LABELS[s].title}`
                        : '推荐优先：空闲的、空位多的区域'
                      : plan[s].areas.length > 1
                        ? `这一单 ${n} 位${ZONE_LABELS[s].title}，一个区放不下，分在 ${plan[s].areas.length} 个区`
                        : `这一单 ${n} 位${ZONE_LABELS[s].title}`}
                  </span>
                </div>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-2.5">
                  {list.map((a) => {
                    const here = plan[s].areas.includes(a.area) && n > 0;
                    return (
                      <button
                        key={a.area}
                        type="button"
                        onClick={() => {
                          if (serving && (typedCount(s) > 0 || manual[s].length > 0)) setPref({ ...pref, [s]: a.area });
                          else {
                            setAreaTab(areaKey(a.zone, a.area));
                            setView('tags');
                          }
                        }}
                        data-testid={`area-${s}-${a.area || 'none'}`}
                        className={cn(
                          'rounded-[12px] border px-3 py-2.5 text-left',
                          here
                            ? 'border-yuzu bg-yuzu-soft ring-2 ring-yuzu'
                            : a.state === 'idle'
                              ? 'border-pine-soft bg-pine-tint'
                              : a.state === 'busy'
                                ? 'border-clay-soft bg-clay-soft'
                                : 'border-line bg-paper-2',
                          a.state === 'full' && !here && 'opacity-50',
                        )}
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span className="text-[15px] font-bold">{areaLabel(a.area)}</span>
                          {here ? (
                            <span className="rounded-sm bg-yuzu px-1 text-[12px] font-bold text-on-bright">本单</span>
                          ) : a.recommended && a.state !== 'full' ? (
                            <span className="rounded-sm bg-pine px-1 text-[12px] font-bold text-paper">推荐</span>
                          ) : null}
                        </span>
                        <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-paper-3">
                          <span className="block h-full rounded-full bg-ink-3" style={{ width: `${a.total ? Math.round((a.inStore / a.total) * 100) : 0}%` }} />
                        </span>
                        <span className="mt-1.5 flex items-baseline justify-between gap-2 text-[12px]">
                          <span className="truncate text-ink-2">{areaText(a, now)}</span>
                          <span className="num shrink-0 font-semibold">空 {a.free}</span>
                        </span>
                      </button>
                    );
                  })}
                  {list.length === 0 && <p className="text-[12.5px] text-ink-3">这个分区还没有手牌。</p>}
                </div>
              </div>
            );
          })
        ) : (
          <>
            <div className="mb-3 flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setAreaTab('all')}
                aria-pressed={tabKey === 'all'}
                className={cn('h-8 rounded-full border px-3 text-[12.5px] font-semibold', tabKey === 'all' ? 'border-pine bg-pine text-paper' : 'border-line bg-paper-2 text-ink-2')}
                data-testid="area-tab-all"
              >
                全部 <span className="num opacity-80">空 {board.data?.stats.free ?? ''}</span>
              </button>
              {shownAreas.map((a) => (
                <button
                  key={areaKey(a.zone, a.area)}
                  type="button"
                  onClick={() => setAreaTab(areaKey(a.zone, a.area))}
                  aria-pressed={areaKey(a.zone, a.area) === tabKey}
                  className={cn(
                    'h-8 rounded-full border px-3 text-[12.5px] font-semibold',
                    areaKey(a.zone, a.area) === tabKey ? 'border-pine bg-pine text-paper' : 'border-line bg-paper-2 text-ink-2',
                  )}
                >
                  {ZONE_LABELS[a.zone].short} · {areaLabel(a.area)} <span className="num opacity-80">空 {a.free}</span>
                </button>
              ))}
              {vipTabs.map((v) => (
                <button
                  key={v.key}
                  type="button"
                  onClick={() => setAreaTab(v.key)}
                  aria-pressed={v.key === tabKey}
                  className={cn('h-8 rounded-full border px-3 text-[12.5px] font-semibold', v.key === tabKey ? 'border-pine bg-pine text-paper' : 'border-line bg-paper-2 text-ink-2')}
                  data-testid={`area-tab-vip-${v.zone}`}
                >
                  {ZONE_LABELS[v.zone].short} · VIP 柜 <span className="num opacity-80">空 {v.list.filter((t) => !t.visit && tagIssuable(t)).length}</span>
                </button>
              ))}
            </div>
            {vipTab && (
              <p className="mb-2 text-[12.5px] text-ink-3">
                VIP 柜 · {ZONE_LABELS[vipTab.zone].title} · {vipTab.list.length} 个 · 在用 {vipTab.list.filter((t) => t.visit).length}；自动分牌不分 VIP 柜，要用就点一张
              </p>
            )}
            {tabArea && (
              <p className="mb-2 text-[12.5px] text-ink-3">
                {areaLabel(tabArea.area)} · {ZONE_LABELS[tabArea.zone].title} · <span className="num">{tabTags[0]?.code}</span>–<span className="num">{tabTags[tabTags.length - 1]?.code}</span> · 在用{' '}
                {tabArea.inStore} / {tabArea.total}
                {tabTags.some((t) => t.kind === 'vip') ? ` · VIP 柜 ${tabTags.filter((t) => t.kind === 'vip').length} 个` : ''}
                {tabTags.some((t) => !t.visit && !tagIssuable(t)) ? ` · ${tabTags.filter((t) => !t.visit && !tagIssuable(t)).length} 个现在不能发` : ''}
              </p>
            )}
            {tabKey === 'all' ? (
              <IssueDeskBoard tags={tags} stats={board.data?.stats} now={now} mine={mine} cardId={cardId} companions={companions} sense={sense} />
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(64px,1fr))] gap-1.5" data-testid="tag-grid">
                {tabTags.map((t) => {
                  const blocked = !t.visit && !tagIssuable(t);
                  return (
                    <button
                      key={t.code}
                      type="button"
                      onClick={() => void sense(t.code)}
                      title={
                        t.visit
                          ? `在用：${t.visit.memberName ?? (t.visit.guestLabel || '散客')}`
                          : blocked
                            ? (tagBlockedText(t) ?? '现在不能发')
                            : t.kind === 'vip'
                              ? `VIP 柜（${t.vipLevel ?? ''} 级），自动分牌不分`
                              : '空闲，点一下发这张'
                      }
                      data-testid={`tag-${t.code}`}
                      className={cn(
                        'num h-9 rounded-md border text-[12.5px] font-semibold',
                        mine.has(t.code)
                          ? 'border-yuzu bg-yuzu-soft text-yuzu-deep'
                          : t.visit
                            ? 'border-ink-3 bg-ink-3 text-paper'
                            : blocked
                              ? 'border-line text-ink-4 line-through'
                              : 'border-line-strong bg-paper-2 text-ink-2 hover:border-pine',
                        t.kind === 'vip' && !t.visit && 'border-dashed',
                      )}
                    >
                      {t.code}
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/** 底部左边：输入区（男 / 女两个人数格、按类型分人数；正在问一句时换成那一句的输入框）、提示、一排 F 键 */
export function IssueDeskInput({
  kit,
  inputRef,
  toast,
  focus,
  setFocus,
  setCatMode,
  stepCat,
  kid,
  codeMode,
  inCat,
  serving,
  join,
  buf,
  plan,
  cats,
  allCodes,
  curCat,
  catFor,
  view,
  onAskInput,
  onAskKey,
  swipeMsg,
}: {
  kit: ReturnType<typeof useAsk>;
  inputRef: RefObject<HTMLInputElement | null>;
  toast: ReturnType<typeof useToast>;
  focus: Sex;
  setFocus: (s: Sex) => void;
  setCatMode: (on: boolean) => void;
  /** 点「按类型」格两边的 ‹ ›：换上一类 / 下一类（1205-02） */
  stepCat: (dir: 1 | -1) => void;
  /** 儿童格（1205-02）：几位、格里敲的字、用男童还是女童的牌、是不是正在敲这一格；null = 后台类型清单没有「儿童」，不显示 */
  kid: null | { n: number; buf: string; sex: Sex; active: boolean; pick: () => void; flip: () => void };
  codeMode: boolean;
  inCat: boolean;
  serving: boolean;
  join: null | { visitId: number; lead: string };
  buf: Record<Sex, string>;
  plan: IssuePlan;
  cats: string[];
  allCodes: string[];
  curCat: string | null;
  catFor: (code: string) => string;
  view: View;
  /** 问一句的输入框里敲字、按键（页面包了一层：有选项时单个数字先等一下，免得读卡器打的卡号把选项按下去） */
  onAskInput: (value: string) => void;
  onAskKey: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
  /** 最近一次刷卡的结果（读卡器状态那一行） */
  swipeMsg: CardMessage | null;
}) {
  const hint = codeMode
    ? `回车找这张手牌：${normalizeTagCode(buf[focus])}（敲末几位也行）`
    : kid?.active
      ? `敲数字 = 几位儿童 · ← → 换${kid.sex === 'male' ? '女童' : '男童'}（儿童用同性别家长那边的牌）· Tab 到按类型 · Enter 发牌`
      : inCat
        ? curCat === cats[0]
          ? `「${cats[0] ?? ''}」是没分到别的类型的人 · ← → 换类型 · Tab 回男宾 · Enter 发牌`
          : `← → 换类型 · 敲数字 =「${curCat ?? ''}」几位 · 没分的都是「${cats[0] ?? ''}」· Tab 回男宾 · Enter 发牌`
        : serving
          ? `Enter 发牌 · ← → 换区 · ↑ ↓ 整单换客人类型 · Tab 换男 / 女 / 按类型 · Esc 清空`
          : join
            ? `给主牌 ${join.lead} 这一组加人：输入人数，或点一张空牌`
            : '输入人数、刷卡，或直接点一张空牌 · ↑ ↓ 选右边的组，Delete 取消，+ 加人';
  return (
    <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
      <AskPanel kit={kit} className="mb-2" />
      {kit.ask ? (
        <input
          ref={inputRef}
          value={kit.text}
          onChange={(e) => onAskInput(e.target.value)}
          onKeyDown={onAskKey}
          placeholder={kit.ask.placeholder ?? '按数字键选，或 ↑ ↓ 再回车'}
          aria-label={kit.ask.title}
          autoComplete="off"
          className="h-14 w-full rounded-[14px] border border-pine bg-card px-4 text-[20px] font-bold outline-none placeholder:text-[14px] placeholder:font-normal placeholder:text-ink-4"
        />
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          {SEXES.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => {
                setCatMode(false);
                setFocus(s);
              }}
              aria-pressed={!inCat && !kid?.active && focus === s}
              data-testid={`count-${s}`}
              className={cn(
                'flex h-14 min-w-[150px] items-center gap-2 rounded-[14px] border bg-card px-4',
                !inCat && !kid?.active && focus === s ? 'border-pine ring-2 ring-pine' : 'border-line-strong',
              )}
            >
              <span className="text-[14px] font-semibold text-ink-2">{ZONE_LABELS[s].short}</span>
              <span className={cn('num min-w-[44px] text-center text-[26px] leading-none font-bold', !buf[s] && plan[s].codes.length === 0 && 'text-ink-4')}>
                {buf[s].length >= 3 || /^[A-Za-z]/.test(buf[s]) ? normalizeTagCode(buf[s]) : buf[s] || plan[s].codes.length || 0}
              </span>
              <span className="text-[14px] text-ink-3">{buf[s].length >= 3 || /^[A-Za-z]/.test(buf[s]) ? '牌号' : '位'}</span>
            </button>
          ))}
          {kid && (
            // 儿童格：点格子进这一格敲人数；点「男童 / 女童」换用哪一边的牌（两个按钮并排，不套在一起）
            <div
              role="group"
              aria-label="儿童"
              data-testid="count-kid"
              className={cn('flex h-14 min-w-[190px] items-center gap-1 rounded-[14px] border bg-card pr-3 pl-1', kid.active ? 'border-pine ring-2 ring-pine' : 'border-line-strong')}
            >
              <button type="button" onClick={kid.pick} aria-pressed={kid.active} data-testid="count-kid-pick" className="flex h-full items-center gap-2 rounded-[12px] px-3">
                <span className="text-[14px] font-semibold text-ink-2">儿童</span>
                <span className={cn('num min-w-[32px] text-center text-[26px] leading-none font-bold', !kid.n && 'text-ink-4')}>{kid.buf || kid.n || 0}</span>
                <span className="text-[14px] text-ink-3">位</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  kid.flip();
                  kid.pick();
                }}
                data-testid="count-kid-sex"
                title="儿童用同性别家长那边的牌：点一下换男童 / 女童"
                className="h-9 rounded-full border border-line bg-paper-2 px-2.5 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
              >
                {kid.sex === 'male' ? '男童' : '女童'}
              </button>
            </div>
          )}
          {cats.length > 1 && (
            // 按类型格：‹ › 点一下换上一类 / 下一类（1205-02），中间点一下进类型格；键盘 ← → 照旧
            <div
              role="group"
              aria-label="按类型"
              data-testid="count-cats"
              data-active={inCat ? 'true' : 'false'}
              className={cn('flex h-14 min-w-[210px] items-center gap-1 rounded-[14px] border bg-card px-1', inCat ? 'border-pine ring-2 ring-pine' : 'border-line-strong')}
            >
              <button
                type="button"
                onClick={() => stepCat(-1)}
                aria-label="上一类"
                data-testid="count-cats-prev"
                className="grid h-10 w-8 place-items-center rounded-[10px] text-[18px] font-bold text-ink-2 hover:bg-paper-2"
              >
                ‹
              </button>
              <button
                type="button"
                onClick={() => (allCodes.length ? setCatMode(true) : toast({ tone: 'info', title: '先输入人数或感应手牌，再按类型分人数' }))}
                aria-pressed={inCat}
                data-testid="count-cats-pick"
                className="flex h-full items-center gap-2 rounded-[12px] px-1.5"
              >
                <span className="text-[12.5px] font-semibold text-ink-3">按类型</span>
                <span className="text-[14px] font-semibold text-ink-2">{curCat ?? ''}</span>
                <span className={cn('num min-w-[32px] text-center text-[26px] leading-none font-bold', !(curCat && allCodes.some((c) => catFor(c) === curCat)) && 'text-ink-4')}>
                  {curCat ? allCodes.filter((c) => catFor(c) === curCat).length : 0}
                </span>
                <span className="text-[14px] text-ink-3">位</span>
              </button>
              <button
                type="button"
                onClick={() => stepCat(1)}
                aria-label="下一类"
                data-testid="count-cats-next"
                className="grid h-10 w-8 place-items-center rounded-[10px] text-[18px] font-bold text-ink-2 hover:bg-paper-2"
              >
                ›
              </button>
            </div>
          )}
          <span className="text-[12px] text-ink-3">
            <Kbd>Tab</Kbd> 换男 / 女{kid ? ' / 儿童' : ''}
            {cats.length > 1 ? ' / 按类型' : ''}
          </span>
        </div>
      )}
      <p className="mt-2 text-[12.5px] text-ink-2" data-testid="issue-hint">
        {hint}
      </p>
      <ReaderStatusLine message={swipeMsg} className="mt-2 py-1.5" />
      <div className="mt-2 hidden flex-wrap items-center gap-1.5 md:flex" data-testid="issue-fkeys">
        {KEYS.map((k) => (
          <button
            key={k.key}
            type="button"
            onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: k.key, bubbles: true }))}
            className={cn(
              'flex h-8 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold hover:border-line-strong',
              k.st === 'ok' ? 'text-ink-2' : 'text-ink-4',
            )}
            title={k.st === 'ok' ? undefined : '暂未开放'}
          >
            <Kbd>{k.key}</Kbd> {k.key === 'F7' ? (view === 'areas' ? '看手牌' : '看区域') : k.name}
          </button>
        ))}
      </div>
    </div>
  );
}

/** 右下：接待单里面的内容（分到哪个区、哪几张牌，Enter 发牌）；外面那层框留在页面里 */
export function IssueDeskOrder({
  op,
  tags,
  areas,
  plan,
  allCodes,
  mine,
  manual,
  pref,
  setPref,
  now,
  join,
  cats,
  catFor,
  pickCat,
  kid,
  inCat,
  curCat,
  cycleCat,
  memberOf,
  labelOf,
  ticketOf,
  defaultTicket,
  ticketTypes,
  guestRules,
  vipMemberOnly,
  settle,
  issue,
}: {
  op: ReturnType<typeof useFrontdeskOp<CheckinResult>>;
  tags: BoardTag[];
  areas: AreaStatus[];
  plan: IssuePlan;
  allCodes: string[];
  mine: Set<string>;
  manual: Record<Sex, string[]>;
  pref: Record<Sex, string | null>;
  setPref: (p: Record<Sex, string | null>) => void;
  now: number;
  join: null | { visitId: number; lead: string };
  cats: string[];
  catFor: (code: string) => string;
  /** 点右边某一类：左边按类型跳到这一类、进类型格 */
  pickCat: (i: number) => void;
  /** 儿童几位（1205-02，左边儿童格里改）；null = 不显示 */
  kid: null | { n: number; active: boolean; pick: () => void };
  inCat: boolean;
  curCat: string | null;
  /** 点一张牌：这一张单独换到下一类 */
  cycleCat: (code: string) => void;
  memberOf: Record<string, IssueMember>;
  labelOf: Record<string, string>;
  ticketOf: Record<string, number>;
  defaultTicket: number | undefined;
  ticketTypes: ReturnType<typeof useTicketTypes>;
  guestRules: GuestRules;
  /** VIP 柜只许等级够的会员用（1205-03，默认关）：关着时 VIP 柜不标「要授权」 */
  vipMemberOnly: boolean;
  settle: (sent: CheckinResult['visits'], joined: null | { visitId: number; lead: string }) => void;
  issue: () => Promise<unknown>;
}) {
  return (
    <>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-[14px] font-bold">接待单</h2>
        <span className="num text-[12.5px] text-ink-3">
          {allCodes.length} 位{Object.keys(memberOf).filter((c) => mine.has(c)).length ? ` · 会员 ${Object.keys(memberOf).filter((c) => mine.has(c)).length} 位` : ''}
        </span>
      </div>
      {join && <p className="mt-1 text-[12.5px] font-semibold text-ember-deep">加到主牌 {join.lead} 这一组</p>}
      {(cats.length > 1 || kid) && (
        <div className="mt-2 flex flex-wrap gap-1.5" data-testid="order-cats">
          {cats.map((c, i) => {
            const n = allCodes.filter((code) => catFor(code) === c).length;
            return (
              <button
                key={c}
                type="button"
                onClick={() => pickCat(i)}
                aria-pressed={inCat && c === curCat}
                data-testid={`order-cat-${i}`}
                data-count={n}
                className={cn(
                  'h-8 rounded-full border px-2.5 text-[12.5px] font-semibold',
                  inCat && c === curCat ? 'border-pine bg-pine text-paper' : n > 0 && i > 0 ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-paper-2 text-ink-2',
                )}
              >
                {c} <span className="num opacity-80">{n}</span>
              </button>
            );
          })}
          {kid && (
            <button
              type="button"
              onClick={kid.pick}
              aria-pressed={kid.active}
              data-testid="order-cat-kid"
              data-count={kid.n}
              className={cn(
                'h-8 rounded-full border px-2.5 text-[12.5px] font-semibold',
                kid.active ? 'border-pine bg-pine text-paper' : kid.n > 0 ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-paper-2 text-ink-2',
              )}
            >
              {KID_CAT} <span className="num opacity-80">{kid.n}</span>
            </button>
          )}
        </div>
      )}
      {SEXES.map((s) =>
        plan[s].codes.length === 0 && plan[s].short === 0 ? null : (
          <div key={s} className="mt-2" data-testid={`order-${s}`}>
            <div className="flex flex-wrap items-baseline gap-x-2 text-[12.5px]">
              <span className="font-bold">{ZONE_LABELS[s].title}</span>
              <span className="text-ink-3">
                {(() => {
                  // VIP 柜单独数，不混进「普通柜 / 某某区」里
                  const vip = plan[s].codes.filter((c) => tags.some((t) => t.code === c && t.kind === 'vip'));
                  const normal = plan[s].codes.filter((c) => !vip.includes(c));
                  return [
                    ...[...new Set(normal.map((c) => tagArea(c)))].map((a) => `${areaLabel(a)} ${normal.filter((c) => tagArea(c) === a).length} 张`),
                    ...(vip.length ? [`VIP 柜 ${vip.length} 张`] : []),
                  ].join('，');
                })()}
                {(() => {
                  const a = areas.find((x) => x.zone === s && x.area === plan[s].areas[0]);
                  return a ? ` · ${pref[s] !== null ? '你选的区' : '推荐'}：${areaText(a, now)} · 空 ${a.free}` : '';
                })()}
              </span>
              {plan[s].short > 0 && <span className="font-semibold text-clay">空牌不够，还差 {plan[s].short} 张</span>}
            </div>
            {(() => {
              // 柚子原有：连着往同一个区发了很多张、或这个区人多，就建议换区（阈值在后台）
              const first = plan[s].codes.find((c) => !manual[s].includes(c));
              const adv = first ? crowdAdvice(tags, first, guestRules) : null;
              if (!adv) return null;
              const to = adv.suggest;
              return (
                <p className="mt-1 text-[12.5px] font-semibold text-ember-deep" role="status" data-testid={`crowd-${s}`}>
                  {adv.text}
                  {to !== null && to !== adv.area && (
                    <button type="button" onClick={() => setPref({ ...pref, [s]: to })} className="ml-1.5 rounded-full bg-paper-2 px-2 py-0.5 text-ink-2 hover:bg-pine-soft">
                      改到{areaLabel(to)}
                    </button>
                  )}
                </p>
              );
            })()}
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {plan[s].codes.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => cycleCat(c)}
                  data-cat={catFor(c)}
                  className={cn('rounded-md border px-2 py-1 text-left text-[13px]', manual[s].includes(c) ? 'border-yuzu bg-yuzu text-on-bright' : 'border-yuzu bg-yuzu-soft text-yuzu-deep')}
                  title={`${manual[s].includes(c) ? '手点 / 手输的牌' : '自动分的牌'}；点一下单独换这一位的类型`}
                  data-testid={`order-tag-${c}`}
                >
                  <span className="num font-bold">{c}</span>
                  {(() => {
                    const t = tags.find((x) => x.code === c);
                    const parts = [
                      labelOf[c] ?? '',
                      // 与提交一致：不是第一类（普通）就写上类型
                      catFor(c) !== (cats[0] ?? '') ? catFor(c) : '',
                      ticketOf[c] && ticketOf[c] !== defaultTicket ? ((ticketTypes.data ?? []).find((x) => x.id === ticketOf[c])?.name ?? '') : '',
                      memberOf[c] ? `会员 ${memberOf[c]!.name}${memberOf[c]!.owing ? '（上次未结，要授权）' : ''}` : '',
                      t?.kind === 'vip' ? `VIP ${t.vipLevel ?? ''} 级柜${vipMemberOnly && (memberOf[c]?.level ?? 0) < (t.vipLevel ?? 0) ? '（要授权）' : ''}` : '',
                    ].filter(Boolean);
                    return parts.length ? <span className="ml-1.5 text-[12px] font-semibold">{parts.join(' · ')}</span> : null;
                  })()}
                </button>
              ))}
            </div>
          </div>
        ),
      )}
      <PendingPanel op={op} onResolved={(d) => settle(d.visits, join)} />
      {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} />}
      <Button variant="primary" size="lg" className="mt-3 h-14 w-full text-[16px]" onClick={() => void issue()} disabled={op.busy || allCodes.length === 0} data-testid="issue-go">
        {op.busy ? '正在发牌…' : `发牌 ${allCodes.length} 张`} <Kbd>Enter</Kbd>
      </Button>
    </>
  );
}
