// 后台「项目与价格 → 门票」（店主 #31：男女宾、普通柜与 VIP 柜统一一套票价，每 12 小时跳一档）。
// 1205-00（店主 2026-12-05 新规则）：票种加「含哪几餐」「这张票吃这一餐的价」「时段票」；卡片上「按 2026-12-05 新规则设置」一键照规则表改
// （ticketRulesPreset.ts 算改哪几样，这里按顺序走现有接口，每一步照旧核权限、记审计）。
// 店主 2026-12-07：12 小时、24 小时拆成两种票种单独配置——每种票选「时长」（12 小时 / 24 小时 / 夜间时段），只填一个价、一个含几餐；
// 升级前的两档票种照旧，改它时选一种时长就拆开（另一种时长新增一个票种）。已经拆开配了的，不再给「按 2026-12-05 新规则设置」（它按两档写，会改回去）。
// 店主 2026-12-10（WQ1、WQ13，docs/PLAY_PASS.md）：时长加「6 小时 + 畅玩券」（没有纯 6 小时票，一定参与按实际定票种）；含餐的两句提示写明没勾的照价收。
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { isPassTicket, ticketFace, ticketPriceText, ticketWindowText, type TicketType } from '@shared/checkout';
import { MEAL_PERIOD_KEYS, MEAL_PERIOD_LABELS, type MealPeriodKey } from '@shared/dining-meals';
import type { DiningAdmin } from '@shared/dining';
import type { FrontdeskRules } from '@shared/frontdesk';
import type { GroupPackage } from '@shared/group-reception';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import { useCan } from '../../lib/session';
import { useTicketTypes } from '../frontdesk/queries';
import { cn } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, ConfirmCheck, Field, Input, MoneyInput, Notice, PendingBadge, SectionTitle, Segmented, Skeleton } from '../../components/ui';
import { rulesPresetPlan, type PresetStep } from './ticketRulesPreset';

/** 含餐自助（店主 2026-12-10，docs/PENDING_DECISIONS.md ZS4、WQ13）：「含几餐」留着，只看是不是 0；没勾的餐段照价收 */
const MEALS_HINT = '0 = 不含餐，吃了都照价收。不是 0 = 含下面勾的那几段：早餐、午餐、夜宵吃几顿都含，晚餐每张票含一顿；没勾的照价收';
const PERIODS_HINT = '勾上的才含，没勾的吃了照价收。一个都不勾 = 四餐都含';

const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const fromTime = (v: string) => {
  const [h, m] = v.split(':').map(Number);
  return Number.isInteger(h) && Number.isInteger(m) ? h! * 60 + m! : NaN;
};

export function TicketTypesCard() {
  const types = useTicketTypes(true);
  const can = useCan();
  const [editing, setEditing] = useState<TicketType | 'new' | null>(null);
  const [preset, setPreset] = useState(false);
  // 新规则要改票种（价目）、餐饮规则与前台规则（店铺设置）：两样权限都有的人才给按钮；已经按 12 / 24 小时拆开配了的不给（它按两档写）
  const split = !!types.data?.some((t) => t.hours);
  const canPreset = can('catalog.manage') && can('settings.manage') && !split;
  return (
    <Card className="p-5 lg:col-span-2" data-testid="ticket-types">
      <SectionTitle
        aside={
          <span className="flex flex-wrap justify-end gap-2">
            {canPreset && (
              <Button size="sm" variant="ghost" onClick={() => setPreset(true)} data-testid="ticket-rules-1205">
                按 2026-12-05 新规则设置
              </Button>
            )}
            <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
              新增票种
            </Button>
          </span>
        }
      >
        <span className="flex items-center gap-2">
          门票 <PendingBadge title="票价为店主 2026-10-27 #31 确认，2026-12-05 新规则见「按 2026-12-05 新规则设置」；1 米以下儿童免票为默认做法，含四餐门票的 24 小时档价待确认" />
        </span>
      </SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3" data-testid="ticket-types-hours-help">
        每种票选时长：6 小时（含畅玩券）、12 小时、24 小时票分开配，各填一个价。接待时为每位客人选票种，留存当时的票价；结账时 6 小时票只管在店 6 小时以内，超过换成 12 小时票，12 小时票超过换成 24
        小时票（参与按实际定票种的里取应收最少的，没有就按两张 12 小时算），满 24 小时另起一张。夜间票只能在时段里入场。跳档宽限在「手牌 → 前台规则」设置；畅玩券的规则在「价目与套餐 → 畅玩券」。
      </p>
      {/* 1206-03（店主 2026-12-06）：门票只在这里配，保存就是收银规则；全品类价目表不再管门票、夜间票、餐票，原来到「门店价格」的入口去掉 */}
      <p className="mt-1 text-[12.5px] font-semibold text-ink-2" data-testid="ticket-types-only-here">
        门票、夜间票只在这里配，保存就是收银规则；全品类价目表、消费项目里不再有门票。
      </p>
      {types.isPending ? (
        <Skeleton className="mt-3 h-24" />
      ) : (
        <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
          {types.data?.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                onClick={() => setEditing(t)}
                className={cn('flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left hover:bg-paper-2/60', !t.active && 'opacity-55')}
              >
                <span className="text-[14px] font-bold">{t.name}</span>
                {/* 门店的项目编码（店主 2026-12-11，PL2）：与「全品类价目表 → 门店价格」里那一行同一个，发了就不变 */}
                {t.itemCode && (
                  <span className="num text-[12px] text-ink-3" data-testid="ticket-type-code">
                    {t.itemCode}
                  </span>
                )}
                {t.isDefault && <Badge tone="pine">接待默认</Badge>}
                {!t.active && <Badge tone="neutral">已停用</Badge>}
                {t.autoPick && (t.price12h > 0 || t.price24h > 0) && <Badge tone="pine">按实际定票</Badge>}
                {isPassTicket(t) && <Badge tone="lake">含畅玩券</Badge>}
                {t.meals12h > 0 && (
                  <Badge tone="yuzu">
                    {/* 含餐自助（店主 2026-12-10，ZS4）：「含几餐」只看是不是 0，标签只写含哪几段 */}
                    含餐{t.mealPeriods.length > 0 ? `（${t.mealPeriods.map((k) => MEAL_PERIOD_LABELS[k]).join('、')}）` : '（四餐都含）'}
                  </Badge>
                )}
                {t.windowStart !== null && t.windowEnd !== null && <Badge tone="lake">时段票 {ticketWindowText({ start: t.windowStart, end: t.windowEnd })}</Badge>}
                {(Object.keys(t.mealPrices) as MealPeriodKey[]).map((k) => (
                  <Badge key={k} tone="neutral">
                    {MEAL_PERIOD_LABELS[k]} {formatYuan(t.mealPrices[k]!)}
                  </Badge>
                ))}
                <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-3">{t.note}</span>
                <span className="num text-[13px] font-bold text-ink-2" data-testid="ticket-type-price">
                  {ticketPriceText(t)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {editing && <TicketTypeDialog editing={editing} onClose={() => setEditing(null)} />}
      {preset && types.data && <RulesPresetDialog types={types.data} onClose={() => setPreset(false)} />}
    </Card>
  );
}

/** 时长：6 小时（含畅玩券）、12 / 24 小时票、夜间时段票；legacy 是升级前的两档票种（只在改它时出现） */
type Kind = '6' | '12' | '24' | 'window' | 'legacy';
const KIND_LABELS: Record<Kind, string> = { '6': '6 小时 + 畅玩券', '12': '12 小时', '24': '24 小时', window: '夜间时段', legacy: '原两档' };

/** 已有票种是哪一种：记了时长的照它；时段票；两档一样的（免票、原来按一个价卖的）当 24 小时票；别的是升级前的两档 */
function kindOf(t: TicketType | null): Kind {
  if (!t) return '12';
  if (t.hours) return String(t.hours) as Kind;
  if (t.windowStart !== null && t.windowEnd !== null) return 'window';
  return t.price12h === t.price24h && t.meals12h === t.meals24h ? '24' : 'legacy';
}

function TicketTypeDialog({ editing, onClose }: { editing: TicketType | 'new'; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const t = editing === 'new' ? null : editing;
  const legacy = kindOf(t) === 'legacy';
  const [kind, setKind] = useState<Kind>(kindOf(t));
  const [name, setName] = useState(t?.name ?? '');
  // 一个价、一个含几餐（12 / 24 小时票、夜间票）；两档的照旧两个价、两个含几餐
  const face = t ? (ticketFace(t) ?? { price: t.price12h, meals: t.meals12h }) : null;
  const [price, setPrice] = useState(face && !legacy ? centsToInput(face.price) : '');
  const [meals, setMeals] = useState(String(face && !legacy ? face.meals : 0));
  const [p12, setP12] = useState(t ? centsToInput(t.price12h) : '');
  const [p24, setP24] = useState(t ? centsToInput(t.price24h) : '');
  const [note, setNote] = useState(t?.note ?? '');
  const [active, setActive] = useState(t?.active ?? true);
  const [isDefault, setIsDefault] = useState(t?.isDefault ?? false);
  const [sort, setSort] = useState(String(t?.sortOrder ?? 50));
  // 1206-07：参与「按实际定票种」；新增的默认勾上（12 小时票超时要有 24 小时票可换）；6 小时票一定参与（WQ1）
  const [autoPickRaw, setAutoPick] = useState(t ? (t.autoPick ?? false) : true);
  // 8.2.8：含几餐（餐厅入口登记时抵扣）
  const [m12, setM12] = useState(String(t?.meals12h ?? 0));
  const [m24, setM24] = useState(String(t?.meals24h ?? 0));
  // 1205-00：含的餐限哪几段（都不选 = 哪一段都算）、这张票吃哪一段收多少（空着照餐段价）、时段票
  const [periods, setPeriods] = useState<MealPeriodKey[]>(t?.mealPeriods ?? []);
  const [own, setOwn] = useState<Record<MealPeriodKey, string>>(() => {
    const m = t?.mealPrices ?? {};
    return Object.fromEntries(MEAL_PERIOD_KEYS.map((k) => [k, m[k] !== undefined ? centsToInput(m[k]) : ''])) as Record<MealPeriodKey, string>;
  });
  const [wStart, setWStart] = useState(t?.windowStart ?? 21 * 60);
  const [wEnd, setWEnd] = useState(t?.windowEnd ?? 11 * 60);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const windowed = kind === 'window';
  const six = kind === '6';
  const autoPick = six || autoPickRaw;
  const one = kind !== 'legacy';
  const cOne = parseYuan(price || '0');
  const c12 = parseYuan(p12 || '0');
  const c24 = parseYuan(p24 || '0');
  const ownCents = MEAL_PERIOD_KEYS.map((k) => [k, own[k].trim() ? parseYuan(own[k]) : undefined] as const);
  // 两档的改成一种时长：价与含几餐照原来那一档填上（已经是一种时长的不动）
  const pickKind = (k: Kind) => {
    if (kind === 'legacy' && k !== 'legacy') {
      setPrice(k === '24' ? p24 : p12);
      setMeals(k === '24' ? m24 : m12);
    }
    setKind(k);
  };
  const priceProblem = one
    ? cOne === null
      ? '价格格式不正确'
      : six && cOne === 0
        ? '6 小时票含畅玩券，票价要大于 0'
        : null
    : c12 === null || c24 === null
      ? '价格格式不正确'
      : c24 < c12
        ? '24 小时档不能低于 12 小时档'
        : null;
  const problem = !name.trim()
    ? '请填写名称'
    : (priceProblem ??
      (ownCents.some(([, c]) => c === null || c === 0)
        ? '这张票吃这一餐的价要填大于 0 的金额（不另定价的留空）'
        : windowed && (Number.isNaN(wStart) || Number.isNaN(wEnd) || wStart === wEnd)
          ? '夜间时段的开始和结束要填好，且不能是同一时间'
          : null));
  const togglePeriod = (k: MealPeriodKey) => setPeriods((ps) => (ps.includes(k) ? ps.filter((x) => x !== k) : MEAL_PERIOD_KEYS.filter((x) => x === k || ps.includes(x))));
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const mealsOne = Math.min(9, Number(meals) || 0);
      // 12 / 24 小时票只给一个价、一个含几餐（服务端照 ticketTiers 存两档）；夜间票两档一样；两档的照旧
      const prices =
        kind === '6' || kind === '12' || kind === '24'
          ? { hours: Number(kind), price: cOne, meals: mealsOne }
          : kind === 'window'
            ? { hours: null, price12h: cOne, price24h: cOne, meals12h: mealsOne, meals24h: mealsOne }
            : { hours: null, price12h: c12, price24h: c24, meals12h: Math.min(9, Number(m12) || 0), meals24h: Math.min(9, Number(m24) || 0) };
      const body = {
        name: name.trim(),
        ...prices,
        note: note.trim(),
        active,
        isDefault: active && isDefault,
        sortOrder: Number(sort) || 0,
        mealPeriods: periods,
        mealPrices: Object.fromEntries(ownCents.filter(([, c]) => c !== undefined)),
        windowStart: windowed ? wStart : null,
        windowEnd: windowed ? wEnd : null,
        autoPick,
      };
      if (t) await api.put(`/api/frontdesk/ticket-types/${t.id}`, body);
      else await api.post('/api/frontdesk/ticket-types', body);
      void qc.invalidateQueries({ queryKey: ['frontdesk', 'ticket-types'] });
      toast({ tone: 'success', title: `已保存票种「${body.name}」`, body: '改价只影响之后选定这一票种的客人' });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const kinds: Kind[] = legacy ? ['6', '12', '24', 'window', 'legacy'] : ['6', '12', '24', 'window'];
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={t ? `修改票种「${t.name}」` : '新增票种'}
      description="已在店的客人按接待时留存的票价结账，改价不影响他们"
      width="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" disabled={!!problem} loading={busy} onClick={() => void save()} data-testid="ticket-type-save">
            保存
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="名称" className="sm:col-span-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={32} aria-label="票种名称" />
        </Field>
        <Field
          label="时长"
          className="sm:col-span-2"
          hint={
            kind === '6'
              ? '6 小时浴票一定含畅玩券（价目表「畅玩卷」），没有纯 6 小时票；只管在店 6 小时以内，超过换成 12 小时票（吃了饭换含餐的），玩了娱乐另收一张畅玩券、没玩不收'
              : kind === '12'
                ? '只管在店 12 小时以内；超过换成 24 小时票（参与按实际定票种的里取应收最少的，没有就按两张 12 小时算）'
                : kind === '24'
                  ? '不满 12 小时也是这个价；满 24 小时另起一张'
                  : kind === 'window'
                    ? '只能在时段里入场；入场、离场都在时段里按一口价，过了时段按别的票算'
                    : `升级前的两档票种（12 小时 ${formatYuan(t?.price12h ?? 0)} · 24 小时 ${formatYuan(t?.price24h ?? 0)}）；选 12 或 24 小时就拆开，另一种时长再新增一个票种`
          }
        >
          <Segmented<Kind> value={kind} onChange={pickKind} ariaLabel="时长" options={kinds.map((k) => ({ value: k, label: KIND_LABELS[k] }))} className="w-full sm:w-auto" />
        </Field>
        {one ? (
          <>
            <Field label={windowed ? '一口价（元）' : six ? '套餐价（元）' : '票价（元）'} hint={six ? '门票 + 畅玩券一个价；报表里拆成畅玩券（照价目表）与门票' : '免票填 0'}>
              <MoneyInput value={price} onChange={(e) => setPrice(e.target.value)} aria-label="票价" data-testid="ticket-price" />
            </Field>
            <Field label="含几餐" hint={MEALS_HINT}>
              <Input value={meals} onChange={(e) => setMeals(e.target.value.replace(/\D/g, '').slice(0, 1))} inputMode="numeric" className="num w-16" aria-label="含几餐" data-testid="ticket-meals" />
            </Field>
          </>
        ) : (
          <>
            <Field label="12 小时档（元）" hint="免票填 0">
              <MoneyInput value={p12} onChange={(e) => setP12(e.target.value)} aria-label="12 小时档价格" />
            </Field>
            <Field label="24 小时档（元）">
              <MoneyInput value={p24} onChange={(e) => setP24(e.target.value)} aria-label="24 小时档价格" />
            </Field>
            <Field label="含几餐（12 小时档 / 24 小时档）" hint={MEALS_HINT} className="sm:col-span-2">
              <span className="flex items-center gap-2">
                <Input
                  value={m12}
                  onChange={(e) => setM12(e.target.value.replace(/\D/g, '').slice(0, 1))}
                  inputMode="numeric"
                  className="num w-16"
                  aria-label="12 小时档含几餐"
                  data-testid="ticket-meals-12h"
                />
                <span className="text-ink-3">/</span>
                <Input
                  value={m24}
                  onChange={(e) => setM24(e.target.value.replace(/\D/g, '').slice(0, 1))}
                  inputMode="numeric"
                  className="num w-16"
                  aria-label="24 小时档含几餐"
                  data-testid="ticket-meals-24h"
                />
              </span>
            </Field>
          </>
        )}
        {windowed && (
          <Field label="夜间时段" className="sm:col-span-2">
            <div className="flex flex-wrap items-center gap-2" data-testid="ticket-window">
              <Input type="time" value={Number.isNaN(wStart) ? '' : toTime(wStart)} onChange={(e) => setWStart(fromTime(e.target.value))} className="num h-9 w-28" aria-label="时段票开始" />
              <span className="text-ink-3">–</span>
              <Input type="time" value={Number.isNaN(wEnd) ? '' : toTime(wEnd)} onChange={(e) => setWEnd(fromTime(e.target.value))} className="num h-9 w-28" aria-label="时段票结束" />
              {!Number.isNaN(wStart) && !Number.isNaN(wEnd) && wStart !== wEnd && <span className="text-[12.5px] text-ink-3">{ticketWindowText({ start: wStart, end: wEnd })}</span>}
            </div>
          </Field>
        )}
        <Field label="说明（选填）" className="sm:col-span-2">
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={100} aria-label="说明" />
        </Field>
        <Field label="排序">
          <Input value={sort} onChange={(e) => setSort(e.target.value.replace(/\D/g, ''))} inputMode="numeric" className="num" aria-label="排序" />
        </Field>
        <Field label="含哪几餐" hint={PERIODS_HINT} className="sm:col-span-2">
          <div className="flex flex-wrap gap-2" data-testid="ticket-meal-periods">
            {MEAL_PERIOD_KEYS.map((k) => {
              const on = periods.includes(k);
              return (
                <button
                  key={k}
                  type="button"
                  role="switch"
                  aria-checked={on}
                  onClick={() => togglePeriod(k)}
                  className={cn('tap relative h-9 rounded-full border px-3.5 text-[13px] font-semibold', on ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-card text-ink-2')}
                >
                  {on ? '✓ ' : ''}
                  {MEAL_PERIOD_LABELS[k]}
                </button>
              );
            })}
          </div>
        </Field>
        <Field label="这张票吃这一餐的价（元）" hint="票不含这一餐（或含的吃满了）时收多少，例如含餐门票的晚餐 299；空着照「餐饮规则」里那一段的价" className="sm:col-span-2">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {MEAL_PERIOD_KEYS.map((k) => (
              <label key={k} className="flex items-center gap-1.5 text-[13px]">
                <span className="w-9 shrink-0 font-semibold">{MEAL_PERIOD_LABELS[k]}</span>
                <MoneyInput
                  value={own[k]}
                  onChange={(e) => setOwn((o) => ({ ...o, [k]: e.target.value }))}
                  placeholder="照餐段价"
                  aria-label={`这张票吃${MEAL_PERIOD_LABELS[k]}的价`}
                  data-testid={`ticket-meal-price-${k}`}
                />
              </label>
            ))}
          </div>
        </Field>
      </div>
      <div className="mt-3 space-y-2">
        {six ? (
          <p className="text-[13px] text-ink-2" data-testid="ticket-six-autopick">
            6 小时票一定参与按实际定票种：在店超过 6 小时，结账时换成 12 小时（或 24 小时）的票。
          </p>
        ) : (
          <ConfirmCheck checked={autoPick} onChange={setAutoPick}>
            参与按实际定票种：结账时在勾了的票种里，按吃了哪几餐、在店多久、几点进出取应收最少的那一种（免票勾了也不参与）
          </ConfirmCheck>
        )}
        <ConfirmCheck checked={active} onChange={setActive}>
          启用
        </ConfirmCheck>
        <ConfirmCheck checked={isDefault && active} onChange={(v) => setIsDefault(v)}>
          接待时默认选中
        </ConfirmCheck>
      </div>
      {problem && <p className="mt-2 text-[13px] text-clay">{problem}</p>}
      {error && <Notice tone="error" title={error} className="mt-3" />}
    </Dialog>
  );
}

/**
 * 读现在的设置、列出要改的几样，确认以后按顺序走现有接口（一步失败就停，已改的写明；改完重新取数，再按一次只改剩下的）。
 * 团队套餐取不到（没有团队接待的权限）的不停用全日自助餐，写明原因
 */
function RulesPresetDialog({ types, onClose }: { types: TicketType[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const dining = useQuery({ queryKey: ['admin', 'dining'], queryFn: () => api.get<DiningAdmin>('/api/admin/dining') });
  const rules = useQuery({ queryKey: ['frontdesk', 'rules'], queryFn: () => api.get<FrontdeskRules>('/api/frontdesk/rules') });
  const packages = useQuery({ queryKey: ['group-packages', false], queryFn: () => api.get<GroupPackage[]>('/api/group-packages'), retry: false });
  const [done, setDone] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadError = dining.error ?? rules.error;
  const plan = useMemo<{ steps: PresetStep[]; notes: string[] } | null>(
    () =>
      dining.data && rules.data && !packages.isPending
        ? rulesPresetPlan({
            types,
            mealPeriods: dining.data.rules.mealPeriods,
            graceMinutes: rules.data.overtimeGraceMinutes,
            serviceFeeBp: rules.data.serviceFeeBp,
            packages: packages.data ?? null,
          })
        : null,
    [types, dining.data, rules.data, packages.isPending, packages.data],
  );
  const apply = async () => {
    if (!plan) return;
    setBusy(true);
    setError(null);
    const ok: string[] = [];
    try {
      for (const s of plan.steps) {
        if (s.method === 'post') await api.post(s.url, s.body);
        else await api.put(s.url, s.body);
        ok.push(s.label);
        setDone([...ok]);
      }
      toast({ tone: 'success', title: '已按 2026-12-05 新规则设置', body: `改了 ${ok.length} 项；已在店的客人照接待时留存的票价结账` });
      onClose();
    } catch (e) {
      setError(`第 ${ok.length + 1} 项没改成：${errorMessage(e)}。${ok.length ? `前 ${ok.length} 项已经改好；` : ''}处理后再按一次「按 2026-12-05 新规则设置」，只改剩下的`);
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ['frontdesk', 'ticket-types'] });
      void qc.invalidateQueries({ queryKey: ['frontdesk', 'rules'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'dining'] });
    }
  };
  const count = plan?.steps.length ?? 0;
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title="按 2026-12-05 新规则设置门票与餐段"
      description="店主 2026-12-05 的门票与餐票规则（以新版为准）；逐项走票种、餐饮规则、前台规则的保存，都记审计。已在店的客人照接待时留存的票价结账"
      width="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {count ? '先不改' : '关闭'}
          </Button>
          {count > 0 && (
            <Button variant="primary" loading={busy} onClick={() => void apply()} data-testid="ticket-rules-1205-apply">
              按新规则改这 {count} 项
            </Button>
          )}
        </>
      }
    >
      {loadError ? (
        <Notice tone="error" title={`取不到现在的设置：${errorMessage(loadError)}`} />
      ) : !plan ? (
        <Skeleton className="h-32" />
      ) : (
        <div className="space-y-3" data-testid="ticket-rules-1205-plan">
          {count === 0 ? (
            <Notice tone="success" title="已经是 2026-12-05 的新规则了，没有要改的" />
          ) : (
            <ol className="list-decimal space-y-1.5 pl-5 text-[13px] leading-6">
              {plan.steps.map((s) => (
                <li key={s.url + s.label} className={cn(done.includes(s.label) && 'text-pine')}>
                  {done.includes(s.label) ? '✓ ' : ''}
                  {s.label}
                </li>
              ))}
            </ol>
          )}
          {plan.notes.map((n) => (
            <Notice key={n} tone="warning" title={n} />
          ))}
          <p className="text-[12.5px] text-ink-3">
            待确认：含四餐门票的 24 小时档（规则表只给了 12 小时 998，先填 1198）；夜间票过了 11:00 按第二段（24 小时档 599）算；不单独计费的早餐、午餐、夜宵记的原价照原来的餐费。
          </p>
          {error && <Notice tone="error" title={error} />}
        </div>
      )}
    </Dialog>
  );
}
