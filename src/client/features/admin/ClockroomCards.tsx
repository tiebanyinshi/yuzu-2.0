// 后台「技师」里的钟房与轮钟规则、技师提成（v0.7.1）。两类规则都只有店主能改；提成每次保存是一个新版本，
// 按结账时刻取当时的版本，改规则不影响已经结了的钟。

import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import {
  AFTER_DESIGNATED_LABELS,
  AFTER_ROTATION_LABELS,
  boardUnitOf,
  COMMISSION_OVERRUN_MINUTES,
  DEFAULT_CLOCKROOM_RULES,
  MAX_PREP_MINUTES,
  PREP_OVERDUE,
  PREP_OVERDUE_LABELS,
  TECH_COMMISSION_TIERS,
  type PrepOverdue,
  type TechCommissionTier,
  describeCommissionBase,
  describePerMinute,
  isV2Commission,
  isV3Commission,
  lineCommission,
  minuteBoardOf,
  tangqiMinutePreset,
  unboardedItems,
  type ClockroomRules,
  type CommissionBase,
  type CommissionRules,
  type CommissionSettings,
  type PerMinuteRules,
} from '@shared/clockroom';
import { parseYuan } from '@shared/money';
import { TECH_TIER_LABELS, type TechnicianAdmin } from '@shared/technicians';
import { api } from '../../lib/api';
import { useCatalog } from '../../lib/queries';
import { useCan } from '../../lib/session';
import { cn, formatDateTime } from '../../lib/utils';
import { Money } from '../../components/Money';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, PendingBadge, SectionTitle, Segmented, Select, Skeleton } from '../../components/ui';
import { fromMinuteDraft, PerMinuteEditor, toMinuteDraft, type PerMinuteDraft } from './PerMinuteEditor';
import { AddButton, OnOffSwitch, RuleRow, optionList } from './formParts';
import { useSaving } from './useSaving';

const adminKey = ['admin', 'technicians'] as const;

export function ClockroomRulesCard() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const admin = useQuery({ queryKey: adminKey, queryFn: () => api.get<TechnicianAdmin>('/api/admin/technicians') });
  const [draft, setDraft] = useState<ClockroomRules | null>(null);
  const { busy, error, run } = useSaving();
  if (admin.data && !draft) setDraft(admin.data.clockroomRules);
  if (!draft || !admin.data) return <Skeleton className="h-56" />;
  const editable = can('settings.manage');
  const dirty = JSON.stringify(draft) !== JSON.stringify(admin.data.clockroomRules);
  const set = (patch: Partial<ClockroomRules>) => editable && setDraft({ ...draft, ...patch });
  const num = (v: string, min: number, max: number) => Math.min(max, Math.max(min, Number.parseInt(v || '0', 10) || 0));

  const save = () =>
    run(async () => {
      const next = await api.put<TechnicianAdmin>('/api/admin/technicians/clockroom-rules', draft);
      qc.setQueryData(adminKey, next);
      setDraft(next.clockroomRules);
      await qc.invalidateQueries({ queryKey: ['clockroom'] });
      toast({ tone: 'success', title: '钟房与轮钟规则已保存', body: '之后的派钟、下钟、退钟按新规则排位。' });
    });

  /** 一格整数：只收 min–max */
  const intInput = (
    key: 'rejectEndAfter' | 'singleClockMaxMinutes' | 'defaultMinutes' | 'remindMinutes' | 'changeItemMinutes' | 'callLateMinutes' | 'overrunMinutes' | 'prepMinutes',
    min: number,
    max: number,
    width: string,
    label: string,
    testId?: string,
    locked = !editable,
  ) => (
    <Input
      value={String(draft[key])}
      inputMode="numeric"
      disabled={locked}
      onChange={(e) => set({ [key]: num(e.target.value, min, max) })}
      fullWidth={false}
      className={cn('num h-9', width)}
      aria-label={label}
      data-testid={testId}
    />
  );
  const row = (label: string, hint: string, control: React.ReactNode) => (
    <RuleRow
      label={label}
      hint={hint}
      badge={
        <>
          {' '}
          <PendingBadge title="按汤泉、足浴行业常见做法先定的默认，待店主确认" />
        </>
      }
    >
      {control}
    </RuleRow>
  );

  return (
    <Card className="p-5" data-testid="clockroom-rules-card">
      <SectionTitle aside={!editable && <Badge>只有店主能改</Badge>}>钟房与轮钟规则</SectionTitle>
      <div className="mt-1 divide-y divide-line/70">
        {row(
          '轮钟排到队尾',
          '技师按上牌先后排队，轮钟派给排在第一位、空闲的技师。',
          <Segmented
            ariaLabel="轮钟排到队尾"
            value={draft.afterRotation}
            onChange={(v) => set({ afterRotation: v })}
            options={(['dispatch', 'finish'] as const).map((v) => ({ value: v, label: AFTER_ROTATION_LABELS[v], disabled: !editable }))}
            className="flex-wrap"
          />,
        )}
        {row(
          '点钟后的排位',
          '客人点名（指定挑选）的钟会不会占技师的轮次。加钟记在原钟单上，不算新的点钟、排位不动。',
          <Segmented
            ariaLabel="点钟后的排位"
            value={draft.afterDesignated}
            onChange={(v) => set({ afterDesignated: v })}
            options={(['rotation', 'finish', 'keep', 'passed', 'end'] as const).map((v) => ({ value: v, label: AFTER_DESIGNATED_LABELS[v], disabled: !editable }))}
            className="flex-wrap"
          />,
        )}
        {row(
          '被退钟、取消派钟',
          '客人不满意换技师（退钟）或还没上钟就取消时，技师回到派钟前的位置；连续被退钟到次数排到队尾（0 为不排）。',
          <div className="flex flex-wrap items-center gap-2">
            <OnOffSwitch ariaLabel="被退钟回原位" value={draft.rejectKeepsPlace} onChange={(on) => set({ rejectKeepsPlace: on })} on="回到原位" off="不回原位" disabled={!editable} />
            <span className="text-[13px] text-ink-3">连续</span>
            {intInput('rejectEndAfter', 0, 20, 'w-14', '连续被退钟次数')}
            <span className="text-[13px] text-ink-3">次排到队尾</span>
          </div>,
        )}
        {row(
          '休息回牌',
          '休息、离岗后回来上牌的位置。',
          <OnOffSwitch ariaLabel="休息回牌" value={draft.backToEnd} onChange={(on) => set({ backToEnd: on })} on="排到队尾" off="回到原位" disabled={!editable} />,
        )}
        {row(
          '轮钟跳过排第一的技师',
          '客人要女技师、技师不会做等原因改派时，被跳过的技师不动牌；原因记进钟房日志，排钟是否公平可以查。',
          <OnOffSwitch ariaLabel="轮钟跳过要写原因" value={draft.skipNeedsReason} onChange={(on) => set({ skipNeedsReason: on })} on="必须写原因" off="不用写" disabled={!editable} />,
        )}
        {row(
          '点钟选了正忙的技师',
          '客人点名的技师正在上钟、或者派了还没到房：先说前面还有几位、大约几点轮到，确认客人愿意等才排上。',
          <OnOffSwitch ariaLabel="点钟选了正忙的技师先问" value={draft.askQueued} onChange={(on) => set({ askQueued: on })} on="先问一句" off="直接排上" disabled={!editable} />,
        )}
        {row(
          '加钟',
          '原技师继续做；记为点钟时按点钟算提成（客人选了继续让这位技师做）。',
          <OnOffSwitch ariaLabel="加钟记为点钟" value={draft.extensionAsDesignated} onChange={(on) => set({ extensionAsDesignated: on })} on="记为点钟" off="按原上钟方式" disabled={!editable} />,
        )}
        {row(
          '单双钟加钟规则',
          `项目标了单钟 / 双钟的按标的：单钟只能整个项目加（原价、原时长），双钟可以「加单钟」= 半个项目（原价一半、时长一半）或「加双钟」= 整个项目。没标钟型的按时长分（默认 70 分钟）：≤ ${draft.singleClockMaxMinutes} 分钟为单钟，> ${draft.singleClockMaxMinutes} 分钟为双钟。加钟按客人原来做的档位（专业 / 资深）计价。`,
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-3">
            单钟上限（含）
            {intInput('singleClockMaxMinutes', 10, 240, 'w-16', '单双钟分界分钟数', 'rules-single-clock-max')}
            分钟（超过此分钟为双钟）
          </div>,
        )}
        {row(
          '上钟计时',
          '项目里没写时长时一钟按多少分钟；快到钟提前几分钟在钟房提醒。',
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-3">
            一钟
            {intInput('defaultMinutes', 10, 240, 'w-16', '一钟分钟数')}
            分钟，提前
            {intInput('remindMinutes', 0, 60, 'w-14', '提前提醒分钟数')}
            分钟提醒
          </div>,
        )}
        {row(
          '换项目',
          '上钟后多少分钟内可以换项目（还没上钟的随时可以换）；换到原技师做不了的项目，原技师回到原来的排位。',
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-3">
            上钟
            {intInput('changeItemMinutes', 0, 120, 'w-16', '换项目的时限分钟数')}
            分钟内
          </div>,
        )}
        {row(
          '超时',
          '技师 12.02：叫号（派钟）后多少分钟还没到房算准备超时，钟房「叫号记录」标红；过了计划时长再多做多少分钟才下钟算下钟超时。两种都进「技师业绩 → 超时统计」。',
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-3">
            叫号
            {intInput('callLateMinutes', 1, 60, 'w-14', '叫号超时分钟数', 'rules-call-late')}
            分钟没到房；超出计划
            {intInput('overrunMinutes', 1, 120, 'w-14', '下钟超时分钟数', 'rules-overrun')}
            分钟才下钟
          </div>,
        )}
        {row(
          '泡池准备期',
          '12.08：泡池派钟先进「准备中」，不计时、不计提成；技师到了在泡池选中回车（或钟房「待上钟」页签回车）确认到岗才上钟。准备分钟：项目里设了的按项目，男宾区、女宾区单独设了的按区域，其余按这里的默认。过了还没确认到岗的，每分钟检查一次：「只提醒」再叫一次号；「提醒并标迟到」再叫一次号并记迟到；「自动上钟」从截止那一刻起计时。',
          <div className="grid max-w-full min-w-0 gap-2 text-[13px] text-ink-3">
            <OnOffSwitch ariaLabel="泡池准备期" value={draft.prepEnabled} onChange={(on) => set({ prepEnabled: on })} on="先准备再上钟" off="派了就上钟" disabled={!editable} />
            <div className="flex flex-wrap items-center gap-2">
              默认
              {intInput('prepMinutes', 1, MAX_PREP_MINUTES, 'w-14', '准备分钟', 'rules-prep-minutes', !editable || !draft.prepEnabled)}
              分钟；男宾区
              <Input
                value={draft.prepMaleMinutes === null ? '' : String(draft.prepMaleMinutes)}
                inputMode="numeric"
                placeholder="默认"
                disabled={!editable || !draft.prepEnabled}
                onChange={(e) => set({ prepMaleMinutes: e.target.value.trim() ? num(e.target.value, 1, MAX_PREP_MINUTES) : null })}
                fullWidth={false}
                className="num h-9 w-16"
                aria-label="男宾区准备分钟"
              />
              女宾区
              <Input
                value={draft.prepFemaleMinutes === null ? '' : String(draft.prepFemaleMinutes)}
                inputMode="numeric"
                placeholder="默认"
                disabled={!editable || !draft.prepEnabled}
                onChange={(e) => set({ prepFemaleMinutes: e.target.value.trim() ? num(e.target.value, 1, MAX_PREP_MINUTES) : null })}
                fullWidth={false}
                className="num h-9 w-16"
                aria-label="女宾区准备分钟"
              />
            </div>
            <Segmented
              ariaLabel="准备超时怎么办"
              value={draft.prepOverdue}
              onChange={(v) => set({ prepOverdue: v as PrepOverdue })}
              options={PREP_OVERDUE.map((k) => ({ value: k, label: PREP_OVERDUE_LABELS[k], disabled: !editable || !draft.prepEnabled }))}
            />
          </div>,
        )}
        {row(
          '休假到期',
          '钟房设了几天的休假，休完后的第一个营业日自动上牌、排到队尾（那天已经有人改过他的状态的不动）。',
          <OnOffSwitch ariaLabel="休假到期自动上牌" value={draft.leaveAutoReturn} onChange={(on) => set({ leaveAutoReturn: on })} on="自动上牌" off="手动上牌" disabled={!editable} />,
        )}
        {/* 12.13 第 6 条：班次结束自动下牌（默认关；有「技师提成绩效」的也能在「技师管理 → 技师班次」开关） */}
        {row(
          '班次结束',
          '自动下牌：班次结束时空闲的马上下牌；还在钟上的下钟后下牌，期间不再接新的派钟、轮钟。下钟时已进了下一个班次（例如晚班1 跨 00:00）的留在牌上，由人工下牌。人工已经下牌、请假、加班的为准，不重复记。',
          <OnOffSwitch ariaLabel="班次结束自动下牌" value={draft.shiftEndAutoOff} onChange={(on) => set({ shiftEndAutoOff: on })} on="自动下牌" off="人工下牌" disabled={!editable} />,
        )}
      </div>
      {error && <Notice tone="error" title={error} className="mt-3" />}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-3">
        <span className="mr-auto text-[12px] text-ink-4">
          {admin.data.clockroomUpdatedAt ? `最近由${admin.data.clockroomUpdatedBy ?? '系统'}于 ${formatDateTime(admin.data.clockroomUpdatedAt)} 修改` : '一直按默认'}
        </span>
        {editable && JSON.stringify(draft) !== JSON.stringify(DEFAULT_CLOCKROOM_RULES) && (
          <Button size="sm" variant="ghost" onClick={() => setDraft(DEFAULT_CLOCKROOM_RULES)}>
            恢复默认
          </Button>
        )}
        {editable && (
          <Button variant="primary" loading={busy} disabled={!dirty} onClick={save} data-testid="clockroom-rules-save">
            保存钟房与轮钟规则
          </Button>
        )}
      </div>
    </Card>
  );
}

type BaseDraft = { kind: 'fixed'; perClock: Record<TechCommissionTier, string> };
const blankFixedDraft = (): BaseDraft => ({ kind: 'fixed', perClock: { professional: '', premium: '' } });
const toDraft = (b: CommissionBase, fallbackZero = false): BaseDraft => {
  if (b.kind === 'percent') return { kind: 'fixed', perClock: { professional: fallbackZero ? '0' : '', premium: fallbackZero ? '0' : '' } };
  const pro = b.perClock.professional ?? b.perClock.standard;
  const pre = b.perClock.premium;
  return {
    kind: 'fixed',
    perClock: {
      professional: pro !== undefined ? String(pro / 100) : '',
      premium: pre !== undefined ? String(pre / 100) : '',
    },
  };
};
const fromDraft = (d: BaseDraft): CommissionBase | string => {
  const perClock: Partial<Record<TechCommissionTier, number>> = {};
  for (const t of TECH_COMMISSION_TIERS) {
    if (!d.perClock[t].trim()) continue;
    const c = parseYuan(d.perClock[t]);
    if (c === null) return `${TECH_TIER_LABELS[t]}档金额不正确`;
    perClock[t] = c;
  }
  if (!Object.keys(perClock).length) return '每钟固定金额请至少填一档（专业或资深）';
  return { kind: 'fixed', perClock };
};

function BaseEditor({ value, onChange, disabled, label }: { value: BaseDraft; onChange: (v: BaseDraft) => void; disabled: boolean; label: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {TECH_COMMISSION_TIERS.map((t) => (
        <span key={t} className="flex items-center gap-1 text-[13px] text-ink-3">
          {TECH_TIER_LABELS[t]} ¥
          <Input
            value={value.perClock[t]}
            inputMode="decimal"
            disabled={disabled}
            onChange={(e) => onChange({ kind: 'fixed', perClock: { ...value.perClock, [t]: e.target.value } })}
            fullWidth={false}
            className="num h-9 w-20"
            aria-label={`${label}${TECH_TIER_LABELS[t]}档每钟提成`}
          />
        </span>
      ))}
    </div>
  );
}

const stableRecord = <T,>(rec: Record<string, T> | undefined) => Object.fromEntries(Object.entries(rec ?? {}).sort(([a], [b]) => a.localeCompare(b)));

const comparablePerMinute = (pm: PerMinuteRules | null | undefined) =>
  pm
    ? {
        boards: pm.boards.map((b) => ({
          key: b.key,
          name: b.name,
          unit: boardUnitOf(b),
          professional: b.professional,
          premium: b.premium,
        })),
        categoryIds: stableRecord(pm.categoryIds),
        categories: stableRecord(pm.categories),
        items: stableRecord(pm.items),
      }
    : null;

export function CommissionCard() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const catalog = useCatalog(true);
  const q = useQuery({ queryKey: ['admin', 'commission'], queryFn: () => api.get<CommissionSettings>('/api/admin/technicians/commission') });
  const [base, setBase] = useState<BaseDraft | null>(null);
  const [bonus, setBonus] = useState('');
  const [items, setItems] = useState<{ itemId: number; base: BaseDraft }[]>([]);
  // 扩钟提成（固定金额，元）：按板块或固定金额下，如有扩钟均额外加上，并到「扩钟提成」页确认金额
  const [callBonus, setCallBonus] = useState('');
  const [note, setNote] = useState('');
  const [pick, setPick] = useState('');
  // 12.08 / TK22：按板块（按分钟 / 按钟固定混配）；null 是全店「每钟固定金额」
  const [perMinute, setPerMinute] = useState<PerMinuteDraft | null>(null);
  const [fallbackOpen, setFallbackOpen] = useState(false);
  const [sampleCat, setSampleCat] = useState('');
  const [sampleQuery, setSampleQuery] = useState('');
  const [sampleOnlySpecial, setSampleOnlySpecial] = useState(false);
  const [sampleShowAll, setSampleShowAll] = useState(false);
  const { busy, error, run } = useSaving();

  const allTechItems = useMemo(() => (catalog.data?.items ?? []).filter((i) => i.technicianRequired), [catalog.data]);
  const activeTechItems = useMemo(() => allTechItems.filter((i) => i.active && !i.deleted), [allTechItems]);
  const itemRoomGroups = useMemo(() => q.data?.itemRoomGroups ?? [], [q.data]);

  useEffect(() => {
    if (!q.data) return;
    const r = q.data.current.rules;
    const groups = q.data.itemRoomGroups ?? [];
    setPerMinute(r.perMinute ? toMinuteDraft(r.perMinute, groups) : null);
    setBase(toDraft(r.base, true));
    setBonus(String(r.designatedBonus / 100));
    const itemEntries = Object.entries(r.items).map(([id, b]) => ({ itemId: Number(id), base: toDraft(b) }));
    setItems(itemEntries);
    setCallBonus(r.callBonus === null || r.callBonus === undefined ? '0' : String(r.callBonus / 100));
    setNote('');
    setFallbackOpen(itemEntries.length > 0);
  }, [q.data]);

  const sortedActiveItems = useMemo(() => {
    const orderByGroup = new Map(itemRoomGroups.map((g, idx) => [g.id, idx]));
    return [...activeTechItems].sort((a, b) => {
      const oa = a.roomGroupId != null ? (orderByGroup.get(a.roomGroupId) ?? 9998) : 9999;
      const ob = b.roomGroupId != null ? (orderByGroup.get(b.roomGroupId) ?? 9998) : 9999;
      return oa - ob || a.sortOrder - b.sortOrder || a.id - b.id;
    });
  }, [activeTechItems, itemRoomGroups]);

  const sampleCategories = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const i of sortedActiveItems) {
      if (!seen.has(i.category)) {
        seen.add(i.category);
        out.push(i.category);
      }
    }
    return out;
  }, [sortedActiveItems]);

  const parsedBase = useMemo(() => (base ? fromDraft(base) : null), [base]);
  const callBonusCents = useMemo(() => (callBonus.trim() ? (parseYuan(callBonus) ?? 0) : 0), [callBonus]);

  const built = useMemo<CommissionRules | string | null>(() => {
    if (!base) return null;
    const b = fromDraft(base);
    if (typeof b === 'string') return b;
    const bonusCents = perMinute ? 0 : bonus.trim() ? parseYuan(bonus) : 0;
    if (bonusCents === null) return '点钟奖励金额不正确';
    const map: Record<string, CommissionBase> = {};
    for (const it of items) {
      const x = fromDraft(it.base);
      if (typeof x === 'string') return `${allTechItems.find((i) => i.id === it.itemId)?.name ?? '项目'}：${x}`;
      map[String(it.itemId)] = x;
    }
    const callCents = callBonus.trim() ? parseYuan(callBonus) : 0;
    if (callCents === null) return '扩钟提成金额不正确';
    const pm = perMinute ? fromMinuteDraft(perMinute, itemRoomGroups, activeTechItems) : null;
    if (typeof pm === 'string') return `按板块：${pm}`;
    return { base: b, designatedBonus: bonusCents, items: map, callBonus: callCents, stars: {}, perMinute: pm, calcVersion: 3 } satisfies CommissionRules;
  }, [base, bonus, items, allTechItems, callBonus, perMinute, itemRoomGroups, activeTechItems]);

  const rules = built && typeof built !== 'string' ? built : null;
  const unboardedCount = useMemo(() => (rules?.perMinute ? unboardedItems(rules.perMinute, activeTechItems).length : 0), [rules, activeTechItems]);

  useEffect(() => {
    if (unboardedCount > 0) setFallbackOpen(true);
  }, [unboardedCount]);

  if (!q.data || !base) return <Skeleton className="h-56" />;
  const editable = can('settings.manage');
  const legacyPercent = q.data.current.rules.base.kind === 'percent' && !q.data.current.rules.perMinute;
  // 以前保存的版本照旧算法（JD2、JD3）：要重新保存一次才换，内容不用改（comparable 带着 calcVersion，保存按钮是亮的）
  const oldCalc = !legacyPercent && !isV3Commission(q.data.current.rules);
  const problem = typeof built === 'string' ? built : null;

  const comparable = (r: CommissionRules) =>
    JSON.stringify({
      base: r.base,
      designatedBonus: r.designatedBonus,
      items: stableRecord(r.items),
      callBonus: r.callBonus ?? 0,
      stars: stableRecord(r.stars),
      perMinute: comparablePerMinute(r.perMinute),
      calcVersion: r.calcVersion ?? 1,
    });
  const dirty = rules ? comparable(rules) !== comparable(q.data.current.rules) : true;

  // 全量在用项目试算：支持按分类、按项目名、只看例外/待配筛选
  const normalizedQuery = sampleQuery.trim().toLowerCase();
  const sampleFiltering = Boolean(sampleCat || normalizedQuery || (perMinute && sampleOnlySpecial));
  const allSampleRows = rules
    ? sortedActiveItems.flatMap((i) => {
        if (sampleCat && i.category !== sampleCat) return [];
        if (normalizedQuery && !i.name.toLowerCase().includes(normalizedQuery)) return [];
        const matchedBoard = rules.perMinute ? minuteBoardOf(rules.perMinute, { itemId: i.id, roomGroupId: i.roomGroupId ?? null, category: i.category }) : null;
        const isItemOverride = Boolean(rules.perMinute?.items[String(i.id)]);
        const isUnboarded = Boolean(rules.perMinute && !matchedBoard);
        if (perMinute && sampleOnlySpecial && !isItemOverride && !isUnboarded) return [];
        return i.prices.map((p) => ({
          key: `${i.id}:${p.tier}`,
          name: i.prices.length > 1 ? `${i.name}（${TECH_TIER_LABELS[p.tier]}）` : i.name,
          category: i.category,
          durationMinutes: i.durationMinutes,
          matchedBoard,
          isItemOverride,
          hasFixedOverride: Boolean(rules.items[String(i.id)]),
          price: p.price,
          rotation: lineCommission(rules, {
            itemId: i.id,
            roomGroupId: i.roomGroupId ?? null,
            tier: p.tier,
            quantity: 1,
            amount: p.price,
            callType: 'rotation',
            category: i.category,
            minutes: i.durationMinutes,
          }),
          designated: lineCommission(rules, {
            itemId: i.id,
            roomGroupId: i.roomGroupId ?? null,
            tier: p.tier,
            quantity: 1,
            amount: p.price,
            callType: 'designated',
            category: i.category,
            minutes: i.durationMinutes,
          }),
          call: lineCommission(rules, {
            itemId: i.id,
            roomGroupId: i.roomGroupId ?? null,
            tier: p.tier,
            quantity: 1,
            amount: p.price,
            callType: 'call',
            category: i.category,
            minutes: i.durationMinutes,
          }),
        }));
      })
    : [];
  const displayedSample = sampleFiltering || sampleShowAll ? allSampleRows : allSampleRows.slice(0, 10);

  const save = async () => {
    if (!rules) return;
    await run(async () => {
      const next = await api.put<CommissionSettings>('/api/admin/technicians/commission', { rules, note: note.trim() });
      qc.setQueryData(['admin', 'commission'], next);
      toast({ tone: 'success', title: '提成规则已保存', body: '之后结账的钟按新规则；已经结了的钟照旧，并同步至汤崎 OA 技师手机端。' });
    });
  };

  const fallbackFields = (
    <div className="space-y-4">
      <Field label={perMinute ? '没归板块的项目按（专业 / 资深每钟固定）' : '默认（专业 / 资深每钟固定金额）'}>
        <BaseEditor value={base} onChange={(v) => editable && setBase(v)} disabled={!editable} label="默认" />
      </Field>
      {!perMinute && (
        <Field label="点钟每钟另加（元）" hint="加钟记为点钟时同样另加；按板块模式下不另加点钟奖">
          <Input
            value={bonus}
            inputMode="decimal"
            disabled={!editable}
            onChange={(e) => setBonus(e.target.value)}
            fullWidth={false}
            className="num h-9 w-28"
            aria-label="点钟奖励"
            data-testid="commission-bonus"
          />
        </Field>
      )}
      <Field label="单独设置的项目" hint={perMinute ? '只对没归板块的项目有效；归了板块的按上面的板块单价算，这里设了不用' : '同步前端技师两档等级（专业 / 资深），按每钟固定金额设置'}>
        <div className="space-y-2">
          {items.length === 0 && <p className="text-[12.5px] text-ink-3">都按默认</p>}
          {items.map((it, i) => (
            <div key={it.itemId} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-card px-3 py-2">
              <span className="min-w-[120px] text-[13.5px] font-semibold">{allTechItems.find((x) => x.id === it.itemId)?.name ?? `项目 ${it.itemId}`}</span>
              <BaseEditor
                value={it.base}
                onChange={(v) => editable && setItems(items.map((x, j) => (j === i ? { ...x, base: v } : x)))}
                disabled={!editable}
                label={allTechItems.find((x) => x.id === it.itemId)?.name ?? ''}
              />
              {editable && (
                <button
                  type="button"
                  aria-label="移除"
                  className="tap relative ml-auto flex size-8 items-center justify-center rounded-md text-ink-3 hover:bg-clay-soft hover:text-clay"
                  onClick={() => setItems(items.filter((_, j) => j !== i))}
                >
                  <Trash2 className="size-4" />
                </button>
              )}
            </div>
          ))}
          {editable && (
            <div className="flex flex-wrap items-center gap-2">
              <Select value={pick} onChange={(e) => setPick(e.target.value)} fullWidth={false} className="h-9 w-auto text-[13px]" aria-label="选择项目">
                <option value="">选择需要技师的项目…</option>
                {optionList(
                  activeTechItems.filter((i) => !items.some((x) => x.itemId === i.id)),
                  (i) => [i.id, i.name],
                )}
              </Select>
              <AddButton
                label="单独设置"
                disabled={!pick}
                onClick={() => {
                  setItems([...items, { itemId: Number(pick), base: blankFixedDraft() }]);
                  setPick('');
                }}
              />
            </div>
          )}
        </div>
      </Field>
    </div>
  );

  return (
    <Card className="p-5" data-testid="commission-card">
      <SectionTitle aside={!editable && <Badge>只有店主能改</Badge>}>
        <span className="inline-flex items-center gap-2">
          技师提成 <PendingBadge title="已同步前端专业 / 资深两档；支持按分钟与按钟固定板块混配 + 扩钟提成（到扩钟页确认金额）" />
        </span>
      </SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        提成按结账算：结账那一刻账单上的技师明细，反结账冲回；优惠 / 免单照常提成（店里承担），退钟作废的不提。每次保存是一个新版本，按结账时刻取当时的版本，并实时同步至汤崎 OA 技师手机端。
      </p>
      {legacyPercent && (
        <Notice tone="info" title="当前生效版本为历史按售价比例规则" className="mt-3">
          已取消「按售价比例」与「按星级」设置；请切换到「按板块」按正式表填好或填写专业 / 资深两档固定金额后保存为新版本。
        </Notice>
      )}
      {oldCalc && (
        <Notice tone="warning" title="现在用的还是旧算法，重新保存一次才换" className="mt-3" data-testid="commission-old-calc">
          超时的最多算到计划 + {COMMISSION_OVERRUN_MINUTES} 分钟、双钟项目加单钟算半钟：{editable ? '单价不用改，直接点下面的「保存为新版本」' : '请店主在这里重新保存一次规则'}
          ，之后结账的钟才生效；已经结了的照旧。
        </Notice>
      )}
      <div className="mt-4 space-y-4">
        <Field label="提成方式" hint="按板块支持按分钟与按钟固定混配，同分类多工种可展开逐项覆盖；如有扩钟另加扩钟提成并到扩钟提成页确认金额">
          <div data-testid="commission-mode">
            <Segmented
              ariaLabel="提成方式"
              value={perMinute ? 'minute' : 'fixed'}
              onChange={(v) => editable && setPerMinute(v === 'minute' ? toMinuteDraft(tangqiMinutePreset(activeTechItems, itemRoomGroups), itemRoomGroups) : null)}
              options={[
                { value: 'minute', label: '按板块（按分钟 / 按钟固定）', disabled: !editable },
                { value: 'fixed', label: '每钟固定金额（专业 / 资深）', disabled: !editable },
              ]}
              className="flex-wrap"
            />
          </div>
        </Field>
        {perMinute && (
          <PerMinuteEditor
            value={perMinute}
            onChange={setPerMinute}
            techItems={activeTechItems}
            allTechItems={allTechItems}
            itemRoomGroups={itemRoomGroups}
            fallbackBase={parsedBase && typeof parsedBase !== 'string' ? parsedBase : null}
            callBonusCents={callBonusCents}
            disabled={!editable}
          />
        )}
        <Field label="扩钟提成（元 / 钟）" hint="如有扩钟情况，在板块提成（按分钟或按钟固定）或基础提成上额外加上此固定金额；实际发放仍需到「技师管理 → 扩钟提成」页面确认金额，填 0 表示不额外加。">
          <Input
            value={callBonus}
            inputMode="decimal"
            disabled={!editable}
            placeholder="0"
            onChange={(e) => setCallBonus(e.target.value)}
            fullWidth={false}
            className="num h-9 w-28"
            aria-label="扩钟提成"
            data-testid="commission-call-bonus"
          />
        </Field>
        {perMinute ? (
          <details
            open={fallbackOpen}
            onToggle={(e) => setFallbackOpen(e.currentTarget.open)}
            className="rounded-lg border border-line bg-paper-2/40 px-3.5 py-2.5"
            data-testid="commission-fallback-details"
          >
            <summary className="flex cursor-pointer flex-wrap items-center gap-2 text-[13px] font-semibold text-ink-2">
              <span>未归板块兜底规则（一般无需单独改）</span>
              {unboardedCount > 0 && <Badge tone="ember">{unboardedCount} 项待归板块</Badge>}
              {items.length > 0 && <Badge tone="lake">{items.length} 项单独兜底</Badge>}
            </summary>
            <div className="mt-3 border-t border-line/70 pt-3">{fallbackFields}</div>
          </details>
        ) : (
          fallbackFields
        )}
        {rules && sortedActiveItems.length > 0 && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-semibold text-ink-2">全店在用项目试算</span>
              <span className="text-[12px] text-ink-3">共 {allSampleRows.length} 条档位明细（按分钟按项目时长做满试算，按钟固定按 1 钟试算，双钟项目加单钟算半钟）</span>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <Select
                  fullWidth={false}
                  className="h-8 w-auto min-w-[128px] text-[12.5px]"
                  value={sampleCat}
                  onChange={(e) => setSampleCat(e.target.value)}
                  aria-label="试算按分类筛选"
                  data-testid="commission-sample-category"
                >
                  <option value="">全部分类</option>
                  {optionList(sampleCategories, (c) => [c, c])}
                </Select>
                <Input
                  value={sampleQuery}
                  onChange={(e) => setSampleQuery(e.target.value)}
                  placeholder="搜项目名…"
                  fullWidth={false}
                  className="h-8 w-36 text-[12.5px]"
                  aria-label="试算搜索项目名"
                  data-testid="commission-sample-search"
                />
                {perMinute && (
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12.5px] text-ink-2">
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--color-pine)]"
                      checked={sampleOnlySpecial}
                      onChange={(e) => setSampleOnlySpecial(e.target.checked)}
                      data-testid="commission-sample-only-special"
                    />
                    只看例外 / 待配
                  </label>
                )}
              </div>
            </div>
            <div className="overflow-x-auto rounded-lg border border-line">
              <table className="w-full min-w-[680px] text-[12.5px]" data-testid="commission-sample">
                <thead className="bg-paper-2/70 font-bold text-ink-3">
                  <tr>
                    <th className="px-3 py-1.5 text-left">项目与档位</th>
                    <th className="px-3 py-1.5 text-left">分类</th>
                    <th className="px-3 py-1.5 text-left">命中板块</th>
                    <th className="px-3 py-1.5 text-right">售价</th>
                    <th className="px-3 py-1.5 text-right">轮钟提成</th>
                    <th className="px-3 py-1.5 text-right">点钟提成</th>
                    <th className="px-3 py-1.5 text-right">扩钟提成（建议）</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/70">
                  {displayedSample.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-4 text-center text-ink-3">
                        没有符合条件的项目
                        {sampleFiltering && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="ml-2"
                            onClick={() => {
                              setSampleCat('');
                              setSampleQuery('');
                              setSampleOnlySpecial(false);
                            }}
                          >
                            清除筛选
                          </Button>
                        )}
                      </td>
                    </tr>
                  ) : (
                    displayedSample.map((r) => (
                      <tr key={r.key}>
                        <td className="px-3 py-1.5">
                          <span className="font-medium text-ink">{r.name}</span>
                          {r.durationMinutes ? <span className="ml-1.5 text-[12px] text-ink-4">{r.durationMinutes}分</span> : null}
                        </td>
                        <td className="px-3 py-1.5 text-ink-3">{r.category}</td>
                        <td className="px-3 py-1.5">
                          {perMinute ? (
                            r.matchedBoard ? (
                              <span className="inline-flex flex-wrap items-center gap-1">
                                <span className="font-medium text-ink">{r.matchedBoard.name}</span>
                                <Badge tone={boardUnitOf(r.matchedBoard) === 'clock' ? 'lake' : 'pine'}>{boardUnitOf(r.matchedBoard) === 'clock' ? '按钟固定' : '按分钟'}</Badge>
                                {r.isItemOverride && <Badge tone="neutral">例外</Badge>}
                              </span>
                            ) : (
                              <Badge tone="ember">未归板块 · 兜底</Badge>
                            )
                          ) : r.hasFixedOverride ? (
                            <Badge tone="lake">单独设置</Badge>
                          ) : (
                            <Badge tone="neutral">默认规则</Badge>
                          )}
                        </td>
                        <td className="px-3 py-1.5 text-right">
                          <Money cents={r.price} />
                        </td>
                        <td className="px-3 py-1.5 text-right">
                          <Money cents={r.rotation.base + r.rotation.bonus} />
                        </td>
                        <td className="px-3 py-1.5 text-right font-semibold">
                          <Money cents={r.designated.base + r.designated.bonus} />
                        </td>
                        <td className="px-3 py-1.5 text-right font-semibold text-pine">
                          <Money cents={r.call.base + r.call.bonus} />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            {!sampleFiltering && allSampleRows.length > 10 && (
              <div className="flex justify-center">
                <Button size="sm" variant="ghost" onClick={() => setSampleShowAll((v) => !v)} data-testid="commission-sample-toggle-all">
                  {sampleShowAll ? '收起只看前 10 项' : `展开全部 ${allSampleRows.length} 项`}
                </Button>
              </div>
            )}
          </div>
        )}
        {editable && (
          <Field label="这次修改的说明（选填）" htmlFor="commission-note">
            <Input id="commission-note" value={note} maxLength={100} onChange={(e) => setNote(e.target.value)} placeholder="例如：同步专业/资深两档并设置按分钟/按钟板块" />
          </Field>
        )}
      </div>
      {error && <Notice tone="error" title={error} className="mt-3" />}
      <div className="mt-4 flex flex-wrap items-center justify-end gap-3">
        <span className="mr-auto text-[12px] text-ink-4">
          现在：
          {q.data.current.rules.perMinute
            ? describePerMinute(q.data.current.rules.perMinute, isV2Commission(q.data.current.rules) ? q.data.current.rules.callBonus : null)
            : describeCommissionBase(q.data.current.rules.base)}
          {q.data.current.effectiveAt ? ` · ${formatDateTime(q.data.current.effectiveAt)} 起，${q.data.current.createdByName ?? ''}` : ' · 默认规则'}
        </span>
        {problem && <span className="text-[13px] text-clay">{problem}</span>}
        {editable && (
          <Button variant="primary" loading={busy} disabled={!!problem || !dirty} onClick={save} data-testid="commission-save">
            保存为新版本
          </Button>
        )}
      </div>
      {q.data.history.length > 0 && (
        <details className="mt-3 text-[12.5px] text-ink-3">
          <summary className="cursor-pointer font-semibold">历史版本 {q.data.history.length} 个</summary>
          <ul className="mt-2 space-y-1">
            {q.data.history.map((v) => (
              <li key={v.id}>
                第 {v.id} 版 · {v.effectiveAt && formatDateTime(v.effectiveAt)} · {v.createdByName} ·{' '}
                {v.rules.perMinute
                  ? describePerMinute(v.rules.perMinute, isV2Commission(v.rules) ? v.rules.callBonus : null)
                  : `${describeCommissionBase(v.rules.base)}${v.rules.callBonus ? `，扩钟另加 ¥${(v.rules.callBonus / 100).toFixed(2)}` : ''}`}
                {Object.keys(v.rules.items).length ? `，${Object.keys(v.rules.items).length} 个项目单独设置` : ''}
                {v.note && ` · ${v.note}`}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}
