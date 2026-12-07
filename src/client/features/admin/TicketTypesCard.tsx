// 后台「项目与价格 → 门票」（店主 #31：男女宾、普通柜与 VIP 柜统一一套票价，每 12 小时跳一档）。
// 1205-00（店主 2026-12-05 新规则）：票种加「含哪几餐」「这张票吃这一餐的价」「时段票」；卡片上「按 2026-12-05 新规则设置」一键照规则表改
// （ticketRulesPreset.ts 算改哪几样，这里按顺序走现有接口，每一步照旧核权限、记审计）。
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { ticketWindowText, type TicketType } from '@shared/checkout';
import { MEAL_PERIOD_KEYS, MEAL_PERIOD_LABELS, type MealPeriodKey } from '@shared/dining-meals';
import type { DiningAdmin } from '@shared/dining';
import type { FrontdeskRules } from '@shared/frontdesk';
import type { GroupPackage } from '@shared/group-reception';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import { useCan } from '../../lib/session';
import { useTicketTypes } from '../frontdesk/queries';
import { cn } from '../../lib/utils';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, ConfirmCheck, Field, Input, MoneyInput, Notice, PendingBadge, SectionTitle, Skeleton } from '../../components/ui';
import { rulesPresetPlan, type PresetStep } from './ticketRulesPreset';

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
  // 新规则要改票种（价目）、餐饮规则与前台规则（店铺设置）：两样权限都有的人才给按钮
  const canPreset = can('catalog.manage') && can('settings.manage');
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
      <p className="mt-1 text-[12.5px] text-ink-3">
        接待时为每位客人选票种，留存当时的票价；离店结账按在店时长计算：每 12 小时一段，票价 = 24 小时档 × 整天数 + 剩余半天时再加一个 12 小时档（例：499 → 599 → 1098 →
        1198）。时段票（夜间票）只能在时段里入场，第一段到时段结束为止。跳档宽限在「手牌 → 前台规则」设置。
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
                {t.isDefault && <Badge tone="pine">接待默认</Badge>}
                {!t.active && <Badge tone="neutral">已停用</Badge>}
                {t.autoPick && (t.price12h > 0 || t.price24h > 0) && <Badge tone="pine">按实际定票</Badge>}
                {t.meals12h > 0 && (
                  <Badge tone="yuzu">
                    含餐 {t.meals12h} / {t.meals24h}
                    {t.mealPeriods.length > 0 && `（${t.mealPeriods.map((k) => MEAL_PERIOD_LABELS[k]).join('、')}）`}
                  </Badge>
                )}
                {t.windowStart !== null && t.windowEnd !== null && <Badge tone="lake">时段票 {ticketWindowText({ start: t.windowStart, end: t.windowEnd })}</Badge>}
                {(Object.keys(t.mealPrices) as MealPeriodKey[]).map((k) => (
                  <Badge key={k} tone="neutral">
                    {MEAL_PERIOD_LABELS[k]} {formatYuan(t.mealPrices[k]!)}
                  </Badge>
                ))}
                <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-3">{t.note}</span>
                <span className="num text-[13px] text-ink-2">
                  {t.price12h || t.price24h ? (
                    <>
                      12 小时 <Money cents={t.price12h} className="font-bold" /> · 24 小时 <Money cents={t.price24h} className="font-bold" />
                    </>
                  ) : (
                    '免票'
                  )}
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

function TicketTypeDialog({ editing, onClose }: { editing: TicketType | 'new'; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const t = editing === 'new' ? null : editing;
  const [name, setName] = useState(t?.name ?? '');
  const [p12, setP12] = useState(t ? centsToInput(t.price12h) : '');
  const [p24, setP24] = useState(t ? centsToInput(t.price24h) : '');
  const [note, setNote] = useState(t?.note ?? '');
  const [active, setActive] = useState(t?.active ?? true);
  const [isDefault, setIsDefault] = useState(t?.isDefault ?? false);
  const [sort, setSort] = useState(String(t?.sortOrder ?? 50));
  // 1206-07：参与「按实际定票种」
  const [autoPick, setAutoPick] = useState(t?.autoPick ?? false);
  // 8.2.8：含几餐（餐厅入口登记时抵扣）
  const [m12, setM12] = useState(String(t?.meals12h ?? 0));
  const [m24, setM24] = useState(String(t?.meals24h ?? 0));
  // 1205-00：含的餐限哪几段（都不选 = 哪一段都算）、这张票吃哪一段收多少（空着照餐段价）、时段票
  const [periods, setPeriods] = useState<MealPeriodKey[]>(t?.mealPeriods ?? []);
  const [own, setOwn] = useState<Record<MealPeriodKey, string>>(() => {
    const m = t?.mealPrices ?? {};
    return Object.fromEntries(MEAL_PERIOD_KEYS.map((k) => [k, m[k] !== undefined ? centsToInput(m[k]) : ''])) as Record<MealPeriodKey, string>;
  });
  const [windowed, setWindowed] = useState(t?.windowStart !== null && t?.windowStart !== undefined);
  const [wStart, setWStart] = useState(t?.windowStart ?? 21 * 60);
  const [wEnd, setWEnd] = useState(t?.windowEnd ?? 11 * 60);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const c12 = parseYuan(p12 || '0');
  const c24 = parseYuan(p24 || '0');
  const ownCents = MEAL_PERIOD_KEYS.map((k) => [k, own[k].trim() ? parseYuan(own[k]) : undefined] as const);
  const problem = !name.trim()
    ? '请填写名称'
    : c12 === null || c24 === null
      ? '价格格式不正确'
      : c24 < c12
        ? '24 小时档不能低于 12 小时档'
        : ownCents.some(([, c]) => c === null || c === 0)
          ? '这张票吃这一餐的价要填大于 0 的金额（不另定价的留空）'
          : windowed && (Number.isNaN(wStart) || Number.isNaN(wEnd) || wStart === wEnd)
            ? '时段票的开始和结束要填好，且不能是同一时间'
            : null;
  const togglePeriod = (k: MealPeriodKey) => setPeriods((ps) => (ps.includes(k) ? ps.filter((x) => x !== k) : MEAL_PERIOD_KEYS.filter((x) => x === k || ps.includes(x))));
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = {
        name: name.trim(),
        price12h: c12,
        price24h: c24,
        note: note.trim(),
        active,
        isDefault: active && isDefault,
        sortOrder: Number(sort) || 0,
        meals12h: Math.min(9, Number(m12) || 0),
        meals24h: Math.min(9, Number(m24) || 0),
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
        <Field label="12 小时档（元）" hint="免票填 0">
          <MoneyInput value={p12} onChange={(e) => setP12(e.target.value)} aria-label="12 小时档价格" />
        </Field>
        <Field label="24 小时档（元）">
          <MoneyInput value={p24} onChange={(e) => setP24(e.target.value)} aria-label="24 小时档价格" />
        </Field>
        <Field label="说明（选填）" className="sm:col-span-2">
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={100} aria-label="说明" />
        </Field>
        <Field label="排序">
          <Input value={sort} onChange={(e) => setSort(e.target.value.replace(/\D/g, ''))} inputMode="numeric" className="num" aria-label="排序" />
        </Field>
        <Field label="含几餐（12 小时档 / 24 小时档）" hint="餐厅入口登记时抵扣成 0；0 = 不含餐">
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
        <Field label="含哪几餐" hint="含的那几餐只能在这几段里吃；都不选 = 哪一餐都算" className="sm:col-span-2">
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
        <ConfirmCheck checked={windowed} onChange={setWindowed}>
          时段票（例如夜间票）：只能在这段时间里入场、开票；门票第一段到结束的那一刻为止，之后每 12 小时一段
        </ConfirmCheck>
        {windowed && (
          <div className="flex flex-wrap items-center gap-2 pl-1" data-testid="ticket-window">
            <Input type="time" value={Number.isNaN(wStart) ? '' : toTime(wStart)} onChange={(e) => setWStart(fromTime(e.target.value))} className="num h-9 w-28" aria-label="时段票开始" />
            <span className="text-ink-3">–</span>
            <Input type="time" value={Number.isNaN(wEnd) ? '' : toTime(wEnd)} onChange={(e) => setWEnd(fromTime(e.target.value))} className="num h-9 w-28" aria-label="时段票结束" />
            {!Number.isNaN(wStart) && !Number.isNaN(wEnd) && wStart !== wEnd && <span className="text-[12.5px] text-ink-3">{ticketWindowText({ start: wStart, end: wEnd })}</span>}
          </div>
        )}
        <ConfirmCheck checked={autoPick} onChange={setAutoPick}>
          参与按实际定票种：结账时在勾了的票种里，按吃了哪几餐、在店多久、几点进出取应收最少的那一种（免票勾了也不参与）
        </ConfirmCheck>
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
