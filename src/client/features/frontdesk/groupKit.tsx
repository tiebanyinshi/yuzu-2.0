/**
 * 团队接待（8.3.38 I09，docs/CASHIER_V8326.md 第 29 节）两处页面共用的部件：发卡台「团队」页签（GroupDeskPage）与管家的「团队预订」页。
 *   · 手写签字板：画在 canvas 上，记成笔画路径（只有 M、L 与数字，服务端再核一遍），不存整段 SVG；
 *   · 签名回显：自己套 SVG 外框画路径，不把任何存下来的标记原样渲染；
 *   · 新建 / 改预订、调人数的对话框。新建、签字带操作编号：发以前把原请求存进本机（groupOps.ts），没收到结果的内容锁住、
 *     只能按原内容重新提交；关掉对话框以后在页面上方的「没收到结果」里照样能原样重提（Codex 审查 c9f0843）。
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import {
  bookingQuote,
  dealPriceText,
  EMPTY_COVER_RULES,
  GROUP_PAY_MODE_LABELS,
  GROUP_PAY_MODES,
  MAX_GROUP_EXTRA_LEN,
  MAX_GROUP_EXTRAS,
  MAX_GROUP_SIZE,
  quotaText,
  quotaTotal,
  type GroupQuotaLine,
  signatureTerms,
  type GroupBookingDetail,
  type GroupBookingSummary,
  type GroupPackage,
  type GroupPayMode,
  type GroupSignature,
} from '@shared/group-reception';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import { useCan } from '../../lib/session';
import type { LocalOp } from '../../lib/localOps';
import { formatTime, uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Field, Input, MoneyInput, Notice, Segmented, Select, Textarea } from '../../components/ui';
import { groupOpLabel, useGroupOp, useGroupOps } from './groupOps';

export const groupKeys = {
  bookings: (date: string, q: string, all: boolean) => ['group-bookings', date, q, all] as const,
  booking: (id: number) => ['group-bookings', 'detail', id] as const,
  packages: (all: boolean) => ['group-packages', all] as const,
};

export function usePackages(all = false) {
  return useQuery({ queryKey: groupKeys.packages(all), queryFn: () => api.get<GroupPackage[]>(`/api/group-packages${all ? '?all=1' : ''}`) });
}

/** 没收到结果的新建预订、导入、签字（本人的）：只能原样重提，生效过的返回原来那一笔，不会多建一张。说明按请求内容生成（groupOps.ts） */
export function GroupOpsPanel({ className }: { className?: string }) {
  const send = useGroupOp();
  const ops = useGroupOps();
  const toast = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  if (!ops.length) return null;
  const resend = async (op: LocalOp) => {
    const label = groupOpLabel(op) ?? '这一笔';
    setBusy(op.key);
    try {
      await send(op);
      toast({ tone: 'success', title: `已确认：${label}` });
    } catch (e) {
      toast({ tone: 'error', title: `${label}：没确认`, body: errorMessage(e) });
    } finally {
      setBusy(null);
      await qc.invalidateQueries({ queryKey: ['group-bookings'] });
    }
  };
  return (
    <Notice tone="warning" title={`有 ${ops.length} 笔团队接待的操作没收到结果`} className={className} data-testid="group-pending-ops">
      <p>网络断了或超时，不知道生效没有：点「原样重提」核对，生效过的会返回原来那一笔，不会多建一张；确认以前别另外新建同一个团。</p>
      <ul className="mt-1.5 space-y-1.5">
        {ops.map((op) => (
          <li key={op.key} className="flex flex-wrap items-center gap-2 text-[13px]" data-testid="group-pending-op">
            <span className="min-w-0 flex-1">{groupOpLabel(op)}</span>
            <Button size="sm" loading={busy === op.key} icon={<RotateCw className="size-3.5" />} onClick={() => void resend(op)} data-testid="group-pending-resend">
              原样重提
            </Button>
          </li>
        ))}
      </ul>
    </Notice>
  );
}

/** 对话框里这一笔没收到结果时的提醒：内容锁住，只能按原内容重新提交 */
export function PendingLockNotice({ className }: { className?: string }) {
  return (
    <Notice tone="warning" title="这次提交没收到结果" className={className} data-testid="group-op-locked">
      内容先锁住：点「按原内容重新提交」核对结果；也可以关掉，在页面上方的提醒里重提。确认以后再改。
    </Notice>
  );
}

/** 签字板宽高（像素，存下来按这个比例画） */
const PAD = { w: 600, h: 200 } as const;
const round = (n: number) => Math.round(n * 10) / 10;

/** 手写签字板：返回笔画路径（M x y L x y …） */
export function SignaturePad({ onChange }: { onChange: (path: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<string[]>([]);
  const drawing = useRef(false);
  const point = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: round(((e.clientX - r.left) / r.width) * PAD.w), y: round(((e.clientY - r.top) / r.height) * PAD.h) };
  };
  const ctx2d = () => canvas.current?.getContext('2d') ?? null;
  useEffect(() => {
    const c = ctx2d();
    if (!c) return;
    c.lineWidth = 2.5;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    // 笔色照样式表的墨色（画布不认 CSS 变量，取算好的值）
    c.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--color-ink').trim() || 'black';
  }, []);
  const down = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = true;
    const p = point(e);
    strokes.current.push(`M${p.x} ${p.y}`);
    const c = ctx2d();
    c?.beginPath();
    c?.moveTo(p.x, p.y);
  };
  const move = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const p = point(e);
    strokes.current.push(`L${p.x} ${p.y}`);
    const c = ctx2d();
    c?.lineTo(p.x, p.y);
    c?.stroke();
  };
  const up = () => {
    if (!drawing.current) return;
    drawing.current = false;
    onChange(strokes.current.join(' '));
  };
  const clear = () => {
    strokes.current = [];
    ctx2d()?.clearRect(0, 0, PAD.w, PAD.h);
    onChange('');
  };
  return (
    <div className="grid gap-2">
      <canvas
        ref={canvas}
        width={PAD.w}
        height={PAD.h}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        className="aspect-[3/1] w-full touch-none rounded-md border border-dashed border-line-strong bg-paper"
        aria-label="在这里手写签名"
        data-testid="group-sign-pad"
      />
      <div className="flex items-center justify-between text-[12.5px] text-ink-3">
        <span>请负责人在框里手写签名</span>
        <Button size="sm" variant="ghost" onClick={clear} data-testid="group-sign-clear">
          清掉重签
        </Button>
      </div>
    </div>
  );
}

/** 签名回显 */
export function SignatureView({ sig }: { sig: GroupSignature }) {
  return (
    <figure className="grid gap-1" data-testid="group-signature">
      <svg viewBox={`0 0 ${sig.width} ${sig.height}`} className="aspect-[3/1] w-full max-w-[360px] rounded-md border border-line bg-paper" role="img" aria-label={`${sig.signerName} 的签名`}>
        <path d={sig.path} fill="none" stroke="var(--color-ink)" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <figcaption className="text-[12px] text-ink-3">
        {sig.signerName} 签于 {formatTime(sig.signedAt)} · 经办 {sig.operatorName}
      </figcaption>
    </figure>
  );
}

/** 负责人签字的对话框：确认内容按预订现在的样子显示（服务端存的以它自己生成的为准） */
export function SignDialog({ booking, open, onClose, onDone }: { booking: GroupBookingSummary; open: boolean; onClose: () => void; onDone: (b: GroupBookingDetail) => void }) {
  const [name, setName] = useState(booking.leaderName);
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = useMemo(() => (open ? uuid() : ''), [open]);
  const send = useGroupOp();
  const pendingOp = useGroupOps().find((op) => op.key === key);
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      onDone(
        await send<GroupBookingDetail>(
          pendingOp ?? {
            key,
            method: 'POST',
            url: `/api/group-bookings/${booking.id}/signatures`,
            body: { clientKey: key, signerName: name.trim(), path, width: PAD.w, height: PAD.h },
            summary: `「${booking.teamName}」负责人${name.trim()}签字`,
          },
        ),
      );
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="负责人签字确认"
      width="max-w-xl"
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" loading={busy} disabled={!pendingOp && (!path || !name.trim())} onClick={() => void submit()} data-testid="group-sign-submit">
            {pendingOp ? '按原内容重新提交' : '确认签字'}
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        <pre className="rounded-md bg-paper-2 px-3 py-2 font-sans text-[13px] whitespace-pre-wrap text-ink-2" data-testid="group-sign-terms">
          {signatureTerms(booking)}
        </pre>
        {pendingOp ? (
          <PendingLockNotice />
        ) : (
          <>
            <Field label="签字人">
              <Input value={name} maxLength={16} onChange={(e) => setName(e.target.value)} data-testid="group-sign-name" />
            </Field>
            <SignaturePad onChange={setPath} />
          </>
        )}
        {err && <Notice tone="error" title={err} />}
      </div>
    </Dialog>
  );
}

export interface BookingDraft {
  businessDate: string;
  teamName: string;
  leaderName: string;
  leaderPhone: string;
  expectedCount: string;
  packageId: number | null;
  payMode: GroupPayMode;
  specialRequirements: string;
  /** 每人成交价（元，输入框里的字）；空 = 照套餐优惠价（店主 2026-12-11，TD2） */
  dealPrice: string;
  /** 保底人数；空 = 不设（TD3） */
  minCount: string;
  /** 附加优惠，一行一条（TD10） */
  extras: string;
}

const draftOf = (b: GroupBookingSummary | null, date: string): BookingDraft => ({
  businessDate: b?.businessDate ?? date,
  teamName: b?.teamName ?? '',
  leaderName: b?.leaderName ?? '',
  leaderPhone: b?.leaderPhone ?? '',
  expectedCount: b ? String(b.expectedCount) : '',
  packageId: b?.packageId ?? null,
  payMode: b?.payMode ?? 'all_master',
  specialRequirements: b?.specialRequirements ?? '',
  dealPrice: b?.dealPriceCents != null ? centsToInput(b.dealPriceCents) : '',
  minCount: b?.minCount != null ? String(b.minCount) : '',
  extras: b?.extras.join('\n') ?? '',
});

/** 套餐的每人默认价：有优惠价照优惠价，没有照清单合计（门市价） */
const packageDeal = (p: GroupPackage | null | undefined): number | null => (p?.listed && p.rules.lines ? Math.min(p.dealPriceCents ?? quotaTotal(p.rules.lines), quotaTotal(p.rules.lines)) : null);

const extrasOf = (text: string) =>
  text
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean);

/**
 * 对话框里的成交价、保底人数（店主 2026-12-11，TD2 / TD3）：核对与预计总价都照服务端的算法。
 * 成交价空着 = 照套餐优惠价（套餐没设优惠价照门市价），预计总价也按它算
 */
function dealTermsOf(d: BookingDraft, quota: GroupQuotaLine[] | null, count: number, chosen: GroupPackage | null) {
  const none = { dealCents: null, fallbackCents: null, minCount: null, dealError: null, minError: null, quote: null };
  if (!quota) return none;
  const list = quotaTotal(quota);
  const fallbackCents = Math.min(chosen?.listed && chosen.dealPriceCents !== null ? chosen.dealPriceCents : list, list);
  let dealError: string | null = null;
  let dealCents: number | null = null;
  if (d.dealPrice.trim()) {
    dealCents = parseYuan(d.dealPrice);
    if (dealCents === null) dealError = '金额格式不对，例如 688 或 688.50';
    else if (dealCents > list) dealError = `不能高于门市价 ${formatYuan(list)}`;
  }
  let minError: string | null = null;
  const minCount = d.minCount ? Number(d.minCount) : null;
  if (minCount !== null && (!Number.isInteger(minCount) || minCount < 1)) minError = '保底人数至少 1 人';
  else if (minCount !== null && Number.isInteger(count) && count >= 1 && minCount > count) minError = `保底人数不能多于预计人数 ${count}`;
  const quote =
    !dealError && Number.isInteger(count) && count >= 1
      ? bookingQuote({ dealPriceCents: dealCents ?? fallbackCents, minCount: minError ? null : minCount, expectedCount: count, rules: { ...EMPTY_COVER_RULES, lines: quota } })
      : null;
  return { dealCents, fallbackCents, minCount, dealError, minError, quote };
}

/**
 * 新建 / 改一张预订。walkin：发卡台现场新建（只能今天、没有日期）；butler：管家部录入（能选日期）；
 * 改的时候已经发过牌的买单方式、套餐不能改（服务端也拦）。
 */
export function BookingDialog({
  open,
  mode,
  date,
  editing,
  onClose,
  onSaved,
}: {
  open: boolean;
  mode: 'walkin' | 'butler';
  date: string;
  editing: GroupBookingSummary | null;
  onClose: () => void;
  onSaved: (b: GroupBookingDetail) => void;
}) {
  const pkgs = usePackages(false);
  // 改每人成交价、设保底人数与附加优惠要「团队预订」权限（TD2）：发卡台没有的照套餐优惠价，不显示这几项
  const manage = useCan()('group.manage');
  const [d, setD] = useState<BookingDraft>(() => draftOf(editing, date));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = useMemo(() => (open ? uuid() : ''), [open]);
  const send = useGroupOp();
  // 新建没收到结果：内容锁住，只能按原内容重新提交（改预订是设成这些值，重提结果一样，不记）
  const ops = useGroupOps();
  const pendingOp = editing ? undefined : ops.find((op) => op.key === key);
  useEffect(() => {
    if (open) {
      setD(draftOf(editing, date));
      setErr(null);
    }
  }, [open, editing, date]);
  const locked = !!editing && editing.issuedCount > 0;
  const pick = (id: number | null) => {
    const p = pkgs.data?.find((x) => x.id === id);
    // 换了套餐，成交价回到新套餐的优惠价（同服务端）
    const deal = packageDeal(p);
    setD((x) => ({ ...x, packageId: id, payMode: p ? p.defaultPayMode : x.payMode, dealPrice: deal === null ? '' : centsToInput(deal) }));
  };
  const count = Number(d.expectedCount);
  // 选中的套餐（1206-10）：清单套餐在下面写明含什么、每人多少。改预订没换套餐的照这张预订记下的（发过牌的不再照套餐重抄，同服务端）
  const chosen = pkgs.data?.find((x) => x.id === d.packageId) ?? null;
  const keepOwn = !!editing && editing.packageId === d.packageId && (!!editing.rules.lines || editing.issuedCount > 0);
  const quota = keepOwn && editing ? (editing.rules.lines ?? null) : chosen?.listed ? (chosen.rules.lines ?? null) : null;
  const terms = dealTermsOf(d, quota, count, chosen);
  const extraLines = extrasOf(d.extras);
  const extrasError = extraLines.length > MAX_GROUP_EXTRAS ? `最多 ${MAX_GROUP_EXTRAS} 条` : extraLines.some((x) => x.length > MAX_GROUP_EXTRA_LEN) ? `每条最多 ${MAX_GROUP_EXTRA_LEN} 个字` : null;
  const ok = d.teamName.trim() && d.leaderName.trim() && Number.isInteger(count) && count >= 1 && count <= MAX_GROUP_SIZE && (!manage || (!terms.dealError && !terms.minError && !extrasError));
  const submit = async () => {
    setBusy(true);
    setErr(null);
    const pkg = pkgs.data?.find((x) => x.id === d.packageId) ?? null;
    const common = {
      businessDate: d.businessDate,
      teamName: d.teamName.trim(),
      leaderName: d.leaderName.trim(),
      leaderPhone: d.leaderPhone.trim(),
      expectedCount: count,
      packageId: d.packageId,
      payMode: d.payMode,
      specialRequirements: d.specialRequirements.trim(),
      // 没「团队预订」权限的不带这几项，服务端照套餐优惠价（TD2）
      ...(manage ? { dealPriceCents: quota ? terms.dealCents : null, minCount: quota ? terms.minCount : null, extras: extraLines } : {}),
    };
    try {
      // 换了套餐：票种、主手牌付哪些都照新套餐（不选套餐的回到默认票种、全部挂主），同新建（Codex 审查 c9f0843）
      const samePkg = !!editing && editing.packageId === d.packageId;
      const saved = editing
        ? await api.put<GroupBookingDetail>(`/api/group-bookings/${editing.id}`, {
            ...common,
            ticketTypeId: samePkg ? editing.ticketTypeId : (pkg?.ticketTypeId ?? null),
            rules: samePkg ? editing.rules : (pkg?.rules ?? EMPTY_COVER_RULES),
          })
        : await send<GroupBookingDetail>(
            pendingOp ?? {
              key,
              method: 'POST',
              url: '/api/group-bookings',
              body: { clientKey: key, source: mode, ...common },
              summary: `新建团队「${common.teamName}」（${common.businessDate}，${common.expectedCount} 人）`,
            },
          );
      onSaved(saved);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const set = <K extends keyof BookingDraft>(k: K, v: BookingDraft[K]) => setD((x) => ({ ...x, [k]: v }));
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={editing ? `改预订 ${editing.bookingNo}` : mode === 'walkin' ? '现场新建团队' : '新建团队预订'}
      description={mode === 'walkin' && !editing ? '今天现场来的团队：建好就能按它分批发牌' : undefined}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" loading={busy} disabled={!pendingOp && !ok} onClick={() => void submit()} data-testid="group-booking-save">
            {pendingOp ? '按原内容重新提交' : '保存'}
          </Button>
        </>
      }
    >
      {pendingOp && <PendingLockNotice className="mb-3" />}
      <fieldset disabled={!!pendingOp} className="grid min-w-0 gap-3 sm:grid-cols-2">
        {mode === 'butler' && (
          <Field label="日期">
            <Input type="date" value={d.businessDate} disabled={locked} onChange={(e) => set('businessDate', e.target.value)} data-testid="group-booking-date" />
          </Field>
        )}
        <Field label="团队名称">
          <Input value={d.teamName} maxLength={32} onChange={(e) => set('teamName', e.target.value)} data-testid="group-booking-team" />
        </Field>
        <Field label="负责人">
          <Input value={d.leaderName} maxLength={16} onChange={(e) => set('leaderName', e.target.value)} data-testid="group-booking-leader" />
        </Field>
        <Field label="负责人电话">
          <Input value={d.leaderPhone} maxLength={20} inputMode="tel" onChange={(e) => set('leaderPhone', e.target.value)} data-testid="group-booking-phone" />
        </Field>
        <Field label="人数" hint={editing && editing.issuedCount > 0 ? `已发 ${editing.issuedCount} 张，不能少于这个数` : undefined}>
          <Input value={d.expectedCount} inputMode="numeric" onChange={(e) => set('expectedCount', e.target.value.replace(/\D/g, ''))} data-testid="group-booking-count" />
        </Field>
        <Field
          label="套餐"
          hint={
            quota ? (
              <span data-testid="group-booking-quota">
                门市价每人 {formatYuan(quotaTotal(quota))}：{quotaText(quota)}
                {!manage && terms.fallbackCents !== null && terms.fallbackCents < quotaTotal(quota) && <>；成交价照套餐优惠价，{dealPriceText(terms.fallbackCents, quotaTotal(quota))}</>}
              </span>
            ) : undefined
          }
        >
          <Select value={d.packageId ?? ''} disabled={locked} onChange={(e) => pick(e.target.value ? Number(e.target.value) : null)} data-testid="group-booking-package">
            <option value="">不选套餐</option>
            {pkgs.data?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} · {p.name}
              </option>
            ))}
          </Select>
        </Field>
        {manage && quota && (
          <>
            <Field
              label="每人成交价"
              error={terms.dealError}
              hint={
                terms.quote?.rateText
                  ? `门市价 ${formatYuan(terms.quote.listCents)} · 每人省 ${formatYuan(terms.quote.saveCents)} · ${terms.quote.rateText}`
                  : '空着照套餐优惠价；能改，不用授权，改了留记录'
              }
            >
              <MoneyInput
                value={d.dealPrice}
                placeholder={terms.fallbackCents === null ? undefined : centsToInput(terms.fallbackCents)}
                invalid={!!terms.dealError}
                onChange={(e) => set('dealPrice', e.target.value)}
                data-testid="group-booking-deal"
              />
            </Field>
            <Field label="保底人数" error={terms.minError} hint="可以不填；实到比保底少的按保底收">
              <Input value={d.minCount} inputMode="numeric" placeholder="不设" onChange={(e) => set('minCount', e.target.value.replace(/\D/g, ''))} data-testid="group-booking-min" />
            </Field>
            {terms.quote && (
              <p className="num text-[13px] text-ink-2 sm:col-span-2" data-testid="group-booking-total">
                预计总价 <strong className="text-[15px] text-ink">{formatYuan(terms.quote.estimateCents)}</strong>（{formatYuan(terms.quote.dealCents)} × {terms.quote.billedCount} 人）
                {terms.quote.minimumCents !== null && (
                  <>
                    {' '}
                    · 最低 {formatYuan(terms.quote.minimumCents)}（保底 {terms.quote.minCount} 人）
                  </>
                )}
              </p>
            )}
          </>
        )}
        <Field
          label="买单方式"
          className="sm:col-span-2"
          hint={locked ? '已经发过牌，买单方式不能再改' : quota ? '部分自付时，套餐里的份数挂主手牌，超出的各自付' : '部分自付时，主手牌付哪些按套餐里配的'}
        >
          <Segmented
            value={d.payMode}
            onChange={(v) => !locked && set('payMode', v)}
            options={GROUP_PAY_MODES.map((m) => ({ value: m, label: GROUP_PAY_MODE_LABELS[m], disabled: locked }))}
            ariaLabel="买单方式"
          />
        </Field>
        <Field label="特殊要求" className="sm:col-span-2">
          <Textarea value={d.specialRequirements} maxLength={500} rows={2} onChange={(e) => set('specialRequirements', e.target.value)} data-testid="group-booking-special" />
        </Field>
        {manage && (
          <Field label="附加优惠" className="sm:col-span-2" error={extrasError} hint="一行一条，写进确认单，例如「包房 1 间，赠送」；结账时收银照确认单处理">
            <Textarea value={d.extras} rows={2} onChange={(e) => set('extras', e.target.value)} data-testid="group-booking-extras" />
          </Field>
        )}
      </fieldset>
      {err && <Notice tone="error" title={err} className="mt-3" />}
    </Dialog>
  );
}

/** 调人数（现场多来、少来）：写原因 */
export function CountDialog({ booking, open, onClose, onDone }: { booking: GroupBookingSummary; open: boolean; onClose: () => void; onDone: (b: GroupBookingDetail) => void }) {
  const [count, setCount] = useState(String(booking.expectedCount));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setCount(String(booking.expectedCount));
      setReason('');
      setErr(null);
    }
  }, [open, booking.expectedCount]);
  const n = Number(count);
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      onDone(await api.post<GroupBookingDetail>(`/api/group-bookings/${booking.id}/count`, { expectedCount: n, reason: reason.trim() }));
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`调人数 · ${booking.teamName}`}
      description={`预订 ${booking.expectedCount} 人，已发 ${booking.issuedCount} 张`}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" loading={busy} disabled={!Number.isInteger(n) || n < 1 || reason.trim().length < 2} onClick={() => void submit()} data-testid="group-count-save">
            保存
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        <Field label="改成几人">
          <Input value={count} inputMode="numeric" onChange={(e) => setCount(e.target.value.replace(/\D/g, ''))} data-testid="group-count-input" />
        </Field>
        <Field label="原因" hint="例如：现场多来两位，负责人王总确认">
          <Input value={reason} maxLength={100} onChange={(e) => setReason(e.target.value)} data-testid="group-count-reason" />
        </Field>
        {err && <Notice tone="error" title={err} />}
      </div>
    </Dialog>
  );
}
