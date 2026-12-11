// 后台「客房 → 派对房等（开单即占用）」（D37 / D39，v0.7.19）：哪些业态的房间按「有开着的使用单」算使用中（默认派对房、宠物轰趴房、娱乐室，待确认）。
// 这些房间不派技师，在「客房 → 平面图」点房间开单、结束、撤单；客房、技师服务类的业态不能选（它们按入住单、钟单算占用）。
// 计费（v0.7.28，N2）：按业态选价目表里的「房费项目」（价格是每小时多少，分类就是部门）、起步时长、计费单位、开台费项目；
// 设了的，结束使用时按时长把房费挂到使用人的手牌账单上，结账前要先结束。没设的照旧不收费。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DEFAULT_USAGE_BUSINESS_TYPES,
  DEFAULT_USAGE_MIN_MINUTES,
  DEFAULT_USAGE_STEP_MINUTES,
  MAX_USAGE_MIN_MINUTES,
  pricingText,
  USAGE_STEP_OPTIONS,
  usageFeeItems,
  type UsagePricing,
  type UsageRules,
} from '@shared/usages';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { useCatalog } from '../../lib/queries';
import { isTechnicianBusinessType, ROOM_BUSINESS_TYPE, SPACE_BUSINESS_TYPES } from '@shared/spaces';
import { api, errorMessage } from '../../lib/api';
import { useCan } from '../../lib/session';
import { useToast } from '../../components/Toast';
import { Button, Card, Input, Notice, PendingBadge, SectionTitle, Select, Skeleton } from '../../components/ui';

const key = ['admin', 'usage-rules'] as const;
/** 可以选的业态：台账里的业态里，客房与技师服务类以外的 */
const CANDIDATES = SPACE_BUSINESS_TYPES.filter((t) => t !== ROOM_BUSINESS_TYPE && !isTechnicianBusinessType(t));

export function UsageRulesCard() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const rules = useQuery({ queryKey: key, queryFn: () => api.get<UsageRules>('/api/admin/usage-rules') });
  const [draft, setDraft] = useState<string[] | null>(null);
  const [pricingDraft, setPricingDraft] = useState<Record<string, UsagePricing> | null>(null);
  const catalog = useCatalog(true);
  const [extra, setExtra] = useState('');
  /** 哪几个业态展开了「其他项目」（默认只列对应的） */
  const [showAll, setShowAll] = useState<Set<string>>(new Set());
  /** 手填价格输入框里的文字（按业态）；保存后清掉 */
  const [priceText, setPriceText] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!rules.data) return <Skeleton className="h-28" />;
  const current = draft ?? rules.data.businessTypes;
  const pricing = pricingDraft ?? rules.data.pricing ?? {};
  const dirty = draft !== null || pricingDraft !== null;
  /** 有价格写得不对（不是金额）的不能保存 */
  const priceInvalid = Object.values(priceText).some((v) => !!v.trim() && parseYuan(v) === null);
  const items = catalog.data?.items ?? [];
  const setPricing = (type: string, p: UsagePricing | null) => {
    const next = { ...pricing };
    if (p) next[type] = p;
    else delete next[type];
    setPricingDraft(next);
  };
  const options = [...new Set([...CANDIDATES, ...rules.data.businessTypes, ...current])];
  const editable = can('settings.manage');
  const isDefault = current.length === DEFAULT_USAGE_BUSINESS_TYPES.length && DEFAULT_USAGE_BUSINESS_TYPES.every((t) => current.includes(t));
  const toggle = (t: string) => setDraft(current.includes(t) ? current.filter((x) => x !== t) : [...current, t]);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await api.put<UsageRules>('/api/admin/usage-rules', {
        businessTypes: current,
        pricing: Object.fromEntries(Object.entries(pricing).filter(([t]) => current.includes(t))),
      });
      qc.setQueryData(key, next);
      setDraft(null);
      setPricingDraft(null);
      setPriceText({});
      await qc.invalidateQueries({ queryKey: ['rooms'] });
      toast({ tone: 'success', title: '开单即占用的业态与计费已保存' });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="space-y-3 p-5" data-testid="usage-rules">
      <div className="flex items-center gap-2">
        <SectionTitle>派对房等：开单即占用</SectionTitle>
        {isDefault && <PendingBadge />}
      </div>
      <p className="text-[13px] leading-relaxed text-ink-2">
        这些业态的房间不派技师，在「客房 → 平面图」点房间「开单」（选在店客人的手牌）即显示使用中；结束使用、使用人结账或撤单后空闲。
        设了计费的，结束使用时按时长把房费挂到使用人的手牌账单上（结账前要先结束）；没设的场次费到前台另挂。
      </p>
      <div className="flex flex-wrap gap-2">
        {options.map((t) => (
          <label key={t} className="flex items-center gap-1.5 rounded-full border border-line px-3 py-1 text-[13px]">
            <input type="checkbox" checked={current.includes(t)} disabled={!editable || busy} onChange={() => toggle(t)} className="size-4 accent-pine" data-testid={`usage-type-${t}`} />
            {t}
          </label>
        ))}
      </div>
      <div className="space-y-2" data-testid="usage-pricing">
        <p className="flex items-center gap-2 text-[13px] font-semibold text-ink">
          计费 <PendingBadge />
        </p>
        {current.map((t) => {
          const p = pricing[t];
          const item = p ? items.find((i) => i.id === p.feeItemId) : undefined;
          const open = p?.openFeeItemId ? items.find((i) => i.id === p.openFeeItemId) : undefined;
          // 店主 2026-12-07：只列对应的项目（名称或分类里有这个业态），不出现餐饮、技师项目；要别的点「其他项目」；已选的总在
          const [matched, others] = usageFeeItems(
            items.filter((i) => !i.deleted),
            t,
          );
          const all = showAll.has(t);
          const listed = [...matched, ...(all ? others : []), ...[item, open].filter((x): x is NonNullable<typeof x> => !!x && !matched.includes(x) && !(all && others.includes(x)))];
          const hourPrice = p?.hourPrice ?? item?.price ?? 0;
          return (
            <div key={t} className="flex flex-wrap items-center gap-2 rounded-md border border-line px-3 py-2 text-[13px]" data-testid={`usage-pricing-${t}`}>
              <span className="w-24 font-semibold">{t}</span>
              <Select
                value={p ? String(p.feeItemId) : ''}
                disabled={!editable || busy}
                onChange={(e) => {
                  const id = Number(e.target.value);
                  setPricing(
                    t,
                    // 8.2.20（Codex 审查）：换收银项目只换项目，别的照旧（「基础价 + 加钟」的加钟价不能丢，不然变成按小时价收）
                    id ? (p ? { ...p, feeItemId: id } : { feeItemId: id, minMinutes: DEFAULT_USAGE_MIN_MINUTES, stepMinutes: DEFAULT_USAGE_STEP_MINUTES, openFeeItemId: null }) : null,
                  );
                }}
                aria-label={`${t} 房费项目`}
                data-testid={`usage-pricing-item-${t}`}
                className="w-52"
              >
                <option value="">不计费</option>
                {listed.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}（{formatYuan(i.price)}/小时 · {i.category || '未分类'}）
                  </option>
                ))}
              </Select>
              {matched.length === 0 && !all && !p && <span className="text-[12px] text-ink-3">价目里没有名称或分类带「{t}」的项目</span>}
              {others.length > 0 && (
                <label className="flex items-center gap-1 text-[12px] text-ink-3">
                  <input
                    type="checkbox"
                    className="size-4 accent-pine"
                    checked={showAll.has(t)}
                    onChange={() =>
                      setShowAll((cur) => {
                        const next = new Set(cur);
                        if (next.has(t)) next.delete(t);
                        else next.add(t);
                        return next;
                      })
                    }
                    data-testid={`usage-pricing-all-${t}`}
                  />
                  其他项目
                </label>
              )}
              {p && (
                <label className="flex items-center gap-1 whitespace-nowrap">
                  {p.extraPrice != null ? '基础价' : '每小时'}
                  <Input
                    inputMode="decimal"
                    value={priceText[t] ?? (p.hourPrice == null ? '' : centsToInput(p.hourPrice))}
                    placeholder={item ? centsToInput(item.price) : ''}
                    invalid={!!priceText[t]?.trim() && parseYuan(priceText[t]!) === null}
                    disabled={!editable || busy}
                    onChange={(e) => {
                      // 元 → 分用 parseYuan（不经浮点）；写到一半（「12.」）先留着文字，能解析时才记进计费
                      const v = e.target.value;
                      setPriceText((cur) => ({ ...cur, [t]: v }));
                      const cents = parseYuan(v);
                      if (!v.trim()) setPricing(t, { ...p, hourPrice: null });
                      else if (cents !== null) setPricing(t, { ...p, hourPrice: cents });
                    }}
                    className="w-24"
                    fullWidth={false}
                    aria-label={`${t} 手填房费价格`}
                    data-testid={`usage-pricing-price-${t}`}
                  />
                  元<span className="text-[12px] text-ink-3">（空着按项目价）</span>
                </label>
              )}
              {p?.extraPrice != null && (
                <span className="text-[12px] font-semibold text-pine" data-testid={`usage-pricing-block-${t}`}>
                  基础价含起步时长，之后每 {p.stepMinutes} 分钟加钟 {formatYuan(p.extraPrice)}
                </span>
              )}
              {p && (
                <>
                  <label className="flex items-center gap-1 whitespace-nowrap">
                    起步
                    <Input
                      type="number"
                      min={0}
                      max={MAX_USAGE_MIN_MINUTES}
                      value={p.minMinutes}
                      disabled={!editable || busy}
                      onChange={(e) => setPricing(t, { ...p, minMinutes: Math.max(0, Math.min(MAX_USAGE_MIN_MINUTES, Math.round(Number(e.target.value) || 0))) })}
                      className="w-20"
                      fullWidth={false}
                      aria-label={`${t} 起步分钟`}
                    />
                    分钟
                  </label>
                  <label className="flex items-center gap-1 whitespace-nowrap">
                    每
                    <Select
                      value={String(p.stepMinutes)}
                      disabled={!editable || busy}
                      onChange={(e) => setPricing(t, { ...p, stepMinutes: Number(e.target.value) })}
                      aria-label={`${t} 计费单位`}
                      className="w-20"
                      fullWidth={false}
                    >
                      {USAGE_STEP_OPTIONS.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </Select>
                    分钟计一次
                  </label>
                  <Select
                    value={p.openFeeItemId ? String(p.openFeeItemId) : ''}
                    disabled={!editable || busy}
                    onChange={(e) => setPricing(t, { ...p, openFeeItemId: Number(e.target.value) || null })}
                    aria-label={`${t} 开台费项目`}
                    className="w-44"
                  >
                    <option value="">不收开台费</option>
                    {listed.map((i) => (
                      <option key={i.id} value={i.id}>
                        开台费：{i.name}（{formatYuan(i.price)}）
                      </option>
                    ))}
                  </Select>
                  {item && (
                    <span className="w-full text-[12px] text-ink-3">{pricingText({ hourPrice, minMinutes: p.minMinutes, stepMinutes: p.stepMinutes, openFee: open?.price ?? 0 }, formatYuan)}</span>
                  )}
                </>
              )}
            </div>
          );
        })}
        <p className="text-[12px] text-ink-3">
          只列名称或分类里有这个业态的项目（不列餐饮、技师项目），要用别的勾「其他项目」。价格可以直接手填，空着按项目的价格；项目决定房费记到哪个部门。房费项目在后台「价目表」里建。
        </p>
      </div>
      {editable && (
        <div className="flex flex-wrap items-center gap-2">
          <Input value={extra} maxLength={8} onChange={(e) => setExtra(e.target.value)} placeholder="台账里的其他业态名" className="w-44" aria-label="其他业态" />
          <Button
            size="sm"
            variant="ghost"
            disabled={!extra.trim() || current.includes(extra.trim())}
            onClick={() => {
              setDraft([...current, extra.trim()]);
              setExtra('');
            }}
          >
            加上
          </Button>
          <span className="flex-1" />
          <Button size="sm" variant="primary" loading={busy} disabled={!dirty || priceInvalid} onClick={save} data-testid="usage-rules-save">
            保存
          </Button>
        </div>
      )}
      {!editable && <p className="text-[12.5px] text-ink-3">只有店主能改</p>}
      {error && <Notice tone="error">{error}</Notice>}
    </Card>
  );
}
