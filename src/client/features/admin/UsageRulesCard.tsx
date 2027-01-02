// 后台「房间 → 规则 → 派对房等（开单即占用）」（D37 / D39，v0.7.19）：哪些业态的房间按「有开着的使用单」算使用中（默认派对房、宠物轰趴房、娱乐室，待确认）。
// 这些房间不派技师，在「客房 → 平面图」点房间开单、结束、撤单；客房、技师服务类的业态不能选（它们按入住单、钟单算占用）。
// 计费（v0.7.28，N2）：按业态选价目表里的「房费项目」（价格是每小时多少，分类就是部门）、起步时长、计费单位、开台费项目；
// 设了的，结束使用时按时长把房费挂到使用人的手牌账单上，结账前要先结束。没设的照旧不收费。
// 店主 2026-12-20（JG58、JG59）：收费完全照「房间 → 价格表」，不看「新房费计价」开关；这里照价格表显示每个业态的房归哪几行、怎么收（只读，改价去价格表）。
// 价格表里没有的房（或那一行收法不适用）才照这里设的计费收；全都在价格表里的业态不再显示这里的计费。
// 店主 2027-01-02（JD13）：照这里收的房开着时改了价，整段按新价收。改的时候在「保存」上面列出此刻还开着的那几间，保存以后的提示再写一句；不拦、不多一步。

import { useState } from 'react';
import { Link } from 'react-router';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ADMIN_SECTIONS } from '@shared/admin';
import {
  DEFAULT_USAGE_BUSINESS_TYPES,
  DEFAULT_USAGE_MIN_MINUTES,
  DEFAULT_USAGE_STEP_MINUTES,
  MAX_USAGE_MIN_MINUTES,
  pricingText,
  repricedNotes,
  USAGE_STEP_OPTIONS,
  usageFeeItems,
  type UsagePricing,
  type UsageRepriced,
  type UsageRulePrices,
  type UsageRules,
  type UsageRulesSaved,
} from '@shared/usages';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { useCatalog } from '../../lib/queries';
import { isTechnicianBusinessType, ROOM_BUSINESS_TYPE, SPACE_BUSINESS_TYPES } from '@shared/spaces';
import { api } from '../../lib/api';
import { useCan } from '../../lib/session';
import { invalidateDomain } from '../../lib/queryDomains';
import { useDebounced } from '../../lib/useDebounced';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Button, Input, Notice, PendingBadge, Select, Skeleton } from '../../components/ui';
import { useSaving } from './useSaving';
import { optionList } from './formParts';
import { flipped } from './listOps';

const key = ['admin', 'usage-rules'] as const;
const pricesKey = ['admin', 'usage-rules', 'prices'] as const;
/** 可以选的业态：台账里的业态里，客房与技师服务类以外的 */
const CANDIDATES = SPACE_BUSINESS_TYPES.filter((t) => t !== ROOM_BUSINESS_TYPE && !isTechnicianBusinessType(t));

/** 照现在填的保存，此刻还开着的哪几间会跟着变（JD13）：停一下再查，没有就什么都不写；查不到也照样能保存，保存以后的提示里还会写 */
function OpenRoomsNotice({ body }: { body: string }) {
  const settled = useDebounced(body, 300);
  const open = useQuery({
    queryKey: [...key, 'open', settled],
    queryFn: () => api.post<UsageRepriced[]>('/api/admin/usage-rules/open', JSON.parse(settled) as object),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  if (open.isError) return <p className="text-[12.5px] text-clay">没查到现在有没有开着的房会跟着变，保存以后看屏幕上方的提示。</p>;
  const notes = repricedNotes(open.data ?? []);
  if (!notes.length) return null;
  return (
    <Notice tone="warning" data-testid="usage-rules-open">
      {notes.map((n) => (
        <p key={n}>{n}</p>
      ))}
      <p>从开单起整段都这样算。想照原来的价收，先请前台结束这几间，再保存。</p>
    </Notice>
  );
}

export function UsageRulesCard() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const rules = useQuery({ queryKey: key, queryFn: () => api.get<UsageRules>('/api/admin/usage-rules') });
  // JG58：每个业态在价格表里的几行（只读）
  const prices = useQuery({ queryKey: pricesKey, queryFn: () => api.get<UsageRulePrices>('/api/admin/usage-rules/prices') });
  const [draft, setDraft] = useState<string[] | null>(null);
  const [pricingDraft, setPricingDraft] = useState<Record<string, UsagePricing> | null>(null);
  const catalog = useCatalog(true);
  const [extra, setExtra] = useState('');
  /** 哪几个业态展开了「其他项目」（默认只列对应的） */
  const [showAll, setShowAll] = useState<Set<string>>(new Set());
  /** 手填价格输入框里的文字（按业态）；保存后清掉 */
  const [priceText, setPriceText] = useState<Record<string, string>>({});
  const { busy, error, run } = useSaving();
  if (!rules.data) return rules.isError ? <LoadFailed title="开单计费规则加载失败" onRetry={() => void rules.refetch()} retrying={rules.isFetching} /> : <Skeleton className="h-14" />;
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
  const body = { businessTypes: current, pricing: Object.fromEntries(Object.entries(pricing).filter(([t]) => current.includes(t))) };
  const save = () =>
    run(async () => {
      const { repriced = [], ...next } = await api.put<UsageRulesSaved>('/api/admin/usage-rules', body);
      qc.setQueryData(key, next);
      setDraft(null);
      setPricingDraft(null);
      setPriceText({});
      await invalidateDomain(qc, 'rooms', { keep: key });
      toast({ tone: 'success', title: '开单即占用的业态与计费已保存', body: repricedNotes(repriced, 5).join('；') || undefined });
    });
  return (
    <details className="space-y-3 rounded-lg border border-line bg-card px-5 open:pb-5" data-testid="usage-rules">
      <summary className="cursor-pointer py-4 font-semibold text-ink">
        派对房等：开单即占用 {isDefault && <PendingBadge />}
        <span className="ml-2 text-[13px] text-ink-3">
          {current.length} 个业态 {busy ? '保存中' : error || prices.isError || priceInvalid ? '请核对计费' : dirty || extra.trim() ? '未保存' : ''}
        </span>
      </summary>
      <p className="text-[13px] text-ink-2">不派技师。结束使用时房费挂到手牌，结账前须先结束。未设置计费的场次费由前台另挂。</p>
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
        <p className="text-[12.5px] text-ink-3">依次按房间价格表、价目表「轰趴房」房号、下方计费。已开单保留开单时的价格。</p>
        {prices.isError && (
          <LoadFailed title="价格表那几行取不回来：下面的计费只管价格表里没有的房，请重试再看" onRetry={() => void prices.refetch()} retrying={prices.isFetching} testId="usage-price-table-error" />
        )}
        {current.map((t) => {
          const p = pricing[t];
          const table = rules.data?.leisureTypes?.includes(t);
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
          const pt = prices.data?.types.find((x) => x.businessType === t);
          // 这个业态的房全在价格表里：不再显示这里的计费（照价格表收）
          const covered = !!pt && pt.rows.length > 0 && pt.outside.length === 0;
          return (
            <div key={t} className="space-y-1.5">
              {pt && pt.rows.length > 0 && (
                <div className="space-y-1 rounded-md border border-pine/40 bg-pine-tint/40 px-3 py-2 text-[13px]" data-testid={`usage-price-table-${t}`}>
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="w-24 font-semibold">{t}</span>
                    <span className="font-semibold text-pine">照价格表收</span>
                    <Link to={`${ADMIN_SECTIONS.rooms.path}/types`} className="text-[12.5px] text-pine underline-offset-2 hover:underline" data-testid={`usage-price-table-link-${t}`}>
                      去价格表改价 →
                    </Link>
                  </p>
                  <ul className="space-y-0.5 text-ink-2">
                    {pt.rows.map((r) => (
                      <li key={r.categoryId} data-testid={`usage-price-row-${t}-${r.name}`}>
                        {r.group ? `${r.group} · ` : ''}
                        <b className="text-ink">{r.name}</b>：{r.text}
                        <span className="text-ink-3">（{r.rooms.join('、')}）</span>
                      </li>
                    ))}
                  </ul>
                  {pt.outside.length > 0 && (
                    <p className="text-[12px] text-clay" data-testid={`usage-price-outside-${t}`}>
                      价格表里没有的 {pt.outside.join('、')}：照下面设的计费收（要照价格表收，在价格表里把它们归到一行、设好怎么收）
                    </p>
                  )}
                  {covered && p && <p className="text-[12px] text-ink-3">已开单保留原价。</p>}
                </div>
              )}
              {!covered && (
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-line px-3 py-2 text-[13px]" data-testid={`usage-pricing-${t}`}>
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
                      <option key={i.id} value={i.id} disabled={table && i.id === p?.openFeeItemId}>
                        {i.name}（{formatYuan(i.price)}/小时 · {i.category || '未分类'}）
                      </option>
                    ))}
                  </Select>
                  {matched.length === 0 && !all && !p && <span className="text-[12px] text-ink-3">价目里没有名称或分类带「{t}」的项目</span>}
                  {others.length > 0 && (
                    <label className="flex items-center gap-1 text-[12px] text-ink-3">
                      <input type="checkbox" className="size-4 accent-pine" checked={showAll.has(t)} onChange={() => setShowAll((cur) => flipped(cur, t))} data-testid={`usage-pricing-all-${t}`} />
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
                          {optionList(USAGE_STEP_OPTIONS, (m) => [m, m])}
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
                        {optionList(
                          listed.filter((i) => !table || i.id !== p.feeItemId),
                          (i) => [i.id, `开台费：${i.name}（${formatYuan(i.price)}）`],
                        )}
                      </Select>
                      {item && <span className="w-full text-[12px] text-ink-3">{pricingText({ ...p, hourPrice, openFee: open?.price ?? 0 }, formatYuan)}</span>}
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
        <p className="text-[12px] text-ink-3">留空按项目价，房费归项目所属部门。找不到时勾选「其他项目」。</p>
      </div>
      {editable && dirty && !priceInvalid && <OpenRoomsNotice body={JSON.stringify(body)} />}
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
    </details>
  );
}
