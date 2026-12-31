// 全品类价目表 第三批（docs/PRICE_CATALOG.md 第 5 节）：单条新增、修改（改价）的表单，与一项的改动记录。
// 校验与服务端同一份（priceEntryProblems）：边填边提示，有问题不能保存。价格按元填，存整数分；
// 「待定价」两个价格都空着（不存 0），服务费按百分比填。改价可以写原因，留痕记经办人、时间、旧价 → 新价。

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CLOCK_KIND_LABELS, CLOCK_KINDS, STRENGTH_LABELS, STRENGTHS, type ClockKind, type Strength } from '@shared/catalog';
import { MAX_PREP_MINUTES } from '@shared/clockroom';
import {
  MASSAGE_ALL_SECTIONS,
  PRICE_CHANGE_LABELS,
  PRICE_GENDER_LABELS,
  PRICE_KIND_LABELS,
  PRICE_SHEET_KINDS,
  PRICE_SHEET_NAMES,
  PRICE_ADDABLE_SHEETS,
  PRICE_VENUE_LABELS,
  derivedMainPrice,
  priceChangeLines,
  priceEntryProblems,
  withDerivedPrice,
  type MassageItemAux,
  type PriceCatalogEntry,
  type PriceChange,
  type PriceGender,
  type PriceKind,
  type PriceMode,
  type PriceSameNameItem,
  type PriceSheet,
  type PriceVenue,
} from '@shared/price-catalog';
import type { ServiceItem } from '@shared/types';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { cn, formatDateTime, uuid } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Field, Input, MoneyInput, Notice, Segmented, Select, Skeleton, Textarea } from '../../components/ui';
import { useItemRoomGroups } from './ItemRoomGroupsPane';
import { DialogActions, optionList } from './formParts';

/** 表单里的值都是输入框的字符串：金额按元、时长按分钟、时段按「7:30」 */
interface Form {
  sheet: PriceSheet;
  kind: PriceKind;
  name: string;
  code: string;
  section: string;
  roomGroupId: number | null;
  category: string;
  unit: string;
  priceMode: PriceMode;
  price: string;
  price2: string;
  ratePercent: string;
  duration: string;
  extraPrice: string;
  extraMinutes: string;
  cap: string;
  units: string;
  rooms: string;
  windowStart: string;
  windowEnd: string;
  venues: PriceVenue[];
  gender: PriceGender | '';
  variants: { label: string; price: string }[];
  orderable: boolean;
  note: string;
  reason: string;
  // MC5：并入按摩编辑弹窗折叠区的辅助属性
  clockKind: 'none' | ClockKind;
  prepMinutes: string;
  strength: 'none' | Strength;
  essentialOil: boolean;
  heatTherapy: boolean;
  popular: boolean;
  noServiceFee: boolean;
}

const money = (c: number | null) => (c === null ? '' : centsToInput(c));
const intText = (n: number | null) => (n === null ? '' : String(n));
const hm = (m: number | null) => (m === null ? '' : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`);

function formOf(e: PriceCatalogEntry, linkedItem?: ServiceItem | null): Form {
  return {
    sheet: e.sheet,
    kind: e.kind,
    name: e.name,
    code: e.code,
    section: e.section,
    roomGroupId: e.roomGroupId ?? linkedItem?.roomGroupId ?? null,
    category: e.category,
    unit: e.unit,
    priceMode: e.priceMode,
    price: money(e.priceCents),
    price2: money(e.price2Cents),
    ratePercent: e.rateBp === null ? '' : String(e.rateBp / 100),
    duration: intText(e.durationMinutes),
    extraPrice: money(e.extraPriceCents),
    extraMinutes: intText(e.extraMinutes),
    cap: money(e.capCents),
    units: intText(e.unitsCount),
    rooms: e.roomNumbers.join(' '),
    windowStart: hm(e.windowStart),
    windowEnd: hm(e.windowEnd),
    venues: e.venues,
    gender: e.gender ?? '',
    variants: e.variants.map((v) => ({ label: v.label, price: money(v.priceCents) })),
    orderable: e.orderable,
    note: e.note,
    reason: '',
    clockKind: linkedItem?.clockKind ?? 'none',
    prepMinutes: linkedItem?.prepMinutes ? String(linkedItem.prepMinutes) : '',
    strength: linkedItem?.strength ?? 'none',
    essentialOil: linkedItem?.essentialOil ?? false,
    heatTherapy: linkedItem?.heatTherapy ?? false,
    popular: linkedItem?.popular ?? false,
    noServiceFee: linkedItem?.noServiceFee ?? false,
  };
}

function blankEntry(sheet: PriceSheet, defaultGroup?: { id: number; name: string } | null): PriceCatalogEntry {
  const kind = PRICE_SHEET_KINDS[sheet][0]!;
  return {
    sheet,
    kind,
    section: sheet === 'massage' ? (defaultGroup?.name ?? MASSAGE_ALL_SECTIONS[0]) : '',
    ...(sheet === 'massage' && defaultGroup ? { roomGroupId: defaultGroup.id } : {}),
    category: '',
    code: '',
    name: '',
    priceMode: 'single',
    priceCents: null,
    price2Cents: null,
    rateBp: null,
    unit: '',
    durationMinutes: null,
    extraPriceCents: null,
    extraMinutes: null,
    capCents: null,
    unitsCount: null,
    roomNumbers: [],
    windowStart: null,
    windowEnd: null,
    includesMeal: null,
    venues: [],
    gender: null,
    audience: '',
    content: '',
    highlight: '',
    note: '',
    variants: [],
    orderable: true,
    active: true,
    sourceRow: null,
    sortOrder: 0,
  };
}

/** 填的字符串 → 条目；看不懂的数（不是空、也不是数）记成问题 */
function entryOf(base: PriceCatalogEntry, f: Form): { entry: PriceCatalogEntry; aux?: MassageItemAux; problems: string[] } {
  const problems: string[] = [];
  const cents = (s: string, label: string) => {
    if (!s.trim()) return null;
    const v = parseYuan(s);
    if (v === null) problems.push(`${label}看不懂：按元填，最多两位小数`);
    return v;
  };
  const whole = (s: string, label: string) => {
    if (!s.trim()) return null;
    if (!/^\d+$/.test(s.trim())) problems.push(`${label}要填整数`);
    return Number(s.trim());
  };
  const time = (s: string, label: string) => {
    if (!s.trim()) return null;
    const m = /^(\d{1,2})[:：](\d{2})$/.exec(s.trim());
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) {
      problems.push(`${label}照「7:30」这样填`);
      return null;
    }
    return Number(m[1]) * 60 + Number(m[2]);
  };
  const isRate = f.priceMode === 'rate';
  const ratePct = isRate && f.ratePercent.trim() ? Number(f.ratePercent.trim().replace(/%$/, '')) : null;
  if (ratePct !== null && !Number.isFinite(ratePct)) problems.push('比例看不懂：照「10」填，表示 10%');
  const prepMinutes = whole(f.prepMinutes, '泡池准备分钟');
  if (prepMinutes !== null && (prepMinutes < 1 || prepMinutes > MAX_PREP_MINUTES)) problems.push(`泡池准备分钟要在 1–${MAX_PREP_MINUTES} 之间`);
  const entry: PriceCatalogEntry = {
    ...base,
    sheet: f.sheet,
    kind: f.kind,
    name: f.name.trim(),
    code: f.code.trim(),
    section: f.section.trim(),
    ...(f.sheet === 'massage' ? { roomGroupId: f.roomGroupId } : {}),
    category: f.category.trim(),
    unit: f.unit.trim(),
    priceMode: f.priceMode,
    priceCents: f.priceMode === 'dual' || f.priceMode === 'single' ? cents(f.price, f.priceMode === 'dual' ? '专业价' : '价格') : null,
    price2Cents: f.priceMode === 'dual' ? cents(f.price2, '资深价') : null,
    rateBp: ratePct === null || !Number.isFinite(ratePct) ? null : Math.round(ratePct * 100),
    durationMinutes: whole(f.duration, '时长'),
    extraPriceCents: cents(f.extraPrice, '加钟 / 超时价'),
    extraMinutes: whole(f.extraMinutes, '每次分钟'),
    capCents: cents(f.cap, '封顶价'),
    unitsCount: whole(f.units, '台位 / 间数'),
    roomNumbers: f.rooms.split(/[\s,，、]+/).filter(Boolean),
    windowStart: time(f.windowStart, '开始时刻'),
    windowEnd: time(f.windowEnd, '结束时刻'),
    venues: f.venues,
    gender: f.gender || null,
    variants: base.variants.map((v, i) => ({ ...v, priceCents: cents(f.variants[i]?.price ?? '', `分档「${v.label}」`) })),
    orderable: f.orderable,
    note: f.note.trim(),
  };
  const aux: MassageItemAux | undefined =
    f.sheet === 'massage'
      ? {
          clockKind: f.clockKind === 'none' ? null : f.clockKind,
          prepMinutes,
          strength: f.strength === 'none' ? null : f.strength,
          essentialOil: f.essentialOil,
          heatTherapy: f.heatTherapy,
          popular: f.popular,
          noServiceFee: f.noServiceFee,
        }
      : undefined;
  // 主价格由分档推出来的（轰趴房、餐饮包房、客房）按分档重算，与服务端同一个口径
  const derived = withDerivedPrice(entry);
  return { entry: derived, aux, problems: [...problems, ...priceEntryProblems(derived)] };
}

/** 新增（entry 为空，在 setId 这份里加）或修改一项。打开时才挂上、按这一项给 key：每次打开都从这一项现在的值重新填 */
export function PriceEntryDialog({
  open,
  setId,
  setActive = false,
  entry,
  linkedItem = null,
  auxState = 'ready',
  defaultSheet,
  onClose,
  onSaved,
  onUncertain,
}: {
  open: boolean;
  setId: number;
  setActive?: boolean;
  entry: PriceCatalogEntry | null;
  linkedItem?: ServiceItem | null;
  /** 关联收银项目辅助属性加载状态：未就绪或失败时严禁用默认值覆盖既有配置（如 no_service_fee） */
  auxState?: 'ready' | 'loading' | 'error';
  defaultSheet: PriceSheet;
  onClose: () => void;
  onSaved: (e: PriceCatalogEntry) => void;
  /** 结果不确定（断网、超时、服务器出错）：这一笔已记在本机，页面上方查回、重提或作废 */
  onUncertain: () => void;
}) {
  const session = useSession();
  const groupQuery = useItemRoomGroups();
  const itemGroups = groupQuery.data?.groups ?? [];
  const defaultGroup = itemGroups[0] ?? null;
  const [base, setBase] = useState(() => entry ?? blankEntry(defaultSheet, defaultGroup));
  const [form, setForm] = useState(() => formOf(base, linkedItem));
  const [auxDirty, setAuxDirty] = useState(false);
  const [auxHydrated, setAuxHydrated] = useState(() => !entry || auxState === 'ready');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 服务端说这份价目表里已经有同名的（CY4）：弹框列出来，确认后带 confirmSameName 再提交 */
  const [sameName, setSameName] = useState<PriceSameNameItem[] | null>(null);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const setAux = <K extends 'clockKind' | 'prepMinutes' | 'strength' | 'essentialOil' | 'heatTherapy' | 'popular' | 'noServiceFee'>(k: K, v: Form[K]) => {
    setAuxDirty(true);
    setForm((f) => ({ ...f, [k]: v }));
  };
  useEffect(() => {
    if (!entry || auxState !== 'ready' || auxHydrated || auxDirty) return;
    setForm((f) => ({
      ...f,
      clockKind: linkedItem?.clockKind ?? 'none',
      prepMinutes: linkedItem?.prepMinutes ? String(linkedItem.prepMinutes) : '',
      strength: linkedItem?.strength ?? 'none',
      essentialOil: linkedItem?.essentialOil ?? false,
      heatTherapy: linkedItem?.heatTherapy ?? false,
      popular: linkedItem?.popular ?? false,
      noServiceFee: linkedItem?.noServiceFee ?? false,
    }));
    setAuxHydrated(true);
  }, [entry, auxState, linkedItem, auxHydrated, auxDirty]);
  // 若新建时项目分类列表异步回来，自动对齐默认分类 ID
  const resolvedGroupId = form.roomGroupId ?? (form.sheet === 'massage' ? (itemGroups.find((g) => g.name === form.section)?.id ?? defaultGroup?.id ?? null) : null);
  const resolvedSection = form.sheet === 'massage' && resolvedGroupId !== null ? (itemGroups.find((g) => g.id === resolvedGroupId)?.name ?? form.section) : form.section;
  const effectiveForm = form.sheet === 'massage' ? { ...form, roomGroupId: resolvedGroupId, section: resolvedSection } : form;
  const { entry: next, aux, problems } = entryOf(base, effectiveForm);
  const creating = !entry;
  const isFee = form.kind === 'service_fee';
  const sendAux = setActive && aux && (creating || (auxState === 'ready' && auxHydrated && auxDirty));
  const save = async (confirmSameName = false) => {
    setBusy(true);
    setError(null);
    try {
      // 每次保存用新的操作编号：先把编号和原请求记在本机并读回核对，记不下就不发（AGENTS.md「结果待确认」）
      // 同名确认后再提交也换新编号：前一次已被明确拒绝（PRICE_NAME_SAME），这是新的一笔
      const key = uuid();
      const body = {
        ...next,
        ...(sendAux ? { aux } : {}),
        reason: form.reason.trim(),
        opKey: key,
        ...(creating && confirmSameName ? { confirmSameName: true } : {}),
      };
      const saved = await sendErpOp<PriceCatalogEntry>({
        key,
        type: 'price_entry',
        url: creating ? `/api/admin/price-catalog/sets/${setId}/entries` : `/api/admin/price-catalog/entries/${entry.id}`,
        body: creating ? body : { ...body, version: entry.version },
        summary: `${creating ? '新增' : '修改'}「${next.name}」`,
        staffName: session.staff.displayName,
      });
      setSameName(null);
      onSaved(saved);
    } catch (e) {
      setSameName(null);
      if (e instanceof UncertainError) onUncertain();
      else if (e instanceof ApiError && e.code === 'PRICE_NAME_SAME' && Array.isArray(e.details?.sameName)) setSameName(e.details.sameName as PriceSameNameItem[]);
      else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const changeSheet = (sheet: PriceSheet) => {
    const b = blankEntry(sheet, defaultGroup);
    setBase(b);
    setForm({ ...formOf(b), name: form.name, reason: form.reason });
  };
  const extraLabel = form.sheet === 'entertainment' ? '加钟价' : '超时价';
  return (
    <Dialog
      open={open}
      onClose={onClose}
      width="max-w-2xl"
      title={creating ? '新增一项' : `修改「${entry.name}」`}
      description={creating ? '新增的项目排在这张表最后；名称在同一个板块、同一个分类里不能重复；别处已有同名的，会先请你确认。' : '改价留痕：记下经办人、时间与旧价 → 新价。'}
      footer={<DialogActions busy={busy} onCancel={onClose} onConfirm={save} cancelDisabled={false} label={creating ? '新增' : '保存'} disabled={problems.length > 0} testId="price-entry-save" />}
    >
      <div className="grid gap-4 sm:grid-cols-2" data-testid="price-entry-form">
        {creating && (
          <>
            <Field label="工作表" htmlFor="pe-sheet" hint="房间价格在「房间 → 价格表」维护；零点菜品在「餐饮 → 菜品管理」维护">
              <Select id="pe-sheet" value={form.sheet} onChange={(e) => changeSheet(e.target.value as PriceSheet)} data-testid="price-entry-sheet">
                {optionList(PRICE_ADDABLE_SHEETS, (s) => [s, PRICE_SHEET_NAMES[s]])}
              </Select>
            </Field>
            <Field label="种类" htmlFor="pe-kind">
              <Select id="pe-kind" value={form.kind} onChange={(e) => set('kind', e.target.value as PriceKind)}>
                {optionList(PRICE_SHEET_KINDS[form.sheet], (k) => [k, PRICE_KIND_LABELS[k]])}
              </Select>
            </Field>
          </>
        )}
        {/* 项目编码（2026-12-09《ERP 供应链模块优化》需求 11）：系统生成，改名、改价都不变，这里只看不改 */}
        <Field label="项目编码" htmlFor="pe-item-code" hint={creating ? '保存后按板块自动生成' : '系统生成，改名、改价都不变'}>
          <Input id="pe-item-code" value={creating ? '' : (entry?.itemCode ?? '')} placeholder={creating ? '自动生成' : '—'} readOnly disabled data-testid="price-entry-item-code" />
        </Field>
        <Field label="名称" htmlFor="pe-name">
          <Input id="pe-name" data-autofocus value={form.name} maxLength={48} onChange={(e) => set('name', e.target.value)} data-testid="price-entry-name" />
        </Field>
        <Field label="原始编号" htmlFor="pe-code" hint="表格里的原始编号，可不填；与项目编码无关">
          <Input id="pe-code" value={form.code} maxLength={12} onChange={(e) => set('code', e.target.value)} />
        </Field>
        {form.sheet === 'massage' ? (
          <Field label="项目分类" htmlFor="pe-section" hint="来自「价目与套餐 → 项目分类」唯一主源；排房请在「房间 → 项目与房间」设置">
            {itemGroups.length > 0 ? (
              <Select
                id="pe-section"
                value={resolvedGroupId !== null ? String(resolvedGroupId) : `name:${form.section}`}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v.startsWith('name:')) {
                    setForm((f) => ({ ...f, roomGroupId: null, section: v.slice(5) }));
                  } else {
                    const id = Number(v);
                    const g = itemGroups.find((x) => x.id === id);
                    setForm((f) => ({ ...f, roomGroupId: id, section: g?.name ?? f.section }));
                  }
                }}
                data-testid="price-entry-section"
              >
                {resolvedGroupId === null && form.section && <option value={`name:${form.section}`}>{form.section}（未建档，保存后自动建类）</option>}
                {optionList(itemGroups, (g) => [String(g.id), g.name])}
              </Select>
            ) : (
              <Select id="pe-section" value={form.section} onChange={(e) => set('section', e.target.value)} data-testid="price-entry-section">
                {optionList(MASSAGE_ALL_SECTIONS, (s) => [s, s])}
              </Select>
            )}
          </Field>
        ) : (
          <Field label="类型" htmlFor="pe-section" hint="表格里「类型」一列，可不填">
            <Input id="pe-section" value={form.section} maxLength={20} onChange={(e) => set('section', e.target.value)} />
          </Field>
        )}

        {isFee ? (
          <Field label="比例（%）" htmlFor="pe-rate" hint="只用于「价目试算」，10 表示 10%；真正结账收多少在「手牌与前台」和桌台里设">
            <Input id="pe-rate" inputMode="decimal" value={form.ratePercent} onChange={(e) => set('ratePercent', e.target.value)} data-testid="price-entry-rate" />
          </Field>
        ) : (
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <span className="text-[13px] font-semibold text-ink-2">价格</span>
            <Segmented<PriceMode>
              size="sm"
              className="self-start"
              value={form.priceMode}
              onChange={(v) => set('priceMode', v)}
              ariaLabel="价格形态"
              options={[
                { value: 'single', label: '单价' },
                { value: 'dual', label: '专业 / 资深' },
                { value: 'none', label: '待定价' },
              ]}
            />
            {derivedMainPrice(base) !== undefined && form.priceMode !== 'none' ? (
              <p className="text-[12.5px] text-ink-3" data-testid="price-entry-derived">
                主价格按下面分档的最低价：{next.priceCents === null ? '—' : formatYuan(next.priceCents)}（改分档价，主价格跟着变）
              </p>
            ) : form.priceMode === 'none' ? (
              <p className="text-[12.5px] text-ink-3">没有价格：页面写「待定价」，不存 0 元。</p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-3">
                <MoneyInput
                  aria-label={form.priceMode === 'dual' ? '专业价' : '价格'}
                  placeholder={form.priceMode === 'dual' ? '专业价' : '价格'}
                  value={form.price}
                  onChange={(e) => set('price', e.target.value)}
                  data-testid="price-entry-price"
                />
                {form.priceMode === 'dual' && (
                  <MoneyInput aria-label="资深价" placeholder="资深价" value={form.price2} onChange={(e) => set('price2', e.target.value)} data-testid="price-entry-price2" />
                )}
                <Input aria-label="单位" placeholder="单位（位、份……）" value={form.unit} maxLength={8} onChange={(e) => set('unit', e.target.value)} />
              </div>
            )}
          </div>
        )}

        {base.variants.length > 0 && (
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <span className="text-[13px] font-semibold text-ink-2">分档价格</span>
            <div className="grid gap-2 sm:grid-cols-2">
              {base.variants.map((v, i) => (
                <label key={i} className="flex items-center gap-2 text-[13px]">
                  <span className="w-28 shrink-0 text-ink-2">
                    {v.label}
                    {v.unit ? `（${v.unit}）` : ''}
                  </span>
                  <MoneyInput
                    aria-label={`分档「${v.label}」的价格`}
                    value={form.variants[i]?.price ?? ''}
                    onChange={(e) =>
                      set(
                        'variants',
                        form.variants.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)),
                      )
                    }
                  />
                </label>
              ))}
            </div>
          </div>
        )}

        {!isFee && (
          <Field label={form.sheet === 'massage' ? '时长（分钟）' : '含时长（分钟）'} htmlFor="pe-duration" hint={form.sheet === 'massage' ? undefined : '基础价含多少分钟（2 小时填 120）'}>
            <Input id="pe-duration" inputMode="numeric" value={form.duration} onChange={(e) => set('duration', e.target.value)} />
          </Field>
        )}
        {form.sheet === 'entertainment' && (
          <>
            <Field label={extraLabel} htmlFor="pe-extra" hint="切换生效时才带到台位；改生效中的这一项，已有台位的加钟价和时长不跟着变">
              <div className="grid grid-cols-2 gap-2">
                <MoneyInput id="pe-extra" value={form.extraPrice} onChange={(e) => set('extraPrice', e.target.value)} data-testid="price-entry-extra" />
                <Input aria-label="每次多少分钟" placeholder="每次分钟（60）" inputMode="numeric" value={form.extraMinutes} onChange={(e) => set('extraMinutes', e.target.value)} />
              </div>
            </Field>
            <Field label="台位数" htmlFor="pe-units" hint="只作记录，不会按它增减台位">
              <Input id="pe-units" inputMode="numeric" value={form.units} onChange={(e) => set('units', e.target.value)} />
            </Field>
          </>
        )}
        {form.sheet === 'store' && !isFee && form.kind !== 'ticket' && (
          <Field label="时段" htmlFor="pe-ws" hint="跨零点的结束早于开始，如 21:00 – 11:00">
            <div className="grid grid-cols-2 gap-2">
              <Input id="pe-ws" placeholder="开始 7:30" value={form.windowStart} onChange={(e) => set('windowStart', e.target.value)} />
              <Input aria-label="结束时刻" placeholder="结束 10:00" value={form.windowEnd} onChange={(e) => set('windowEnd', e.target.value)} />
            </div>
          </Field>
        )}
        {form.sheet === 'massage' && (
          <>
            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] font-semibold text-ink-2">
                适用场所说明<span className="ml-1.5 text-[12px] font-normal text-ink-3">仅作文本记录；实际排房唯一看「房间 → 项目与房间」矩阵</span>
              </span>
              <div className="flex flex-wrap gap-3 text-[13px]">
                {(Object.keys(PRICE_VENUE_LABELS) as PriceVenue[]).map((v) => (
                  <label key={v} className="flex items-center gap-1.5">
                    <input type="checkbox" checked={form.venues.includes(v)} onChange={(e) => set('venues', e.target.checked ? [...form.venues, v] : form.venues.filter((x) => x !== v))} />
                    {PRICE_VENUE_LABELS[v]}
                  </label>
                ))}
              </div>
            </div>
            <Field label="适用性别" htmlFor="pe-gender">
              <Select id="pe-gender" value={form.gender} onChange={(e) => set('gender', e.target.value as PriceGender | '')}>
                <option value="">不限</option>
                {optionList(Object.keys(PRICE_GENDER_LABELS) as PriceGender[], (g) => [g, PRICE_GENDER_LABELS[g]])}
              </Select>
            </Field>
            {setActive && (
              <details className="rounded-lg border border-line bg-paper/60 p-3 sm:col-span-2" data-testid="price-entry-aux">
                <summary className="cursor-pointer text-[13px] font-semibold text-ink-2">项目辅助属性（钟型、力道、精油、热疗、泡池准备、服务费）</summary>
                {!creating && auxState !== 'ready' ? (
                  <p className="mt-2 text-[12.5px] text-ink-3">
                    {auxState === 'loading' ? '正在读取该项目当前的辅助属性，请稍候…（直接保存价目不会改动原辅助属性）' : '辅助属性暂未加载，直接保存价目不会改动原辅助属性。'}
                  </p>
                ) : (
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <Field label="钟型" hint="留空按时长与单双钟分界自动判断">
                      <Segmented
                        value={form.clockKind}
                        onChange={(v) => setAux('clockKind', v)}
                        ariaLabel="钟型"
                        options={[{ value: 'none' as const, label: '自动' }, ...CLOCK_KINDS.map((k) => ({ value: k, label: CLOCK_KIND_LABELS[k] }))]}
                      />
                    </Field>
                    <Field label="泡池准备（分钟）" htmlFor="pe-prep" hint="选填，留空按区域默认">
                      <Input
                        id="pe-prep"
                        inputMode="numeric"
                        value={form.prepMinutes}
                        onChange={(e) => setAux('prepMinutes', e.target.value.replace(/[^\d]/g, ''))}
                        className="num"
                        placeholder="默认"
                      />
                    </Field>
                    <Field label="力道标签" className="sm:col-span-2">
                      <Segmented
                        value={form.strength}
                        onChange={(v) => setAux('strength', v)}
                        ariaLabel="力道"
                        options={[{ value: 'none' as const, label: '不标注' }, ...STRENGTHS.map((v) => ({ value: v, label: STRENGTH_LABELS[v] }))]}
                      />
                    </Field>
                    <div className="flex flex-wrap gap-2 sm:col-span-2">
                      {(
                        [
                          ['精油', form.essentialOil, (v: boolean) => setAux('essentialOil', v)],
                          ['热疗', form.heatTherapy, (v: boolean) => setAux('heatTherapy', v)],
                          ['超人气', form.popular, (v: boolean) => setAux('popular', v)],
                          ['不收服务费', form.noServiceFee, (v: boolean) => setAux('noServiceFee', v)],
                        ] as const
                      ).map(([label, on, setOn]) => (
                        <button
                          key={label}
                          type="button"
                          role="switch"
                          aria-checked={on}
                          onClick={() => setOn(!on)}
                          className={cn('tap relative h-9 rounded-full border px-3.5 text-[13px] font-semibold', on ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-card text-ink-2')}
                        >
                          {on ? '✓ ' : ''}
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </details>
            )}
          </>
        )}
        {!isFee && (
          <label className="flex items-center gap-2 text-[13px] font-semibold text-ink-2 sm:col-span-2">
            <input type="checkbox" checked={form.orderable} onChange={(e) => set('orderable', e.target.checked)} data-testid="price-entry-orderable" />
            可以下单
          </label>
        )}
        <Field label="备注" htmlFor="pe-note" className="sm:col-span-2" hint="只在这里和导出的表里看，前台不显示">
          <Textarea id="pe-note" rows={2} value={form.note} maxLength={400} onChange={(e) => set('note', e.target.value)} />
        </Field>
        <Field label={creating ? '原因（可不填）' : '改动原因（可不填）'} htmlFor="pe-reason" className="sm:col-span-2" hint="会记在改动记录里">
          <Input id="pe-reason" value={form.reason} maxLength={200} onChange={(e) => set('reason', e.target.value)} data-testid="price-entry-reason" />
        </Field>
      </div>
      {problems.length > 0 && (
        <ul className="mt-4 space-y-0.5 rounded-lg border border-clay/40 bg-clay-soft/30 px-3 py-2 text-[12.5px] text-clay" data-testid="price-entry-problems">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {error && <Notice tone="error" title={error} className="mt-4" />}
      <Dialog
        open={!!sameName}
        onClose={() => !busy && setSameName(null)}
        title={`已经有同名的「${next.name}」`}
        description="名称相同的项目在收银、点单里容易选错。确认是另一样东西（比如不同分类、不同规格）再新增。"
        width="max-w-md"
        footer={
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setSameName(null)} data-testid="price-entry-same-cancel">
              不加了
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void save(true)} data-testid="price-entry-same-confirm">
              仍然新增
            </Button>
          </>
        }
      >
        <p className="text-[13px] text-ink-2">这份价目表里在用的同名项目：</p>
        <ul className="mt-2 space-y-1.5" data-testid="price-entry-same-list">
          {(sameName ?? []).map((r, i) => (
            <li key={`${r.sheet}-${r.code}-${i}`} className="rounded-lg border border-line px-3 py-2 text-[13px]">
              <span className="font-semibold text-ink">{r.name}</span>
              <span className="ml-2 text-ink-3">{[PRICE_SHEET_NAMES[r.sheet], r.section, r.category].filter(Boolean).join(' · ')}</span>
              {(r.itemCode || r.code) && <span className="ml-2 font-mono text-[12px] text-ink-3">{r.itemCode || r.code}</span>}
            </li>
          ))}
        </ul>
      </Dialog>
    </Dialog>
  );
}

/** 改了什么（「标签 旧 → 新」一行一个） */
export function ChangeLines({ change }: { change: PriceChange }) {
  const lines = priceChangeLines(change.before, change.after, formatYuan);
  if (change.action === 'deactivate' || change.action === 'reactivate') return <span className="text-ink-3">{PRICE_CHANGE_LABELS[change.action]}</span>;
  if (lines.length === 0) return <span className="text-ink-3">没有改动</span>;
  return (
    <span className="flex flex-col gap-0.5">
      {lines.map((l) => (
        <span key={l.label} data-testid="price-change-line">
          <span className="text-ink-3">{l.label}：</span>
          {change.before ? (
            <>
              <span className="text-ink-3 line-through decoration-ink-4">{l.from}</span>
              <span className="mx-1 text-ink-4">→</span>
            </>
          ) : null}
          <span className="font-semibold">{l.to}</span>
        </span>
      ))}
    </span>
  );
}

/** 一项的改动记录 */
export function PriceEntryHistory({ setId, entry, onClose }: { setId: number; entry: PriceCatalogEntry | null; onClose: () => void }) {
  const q = useQuery({
    queryKey: ['admin', 'price-catalog', 'changes', setId, entry?.id ?? 0],
    queryFn: () => api.get<PriceChange[]>(`/api/admin/price-catalog/sets/${setId}/changes?entryId=${entry!.id}`),
    enabled: !!entry,
  });
  return (
    <Dialog open={!!entry} onClose={onClose} title={entry ? `「${entry.name}」的改动记录` : ''} width="max-w-xl">
      {q.isPending ? (
        <Skeleton className="h-24" />
      ) : q.isError ? (
        <LoadFailed title="改动记录取不回来" onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <p className="text-[13px] text-ink-3">还没有改动：价格照导入时的表格。</p>
      ) : (
        <ul className="divide-y divide-line/70 text-[13px]" data-testid="price-entry-history">
          {q.data.map((c) => (
            <li key={c.id} className="py-2.5">
              <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3">
                <Badge tone={c.priceChanged ? 'ember' : 'neutral'}>{PRICE_CHANGE_LABELS[c.action]}</Badge>
                {c.staffName} · {formatDateTime(c.createdAt)}
                {c.reason && <span>· 原因：{c.reason}</span>}
              </div>
              <div className="mt-1">
                <ChangeLines change={c} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
