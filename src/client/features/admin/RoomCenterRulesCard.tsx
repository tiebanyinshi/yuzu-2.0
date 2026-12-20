// 后台「房间 → 规则」里的房态中心规则（福田店整改 2026-11-26，docs/FUTIAN_1126.md 第 5 节）。
// 店主 2026-12-15 把房间配置集中到「房间」（FJ1，docs/ROOM_BILLING_1215.md 第 2.2 节），规则分组、一组一张卡、各存各的（服务端只改带来的几项）：
//   「开房与计费」RoomBillingRulesCard——撤房免费、下钟后免房费（FT-09、FT-10）、下钟后自动转待清、今日过夜标准、
//     按导入的房间价格结房费、按业态的房间计费（FT-17 ④）、零售与杂项能挂的分类（FT-17 ②③）；
//   「排房与清扫」RoomArrangeRulesCard——换技师（FT-06）、技师到房核对、候排提醒、按核定人数拦、点钟只派空闲、VIP 队列、待查、
//     虫洞（FT-18）、按业态归休闲娱乐。
// 「不加入自动排房的房间」改成树上每间房的开关（FJ22）。第 3 批换成房型收费以后，按业态的计费与「按导入的房间价格」去掉（FJ15、FJ16）。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import type { RoomCategoriesAdmin } from '@shared/room-center';
import { MAX_CLEAN_WINDOWS, MAX_RULE_MINUTES, ROOM_FEE_STEP_OPTIONS, type RoomCenterRules, type RoomFeeRule } from '@shared/room-center-rules';
import { api, errorMessage } from '../../lib/api';
import { formatDateTime } from '../../lib/utils';
import { useCatalog } from '../../lib/queries';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Button, Card, ConfirmCheck, Field, Input, MoneyInput, Notice, SectionTitle, Select, Skeleton } from '../../components/ui';
import { InspectRules, OvernightRules, RoomPriceRules, VipQueueRules, fromPriceDraft, fromQueueDraft, toPriceDraft, toQueueDraft, type PriceDraft, type QueueDraft } from './RoomCenterRulesExtra';
import { RoomAutoArrangeBatchDialog } from './RoomAutoArrangeBatchDialog';

const KEY = ['admin', 'room-center-rules'] as const;

type FeeDraft = Omit<RoomFeeRule, 'capCents' | 'minMinutes'> & { cap: string; minMinutes: string };

/** 「开房与计费」卡改的几项 */
interface BillingDraft {
  revokeMinutes: string;
  freeAfterClockOffMinutes: string;
  autoDirtyMinutes: string;
  roomFees: FeeDraft[];
  /** FT-17 零售与杂项能挂的分类（顿号或逗号分开） */
  goods: string;
  price: PriceDraft;
  /** 第 3 批（FJ47）：门店开关「新房费计价」 */
  newRoomFee: boolean;
}

/** 「排房与清扫」卡改的几项 */
interface ArrangeDraft {
  swapTechMinutes: string;
  /** 8.2.37 第五项：技师到房核对手牌；候排提醒（分钟） */
  tagCheck: boolean;
  awaitTechAlertMinutes: string;
  /** CRM 房态 P01 需求 3：按核定人数拦；P02 需求 9：点钟只选当班空闲的 */
  capacityCheck: boolean;
  designatedIdleOnly: boolean;
  /** FT-18 虫洞：哪几种业态（顿号或逗号分开）、清洁时段、费用项目 */
  wormholeTypes: string;
  cleanWindows: { start: string; end: string }[];
  wormholeFeeItemId: number | null;
  queue: QueueDraft;
}

const splitList = (v: string) => [
  ...new Set(
    v
      .split(/[、,，\s]+/)
      .map((x) => x.trim())
      .filter(Boolean),
  ),
];

const toBilling = (r: RoomCenterRules): BillingDraft => ({
  revokeMinutes: String(r.revokeMinutes),
  freeAfterClockOffMinutes: String(r.freeAfterClockOffMinutes),
  autoDirtyMinutes: String(r.autoDirtyMinutes),
  roomFees: r.roomFees.map((f) => ({ ...f, minMinutes: String(f.minMinutes), cap: f.capCents ? centsToInput(f.capCents) : '' })),
  goods: r.goodsCategories.join('、'),
  price: toPriceDraft(r),
  newRoomFee: r.newRoomFee.enabled,
});

const toArrange = (r: RoomCenterRules): ArrangeDraft => ({
  swapTechMinutes: String(r.swapTechMinutes),
  tagCheck: r.tagCheck,
  awaitTechAlertMinutes: String(r.awaitTechAlertMinutes),
  capacityCheck: r.capacityCheck,
  designatedIdleOnly: r.designatedIdleOnly,
  wormholeTypes: r.wormhole.businessTypes.join('、'),
  cleanWindows: r.wormhole.cleanWindows,
  wormholeFeeItemId: r.wormhole.feeItemId,
  queue: toQueueDraft(r),
});

const minutes = (v: string, label: string) => {
  const n = Number(v);
  if (!/^\d+$/.test(v.trim()) || n > MAX_RULE_MINUTES) throw new Error(`${label}填 0–${MAX_RULE_MINUTES} 的整数分钟`);
  return n;
};
const digits = (v: string) => v.replace(/[^\d]/g, '');

/**
 * 一张规则卡：取规则、带着自己那几项的草稿、保存时只送这几项（服务端在锁里合并，另一张卡改到一半的不受影响）。
 * 规则刷新了（另一张卡刚存过）：自己没改过的跟着新值走，改到一半的留着
 */
function useRulesCard<D>(pick: (r: RoomCenterRules) => D, saved: string) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<RoomCenterRules>('/api/admin/room-center-rules') });
  const [draft, setDraft] = useState<D | null>(null);
  const [seen, setSeen] = useState<RoomCenterRules | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (q.data && q.data !== seen) {
    const dirty = draft !== null && seen !== null && JSON.stringify(draft) !== JSON.stringify(pick(seen));
    setSeen(q.data);
    if (!dirty) setDraft(pick(q.data));
  }
  const save = async (body: () => Partial<RoomCenterRules>) => {
    setError(null);
    let payload: Partial<RoomCenterRules>;
    try {
      payload = body();
    } catch (e) {
      return setError((e as Error).message);
    }
    setBusy(true);
    // 送出去的这一份草稿；回来以后只换掉它（请求在路上又改过的照留）
    const sent = draft;
    try {
      const next = await api.put<RoomCenterRules>('/api/admin/room-center-rules', payload);
      setSeen(next);
      setDraft((cur) => (cur === sent ? pick(next) : cur));
      qc.setQueryData(KEY, next);
      void qc.invalidateQueries({ queryKey: ['room-center'] });
      toast({ tone: 'success', title: saved });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return { q, draft, setDraft, busy, error, save };
}

function RulesLoading({ q }: { q: { isError: boolean; isFetching: boolean; refetch: () => unknown } }) {
  return q.isError ? <LoadFailed title="房态中心规则没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} /> : <Skeleton className="h-48" />;
}

function MinutesField({ id, label, hint, value, onChange, testId }: { id: string; label: string; hint: string; value: string; onChange: (v: string) => void; testId: string }) {
  return (
    <Field label={`${label}（分钟）`} htmlFor={id} hint={hint}>
      <Input id={id} inputMode="numeric" className="num" value={value} onChange={(e) => onChange(digits(e.target.value))} data-testid={testId} />
    </Field>
  );
}

/** 「开房与计费」：开房以后怎么收房费、什么时候收尾 */
export function RoomBillingRulesCard() {
  const cats = useQuery({ queryKey: ['admin', 'room-categories'], queryFn: () => api.get<RoomCategoriesAdmin>('/api/admin/room-categories') });
  const catalog = useCatalog();
  const { q, draft, setDraft, busy, error, save } = useRulesCard(toBilling, '开房与计费规则已保存');
  if (q.isPending || !draft) return <RulesLoading q={q} />;
  // 能按时间计费的：技师服务的房间那几类房型里的业态
  const types = [...new Set((cats.data?.categories ?? []).filter((c) => c.active && c.source === 'service').flatMap((c) => c.businessTypes))];
  const freeTypes = types.filter((t) => !draft.roomFees.some((f) => f.businessType === t));
  const items = (catalog.data?.items ?? []).filter((i) => i.active);
  const setFee = (i: number, patch: Partial<FeeDraft>) => setDraft({ ...draft, roomFees: draft.roomFees.map((f, k) => (k === i ? { ...f, ...patch } : f)) });
  const body = (): Partial<RoomCenterRules> => ({
    revokeMinutes: minutes(draft.revokeMinutes, '撤房免费时限'),
    freeAfterClockOffMinutes: minutes(draft.freeAfterClockOffMinutes, '下钟后免房费'),
    autoDirtyMinutes: minutes(draft.autoDirtyMinutes, '下钟后自动转待清'),
    roomFees: draft.roomFees.map((f) => {
      const cap = f.cap.trim() ? parseYuan(f.cap) : 0;
      if (cap === null) throw new Error(`「${f.businessType}」的封顶金额格式不正确`);
      if (f.enabled && !f.feeItemId) throw new Error(`「${f.businessType}」开了计费，要选计费项目`);
      return { businessType: f.businessType, enabled: f.enabled, feeItemId: f.feeItemId, minMinutes: Number(f.minMinutes) || 0, stepMinutes: f.stepMinutes, capCents: cap };
    }),
    goodsCategories: splitList(draft.goods),
    ...fromPriceDraft(draft.price, minutes),
    newRoomFee: { enabled: draft.newRoomFee, since: null, periods: [] },
  });

  return (
    <Card className="space-y-4 p-5" data-testid="room-center-rules">
      <div className="flex flex-wrap items-center gap-3">
        <SectionTitle className="flex-1">开房与计费</SectionTitle>
        <Button variant="primary" className="h-11" loading={busy} onClick={() => void save(body)} data-testid="rc-rules-save">
          保存
        </Button>
      </div>
      <div className="space-y-1.5" data-testid="rc-rule-new-fee">
        <ConfirmCheck checked={draft.newRoomFee} onChange={(v) => setDraft({ ...draft, newRoomFee: v })}>
          新房费计价：技师服务的房按房型的收费方案收房费——开了房默认不计费，前台在房态点「开始计费」才计，先挂起开费，房间结束时挂余下的或差额；没开始计费的不收房费（默认关）
        </ConfirmCheck>
        <p className="text-[12.5px] text-ink-3">
          {q.data?.newRoomFee.enabled && q.data.newRoomFee.since
            ? `${formatDateTime(q.data.newRoomFee.since)} 打开。在这之前开的房照原来的规矩结算，退房以后再开的房按新规矩。`
            : '打开的那一刻起开的房按新规矩；已经开着的房照原来的规矩结算，不中途变价。关掉以后新开的房回到下面原来的规矩，关掉以前按新规矩开的房照新规矩收完。'}
          收费在「房间 → 价格表」。
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <MinutesField
          id="rc-rule-revokeMinutes"
          label="撤房免费时限"
          hint="开房后多少分钟内可以撤房，不收费；填 0 不让撤房（默认 15）"
          value={draft.revokeMinutes}
          onChange={(v) => setDraft({ ...draft, revokeMinutes: v })}
          testId="rc-rule-revokeMinutes"
        />
      </div>

      <OvernightRules draft={draft.price} onChange={(price) => setDraft({ ...draft, price })} />

      <div className="border-t border-line pt-4">
        <Field label="零售与杂项能挂的分类" htmlFor="rc-rule-goods" hint="价目里这几个分类的项目能在房间里挂（香烟、扑克、清洁费……），多个用顿号分开">
          <Input id="rc-rule-goods" value={draft.goods} onChange={(e) => setDraft({ ...draft, goods: e.target.value })} data-testid="rc-rule-goods" />
        </Field>
      </div>

      {/* 店主 2026-12-16 JG12（5d-4）：规则页只留跟价钱无关的。原来的房费设置结账照旧按它收，门店打开「新房费计价」、5e 接上价格表以后才清，先收在这里 */}
      <details className="group rounded-lg border border-line" data-testid="rc-rule-legacy-fees">
        <summary className="tap relative cursor-pointer list-none px-3 py-2.5 text-[13.5px] font-semibold text-ink-2" data-testid="rc-rule-legacy-fees-toggle">
          原来的房费设置（结账照旧按这里；以后在价格表里配）
        </summary>
        <div className="space-y-4 border-t border-line px-3 py-3">
          <div className="grid gap-4 sm:grid-cols-3">
            <MinutesField
              id="rc-rule-freeAfterClockOffMinutes"
              label="下钟后免房费"
              hint="技师下钟后多少分钟内不收房间费用；填 0 下钟马上计（默认 15）"
              value={draft.freeAfterClockOffMinutes}
              onChange={(v) => setDraft({ ...draft, freeAfterClockOffMinutes: v })}
              testId="rc-rule-freeAfterClockOffMinutes"
            />
            <MinutesField
              id="rc-rule-auto-dirty"
              label="下钟后自动转待清"
              hint="房里客人的钟都做完了，过这么久自动按退房收尾、转待清；过夜的客人不动；填 0 不自动（默认 20）"
              value={draft.autoDirtyMinutes}
              onChange={(v) => setDraft({ ...draft, autoDirtyMinutes: v })}
              testId="rc-rule-auto-dirty"
            />
          </div>

          <RoomPriceRules draft={draft.price} onChange={(price) => setDraft({ ...draft, price })} />

          <div className="space-y-2 border-t border-line pt-4" data-testid="rc-rule-fees">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="flex-1 text-[14px] font-bold text-ink">房间按时间计费</h3>
              <Select
                fullWidth={false}
                className="w-40"
                value=""
                aria-label="给哪种业态加计费规则"
                disabled={freeTypes.length === 0}
                onChange={(e) =>
                  e.target.value && setDraft({ ...draft, roomFees: [...draft.roomFees, { businessType: e.target.value, enabled: true, feeItemId: null, minMinutes: '60', stepMinutes: 30, cap: '' }] })
                }
                data-testid="rc-rule-fee-add"
              >
                <option value="">{freeTypes.length ? '＋ 加一种业态' : '业态都设过了'}</option>
                {freeTypes.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
            </div>
            <p className="text-[12.5px] text-ink-3">
              计费从最后一位技师下钟、过了上面的免费时长开始，到退房为止；不足起步按起步，之后每个计费单位收一次（不足一个单位按一个单位）；价格是所选项目的每小时价。退房时记在先登记的那位客人的手牌上。没设的业态不收房费。开着上面「按导入的房间价格结房费」时，价目表里有这类房间价格的按价目表结，这里的规则不用。
            </p>
            {draft.roomFees.length === 0 ? (
              <p className="rounded-lg border border-dashed border-line-strong px-3 py-3 text-center text-[13px] text-ink-3">还没有设房间计费（默认不收房费）</p>
            ) : (
              draft.roomFees.map((f, i) => {
                const item = items.find((it) => it.id === f.feeItemId);
                return (
                  <div
                    key={f.businessType}
                    className="grid items-end gap-2 rounded-lg border border-line p-3 sm:grid-cols-[110px_minmax(0,1fr)_90px_100px_110px_auto]"
                    data-testid={`rc-rule-fee-${f.businessType}`}
                  >
                    <label className="flex items-center gap-2 text-[14px] font-bold">
                      <input
                        type="checkbox"
                        className="size-4 accent-pine"
                        checked={f.enabled}
                        onChange={(e) => setFee(i, { enabled: e.target.checked })}
                        aria-label={`${f.businessType}按时间计费`}
                        data-testid="rc-rule-fee-enabled"
                      />
                      {f.businessType}
                    </label>
                    <Field label="计费项目（每小时价）">
                      <Select value={f.feeItemId ?? ''} onChange={(e) => setFee(i, { feeItemId: e.target.value ? Number(e.target.value) : null })} data-testid="rc-rule-fee-item">
                        <option value="">选一个项目</option>
                        {items.map((it) => (
                          <option key={it.id} value={it.id}>
                            {it.catalogCode ? `${it.catalogCode} ` : ''}
                            {it.name} · {formatYuan(it.price)}/小时
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="起步（分钟）">
                      <Input inputMode="numeric" className="num" value={f.minMinutes} onChange={(e) => setFee(i, { minMinutes: digits(e.target.value) })} data-testid="rc-rule-fee-min" />
                    </Field>
                    <Field label="计费单位">
                      <Select value={f.stepMinutes} onChange={(e) => setFee(i, { stepMinutes: Number(e.target.value) })} data-testid="rc-rule-fee-step">
                        {ROOM_FEE_STEP_OPTIONS.map((m) => (
                          <option key={m} value={m}>
                            {m} 分钟
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="封顶（元）" hint={item ? undefined : '空 = 不封顶'}>
                      <MoneyInput value={f.cap} onChange={(e) => setFee(i, { cap: e.target.value })} placeholder="不封顶" data-testid="rc-rule-fee-cap" />
                    </Field>
                    <Button
                      variant="ghost"
                      icon={<Trash2 className="size-4" />}
                      aria-label={`删掉${f.businessType}的计费规则`}
                      onClick={() => setDraft({ ...draft, roomFees: draft.roomFees.filter((_, k) => k !== i) })}
                    />
                  </div>
                );
              })
            )}
            {types.length === 0 && (
              <Notice tone="info" icon={<Plus className="size-4" />} title="还没有「技师服务的房间」类的房型">
                先在「价格表」里建房型，再给业态设计费。
              </Notice>
            )}
          </div>
        </div>
      </details>
      {error && <Notice tone="error" title={error} data-testid="rc-rules-error" />}
    </Card>
  );
}

/** 虫洞位的业态那一格的说明：种类是虫洞的房型管的业态不用写在这里（2d，FJ21） */
const wormholeHint = (kindTypes: readonly string[]) =>
  kindTypes.length ? `多个用顿号分开；种类是虫洞的房型管的「${kindTypes.join('」「')}」不用写在这里，也算虫洞位` : '多个用顿号分开；也可以在价格表下面「原来的配置」的房型树里把房型的种类选成虫洞';

/** 「排房与清扫」：开单派钟、排房、清扫与虫洞 */
export function RoomArrangeRulesCard() {
  const catalog = useCatalog();
  const { q, draft, setDraft, busy, error, save } = useRulesCard(toArrange, '排房与清扫规则已保存');
  const [batchOpen, setBatchOpen] = useState(false);
  if (q.isPending || !draft) return <RulesLoading q={q} />;
  const items = (catalog.data?.items ?? []).filter((i) => i.active);
  const body = (): Partial<RoomCenterRules> => ({
    swapTechMinutes: minutes(draft.swapTechMinutes, '换技师时限'),
    tagCheck: draft.tagCheck,
    awaitTechAlertMinutes: minutes(draft.awaitTechAlertMinutes, '候排提醒'),
    capacityCheck: draft.capacityCheck,
    designatedIdleOnly: draft.designatedIdleOnly,
    wormhole: {
      businessTypes: splitList(draft.wormholeTypes),
      cleanWindows: draft.cleanWindows.map((w) => {
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(w.start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(w.end)) throw new Error('清洁时段写成 08:00–08:30 这样');
        return w;
      }),
      feeItemId: draft.wormholeFeeItemId,
    },
    ...fromQueueDraft(draft.queue, minutes),
  });

  return (
    <Card className="space-y-4 p-5" data-testid="room-center-arrange-rules">
      <div className="flex flex-wrap items-center gap-3">
        <SectionTitle className="flex-1">排房与清扫</SectionTitle>
        <Button variant="primary" className="h-11" loading={busy} onClick={() => void save(body)} data-testid="rc-arrange-save">
          保存
        </Button>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <MinutesField
          id="rc-rule-swapTechMinutes"
          label="换技师时限"
          hint="上钟后多少分钟内可以在房态中心换技师；0 是不让换"
          value={draft.swapTechMinutes}
          onChange={(v) => setDraft({ ...draft, swapTechMinutes: v })}
          testId="rc-rule-swapTechMinutes"
        />
        <MinutesField
          id="rc-rule-await"
          label="候排提醒"
          hint="先开房、还没排技师超过这么久，房态中心标红提醒前台；填 0 不提醒"
          value={draft.awaitTechAlertMinutes}
          onChange={(v) => setDraft({ ...draft, awaitTechAlertMinutes: v })}
          testId="rc-rule-await"
        />
      </div>

      <div className="space-y-3 border-t border-line pt-4" data-testid="rc-rule-crm-flow">
        <h3 className="text-[14px] font-bold text-ink">开单与排房</h3>
        <ConfirmCheck checked={draft.tagCheck} onChange={(v) => setDraft({ ...draft, tagCheck: v })}>
          技师到房核对手牌：房态中心开房、补排技师、加项目派出的钟，技师到客人跟前自己填对手牌号才开始计时，填错的拦下并提醒前台（店主定的固定环节，默认开）
        </ConfirmCheck>
        <ConfirmCheck checked={draft.capacityCheck} onChange={(v) => setDraft({ ...draft, capacityCheck: v })}>
          按房间核定人数拦：登记、同房加人、换房超过这间房的人数时拒绝（「已达房间人数上限」）；没填人数的房间不拦（默认开）
        </ConfirmCheck>
        <ConfirmCheck checked={draft.designatedIdleOnly} onChange={(v) => setDraft({ ...draft, designatedIdleOnly: v })}>
          点钟（指定技师）只能选当班、空闲的技师：在钟上、派了没到、暂离、没上牌的拒绝，请重新选；默认按轮钟排（默认开）
        </ConfirmCheck>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <p className="text-[12.5px] text-ink-3">默认全部房间参与自动排房（当前 {(q.data?.autoExcluded.length ?? 0) > 0 ? `有 ${q.data!.autoExcluded.length} 间设为不参加` : '全部参与'}）。</p>
          <Button size="sm" variant="secondary" icon={<SlidersHorizontal className="size-3.5" />} onClick={() => setBatchOpen(true)} data-testid="rc-arrange-auto-batch">
            批量设自动排房
          </Button>
        </div>
      </div>

      <VipQueueRules draft={draft.queue} onChange={(queue) => setDraft({ ...draft, queue })} />
      <InspectRules draft={draft.queue} onChange={(queue) => setDraft({ ...draft, queue })} />

      <div className="space-y-2 border-t border-line pt-4" data-testid="rc-rule-wormhole">
        <h3 className="text-[14px] font-bold text-ink">虫洞</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="虫洞位的业态" htmlFor="rc-rule-wormhole-types" hint={wormholeHint(q.data?.wormhole.kindTypes ?? [])}>
            <Input id="rc-rule-wormhole-types" value={draft.wormholeTypes} onChange={(e) => setDraft({ ...draft, wormholeTypes: e.target.value })} data-testid="rc-rule-wormhole-types" />
          </Field>
          <Field label="费用项目" hint="下单时挂到手牌上；不选是不收费">
            <Select
              value={draft.wormholeFeeItemId ?? ''}
              onChange={(e) => setDraft({ ...draft, wormholeFeeItemId: e.target.value ? Number(e.target.value) : null })}
              data-testid="rc-rule-wormhole-fee"
            >
              <option value="">不收费</option>
              {items.map((it) => (
                <option key={it.id} value={it.id}>
                  {it.catalogCode ? `${it.catalogCode} ` : ''}
                  {it.name} · {formatYuan(it.price)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="清洁时段" hint="每天这几段时间里没人的虫洞是待清（打扫），其余时间没人是空闲；跨零点的写成 23:00–01:00">
          <div className="flex flex-wrap items-center gap-2">
            {draft.cleanWindows.map((w, i) => (
              <span key={i} className="flex items-center gap-1" data-testid={`rc-rule-clean-${i}`}>
                <Input
                  type="time"
                  fullWidth={false}
                  className="w-28"
                  value={w.start}
                  onChange={(e) => setDraft({ ...draft, cleanWindows: draft.cleanWindows.map((x, k) => (k === i ? { ...x, start: e.target.value } : x)) })}
                  aria-label="开始"
                />
                –
                <Input
                  type="time"
                  fullWidth={false}
                  className="w-28"
                  value={w.end}
                  onChange={(e) => setDraft({ ...draft, cleanWindows: draft.cleanWindows.map((x, k) => (k === i ? { ...x, end: e.target.value } : x)) })}
                  aria-label="结束"
                />
                <Button size="sm" variant="ghost" onClick={() => setDraft({ ...draft, cleanWindows: draft.cleanWindows.filter((_, k) => k !== i) })} aria-label="删掉这一段">
                  删
                </Button>
              </span>
            ))}
            {draft.cleanWindows.length < MAX_CLEAN_WINDOWS && (
              <Button
                size="sm"
                variant="secondary"
                icon={<Plus className="size-3.5" />}
                onClick={() => setDraft({ ...draft, cleanWindows: [...draft.cleanWindows, { start: '08:00', end: '08:30' }] })}
                data-testid="rc-rule-clean-add"
              >
                加一段
              </Button>
            )}
          </div>
        </Field>
      </div>
      {error && <Notice tone="error" title={error} data-testid="rc-arrange-error" />}
      {batchOpen && <RoomAutoArrangeBatchDialog onClose={() => setBatchOpen(false)} />}
    </Card>
  );
}
