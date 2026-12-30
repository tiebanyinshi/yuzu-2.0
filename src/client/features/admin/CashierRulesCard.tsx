// 收银台规则（2026-12-27 WCP 四层级优惠权限重构，docs/CASHIER_DISCOUNT_WCP.md）：
//   · 优惠权限固定按 WCP 四层级配置（部门员工 / 部门负责人 / 总经办成员 / 总裁），每档设最低折扣（0–100%）与可选单笔最高金额（元，留空不封顶）；
//   · 同一单（或合结全组）上单项折/赠、门票折/改价/赠、整单打折/减免/免单全部合池核对（算服务费之前），双封顶取较低者；
//   · 其余押金、港元汇率、找零、交班盲点、防并发开关、开票码地址原样保留。
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { DEFAULT_FRONTDESK_RULES, type FrontdeskRules } from '@shared/frontdesk';
import {
  DEFAULT_WCP_DISCOUNT_POLICY,
  floorLabel,
  MAX_COMP_LIMIT_CENTS,
  resolveDiscountPolicy,
  validateDiscountPolicy,
  WCP_DISCOUNT_TIER_LABELS,
  WCP_DISCOUNT_TIER_POSITIONS,
  WCP_DISCOUNT_TIERS,
  type WcpDiscountPolicy,
  type WcpDiscountTier,
} from '@shared/line-discount';
import { centsToInput, parseYuan } from '@shared/money';
import { validateTagDepositRules } from '@shared/tag-deposit';
import { parseRate, rateText } from '@shared/cashier-v8230';
import { INVOICE_QR_BASE_URL } from '@shared/sales-invoices';
import { TICKET_AUTH_ENABLED } from '@shared/grants';
import { DEFAULT_REPEAT_MINUTES, MAX_REPEAT_MINUTES } from '@shared/repeat-order';
import { api } from '../../lib/api';
import { Button, Card, Field, Input, MoneyInput, Notice, SectionTitle } from '../../components/ui';
import { useSaving } from './useSaving';

/** 占满一行的勾选项：勾、加粗的名称、后面接着说明 */
function RuleCheck({ title, checked, onChange, testId, children }: { title: string; checked: boolean; onChange: (on: boolean) => void; testId: string; children: ReactNode }) {
  return (
    <label className="flex items-start gap-2 text-[13px] text-ink-2 sm:col-span-2">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5" data-testid={testId} />
      <span>
        <span className="font-semibold">{title}</span>
        {children}
      </span>
    </label>
  );
}

type NonPresidentTier = Exclude<WcpDiscountTier, 'president'>;

export function CashierRulesCard({ rules, onSaved }: { rules: FrontdeskRules | undefined; onSaved: () => void }) {
  const [floors, setFloors] = useState<Record<WcpDiscountTier, string>>({
    staff: String(DEFAULT_WCP_DISCOUNT_POLICY.staff.floorPct),
    dept_lead: String(DEFAULT_WCP_DISCOUNT_POLICY.dept_lead.floorPct),
    gmo: String(DEFAULT_WCP_DISCOUNT_POLICY.gmo.floorPct),
    president: String(DEFAULT_WCP_DISCOUNT_POLICY.president.floorPct),
  });
  const [caps, setCaps] = useState<Record<NonPresidentTier, string>>({ staff: '', dept_lead: '', gmo: '' });
  const [deposit, setDeposit] = useState('');
  const [depositMax, setDepositMax] = useState('');
  // 8.2.30：港元汇率（空 = 不收港元）、大额找零门槛、交班盲点
  const [rate, setRate] = useState('');
  const [bigChange, setBigChange] = useState('');
  const [blind, setBlind] = useState(DEFAULT_FRONTDESK_RULES.shiftBlind);
  // 收银台改版 CX74：扫码通道正常时不许手工登记微信 / 支付宝
  const [manualBlock, setManualBlock] = useState(DEFAULT_FRONTDESK_RULES.manualScanPayBlock);
  const [walletProof, setWalletProof] = useState(DEFAULT_FRONTDESK_RULES.walletProofRequired);
  // 防并发 BK7：重复下单提醒的开关与往回看几分钟（存成一个数，0 = 关）
  const [repeatOn, setRepeatOn] = useState(true);
  const [repeatMinutes, setRepeatMinutes] = useState(String(DEFAULT_REPEAT_MINUTES));
  // 防并发 BK12：正在操作标签
  const [presence, setPresence] = useState(DEFAULT_FRONTDESK_RULES.deskPresence);
  const [hold, setHold] = useState(DEFAULT_FRONTDESK_RULES.deskHold);
  const [unplaced, setUnplaced] = useState(DEFAULT_FRONTDESK_RULES.unplacedReminder);
  // 8.3.31 D2：解锁结账锁单、门票一键降档要不要经理授权
  const [unlockAuth, setUnlockAuth] = useState(false);
  const [downgradeAuth, setDowngradeAuth] = useState(false);
  const [qrBase, setQrBase] = useState('');
  const { busy, error, run } = useSaving();
  useEffect(() => {
    if (!rules) return;
    const p = resolveDiscountPolicy(rules);
    setFloors({
      staff: String(p.staff.floorPct),
      dept_lead: String(p.dept_lead.floorPct),
      gmo: String(p.gmo.floorPct),
      president: String(p.president.floorPct),
    });
    setCaps({
      staff: p.staff.maxAmountCents === null ? '' : centsToInput(p.staff.maxAmountCents),
      dept_lead: p.dept_lead.maxAmountCents === null ? '' : centsToInput(p.dept_lead.maxAmountCents),
      gmo: p.gmo.maxAmountCents === null ? '' : centsToInput(p.gmo.maxAmountCents),
    });
    setDeposit(centsToInput(rules.tagDepositDefaultCents ?? 0));
    setDepositMax(rules.tagDepositMaxCents == null ? '' : centsToInput(rules.tagDepositMaxCents));
    setRate(rules.hkdRatePpm ? rateText(rules.hkdRatePpm) : '');
    setBigChange(centsToInput(rules.bigChangeCents ?? 50000));
    setBlind(rules.shiftBlind ?? DEFAULT_FRONTDESK_RULES.shiftBlind);
    setManualBlock(rules.manualScanPayBlock ?? DEFAULT_FRONTDESK_RULES.manualScanPayBlock);
    setWalletProof(rules.walletProofRequired ?? DEFAULT_FRONTDESK_RULES.walletProofRequired);
    const repeat = rules.repeatOrderMinutes ?? DEFAULT_REPEAT_MINUTES;
    setRepeatOn(repeat > 0);
    setRepeatMinutes(String(repeat || DEFAULT_REPEAT_MINUTES));
    setPresence(rules.deskPresence ?? DEFAULT_FRONTDESK_RULES.deskPresence);
    setHold(rules.deskHold ?? DEFAULT_FRONTDESK_RULES.deskHold);
    setUnplaced(rules.unplacedReminder ?? DEFAULT_FRONTDESK_RULES.unplacedReminder);
    setUnlockAuth(rules.billUnlockRequireAuth ?? false);
    setDowngradeAuth(rules.ticketDowngradeRequireAuth ?? false);
    setQrBase(rules.invoiceQrBaseUrl ?? '');
  }, [rules]);

  const parsedFloor = (t: WcpDiscountTier) => (floors[t].trim() === '' ? NaN : Number(floors[t].trim()));
  const parsedCap = (t: NonPresidentTier): { ok: boolean; value: number | null } => {
    const raw = caps[t].trim();
    if (raw === '') return { ok: true, value: null };
    const c = parseYuan(raw);
    return c === null ? { ok: false, value: null } : { ok: true, value: c };
  };
  const staffCap = parsedCap('staff');
  const deptCap = parsedCap('dept_lead');
  const gmoCap = parsedCap('gmo');
  const policy: WcpDiscountPolicy = {
    staff: { floorPct: parsedFloor('staff'), maxAmountCents: staffCap.value },
    dept_lead: { floorPct: parsedFloor('dept_lead'), maxAmountCents: deptCap.value },
    gmo: { floorPct: parsedFloor('gmo'), maxAmountCents: gmoCap.value },
    president: { floorPct: parsedFloor('president'), maxAmountCents: null },
  };
  const capParseError = !staffCap.ok || !deptCap.ok || !gmoCap.ok ? `单笔最高优惠金额请留空（不封顶）或填 0 – ${centsToInput(MAX_COMP_LIMIT_CENTS)} 元（最多两位小数）` : null;
  const policyError = capParseError ?? validateDiscountPolicy(policy);

  const depositCents = deposit.trim() === '' ? 0 : parseYuan(deposit);
  const depositMaxTrimmed = depositMax.trim();
  const depositMaxParsed: { ok: boolean; value: number | null } =
    depositMaxTrimmed === ''
      ? { ok: true, value: null }
      : (() => {
          const c = parseYuan(depositMaxTrimmed);
          return c === null ? { ok: false, value: null } : { ok: true, value: c };
        })();
  const depositProblem = !depositMaxParsed.ok ? '一笔押金 / 预付的上限请留空（不限）或填不小于 1 元的数字（最多两位小数）' : validateTagDepositRules(depositCents, depositMaxParsed.value);
  const ratePpm = rate.trim() === '' ? null : parseRate(rate);
  const bigChangeCents = parseYuan(bigChange);
  const repeatValue = repeatOn ? Number(repeatMinutes) : 0;
  const problem =
    policyError ??
    depositProblem ??
    (rate.trim() !== '' && ratePpm === null
      ? '港元汇率填 0.5–1.5 之间的数，例如 0.92；不收港元就空着'
      : bigChangeCents === null || bigChangeCents <= 0
        ? '大额找零的门槛要大于 0'
        : qrBase.trim() !== '' && !INVOICE_QR_BASE_URL.test(qrBase.trim())
          ? '开票码的对外地址要以 http:// 或 https:// 开头，不带问号、井号'
          : repeatOn && (!Number.isInteger(repeatValue) || repeatValue < 1 || repeatValue > MAX_REPEAT_MINUTES)
            ? `重复下单提醒填 1–${MAX_REPEAT_MINUTES} 的整数分钟；不要提醒就把勾去掉`
            : null);

  const save = () =>
    run(async () => {
      await api.put('/api/frontdesk/rules', {
        discountPolicy: policy,
        tagDepositDefaultCents: depositCents,
        tagDepositMaxCents: depositMaxParsed.value,
        hkdRatePpm: ratePpm,
        bigChangeCents,
        shiftBlind: blind,
        manualScanPayBlock: manualBlock,
        walletProofRequired: walletProof,
        repeatOrderMinutes: repeatValue,
        deskPresence: presence,
        deskHold: hold,
        unplacedReminder: unplaced,
        billUnlockRequireAuth: unlockAuth,
        ...(TICKET_AUTH_ENABLED && { ticketDowngradeRequireAuth: downgradeAuth }),
        invoiceQrBaseUrl: qrBase.trim(),
      });
      onSaved();
    });

  return (
    <Card className="p-5" data-testid="cashier-rules">
      <SectionTitle
        aside={
          <Link to="/admin/positions" className="text-[12.5px] font-semibold text-pine hover:underline" data-testid="cashier-rules-positions-link">
            岗位权限
          </Link>
        }
      >
        收银台规则
      </SectionTitle>
      <p className="mt-1 text-[12.5px] leading-relaxed text-ink-3">服务费前合计整单或合并组的全部优惠。折扣和单笔上限取更严的一项。发起需收银结账权限，现场批准需当场授权优惠权限。</p>
      <div className="mt-3 overflow-x-auto rounded-lg border border-line" data-testid="wcp-discount-policy-table">
        <div className="min-w-[640px] text-[13px]">
          <div className="grid grid-cols-[minmax(160px,1.15fr)_minmax(220px,2fr)_144px_180px] gap-3 border-b border-line bg-paper-2/70 px-3 py-2 text-[12px] font-semibold text-ink-3">
            <div>WCP 层级</div>
            <div>对应岗位与联动说明</div>
            <div>最低折扣（%）</div>
            <div>单笔最高优惠（元）</div>
          </div>
          <div className="divide-y divide-line/70">
            {WCP_DISCOUNT_TIERS.map((t) => {
              const f = parsedFloor(t);
              const validFloor = floors[t].trim() !== '' && Number.isInteger(f) && f >= 0 && f <= 100;
              return (
                <div key={t} data-testid={`wcp-tier-row-${t}`} className="grid grid-cols-[minmax(160px,1.15fr)_minmax(220px,2fr)_144px_180px] items-start gap-3 px-3 py-2.5">
                  <div className="pt-1 font-semibold whitespace-nowrap text-ink">{WCP_DISCOUNT_TIER_LABELS[t]}</div>
                  <div className="pt-1 text-[12.5px] text-ink-3">{WCP_DISCOUNT_TIER_POSITIONS[t]}</div>
                  <div>
                    <Input
                      value={floors[t]}
                      onChange={(e) => setFloors((prev) => ({ ...prev, [t]: e.target.value }))}
                      inputMode="numeric"
                      className="num h-9"
                      aria-label={`${WCP_DISCOUNT_TIER_LABELS[t]}最低折扣`}
                      data-testid={`floor-${t}`}
                    />
                    {validFloor && <span className="mt-1 block text-[12px] text-ink-3">{floorLabel(f)}</span>}
                  </div>
                  <div>
                    {t === 'president' ? (
                      <div className="flex h-9 items-center text-[13px] font-semibold text-ink-2" data-testid="cap-president">
                        不限
                      </div>
                    ) : (
                      <>
                        <MoneyInput
                          value={caps[t]}
                          onChange={(e) => setCaps((prev) => ({ ...prev, [t]: e.target.value }))}
                          placeholder="留空不封顶"
                          className="h-9"
                          aria-label={`${WCP_DISCOUNT_TIER_LABELS[t]}单笔最高优惠金额`}
                          data-testid={`cap-${t}`}
                        />
                        <span className="mt-1 block text-[12px] text-ink-3">{caps[t].trim() === '' ? '不封顶' : '按元封顶（与折扣比例取较低者）'}</span>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field label="手牌默认押金（元）" hint="可改，填 0 不预填">
          <MoneyInput value={deposit} onChange={(e) => setDeposit(e.target.value)} aria-label="手牌押金默认金额" data-testid="rules-tag-deposit" />
        </Field>
        <Field label="单笔押金或预付上限（元）" hint="留空不限。预付按当前应收计算">
          <MoneyInput value={depositMax} onChange={(e) => setDepositMax(e.target.value)} placeholder="空着 = 不限" aria-label="一笔押金上限" data-testid="rules-tag-deposit-max" />
        </Field>
        <Field label="港元汇率（1 港元折多少人民币）" hint="留空不收港元。已结单保留原汇率">
          <Input value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" className="num" aria-label="港元汇率" data-testid="rules-hkd-rate" />
        </Field>
        <Field label="找零确认门槛（元）" hint="超过门槛或本单金额的 2 倍时须再次确认">
          <MoneyInput value={bigChange} onChange={(e) => setBigChange(e.target.value)} aria-label="大额找零门槛" data-testid="rules-big-change" />
        </Field>
        <RuleCheck title="交班盲点" checked={blind} onChange={setBlind} testId="rules-shift-blind">
          ：交班时先点钱、填实点，提交以后才显示应有现金和长短款
        </RuleCheck>
        <RuleCheck title="扫码通道正常时不许手工登记微信 / 支付宝" checked={manualBlock} onChange={setManualBlock} testId="rules-manual-scan-block">
          ：结账、充值要扫客人的付款码收；通道出故障（调用失败、一笔扫码收款超过 2 分钟没结果）时自动放开，手工登记的每一笔进日报
        </RuleCheck>
        <RuleCheck title="储值付款要当场凭证（亮会员码结账）" checked={walletProof} onChange={setWalletProof} testId="rules-wallet-proof">
          ：用储值结账、收押金预付、登记消费之前，客人要当场亮小程序会员码（扫一下就扣，不用输消费密码）或刷会员卡；都没带的由值班经理核对手机后 4
          位当场授权，进日报。默认开着；门店系统没配小程序会员码时扫不了码，只能刷卡或授权。不要当场凭证的关掉，关着时照旧
        </RuleCheck>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-ink-2 sm:col-span-2">
          <label className="flex min-w-0 flex-1 basis-72 items-start gap-2">
            <input type="checkbox" checked={repeatOn} onChange={(e) => setRepeatOn(e.target.checked)} className="mt-0.5" data-testid="rules-repeat-on" />
            <span>
              <span className="font-semibold">重复下单提醒</span>：同一张手牌（一桌）刚被别人、或另一处登录点过同样的，再点时先问一句，可以照样加
            </span>
          </label>
          <label className="flex items-center gap-2">
            往回看
            <Input
              value={repeatMinutes}
              onChange={(e) => setRepeatMinutes(e.target.value)}
              disabled={!repeatOn}
              inputMode="numeric"
              className="num w-16 text-center"
              aria-label="重复下单提醒往回看几分钟"
              data-testid="rules-repeat-minutes"
            />
            分钟
          </label>
        </div>
        <RuleCheck title="正在操作标签" checked={presence} onChange={setPresence} testId="rules-presence-on">
          ：显示正在结账或加单的员工。其他人结账时，加单会提醒，仍可继续
        </RuleCheck>
        <RuleCheck title="先占住" checked={hold} onChange={setHold} testId="rules-hold-on">
          ：选中房间或手牌后自动分配会跳过，其他员工可接手。办完、断网约 45 秒或闲置 3 分钟后释放
        </RuleCheck>
        <RuleCheck title="没加上的单一直提醒" checked={unplaced} onChange={setUnplaced} testId="rules-unplaced-on">
          ：加项目、点单或加钟被拒后，提醒保留到成功或放弃。刷新生效
        </RuleCheck>
        <RuleCheck title="解开结账锁单要经理授权" checked={unlockAuth} onChange={setUnlockAuth} testId="rules-unlock-auth">
          ：关着时收银员写原因就能解；打开以后要部门负责人、总经办成员或总裁当场授权
        </RuleCheck>
        {/* 店主 2026-12-04「免票和降档也放开」：8.3.50 起（TICKET_AUTH_ENABLED 关着）降档不用授权，这一项不显示（存的值不动） */}
        {TICKET_AUTH_ENABLED && (
          <RuleCheck title="门票一键降档每次都要经理授权" checked={downgradeAuth} onChange={setDowngradeAuth} testId="rules-downgrade-auth">
            ：关着时降一档写原因就行（记进敏感操作），累计降超过一档才要授权；打开以后每降一档都要
          </RuleCheck>
        )}
        <Field label="结账单开票码的对外地址" hint="填写顾客可访问的地址，留空不印码。已启用通联开票码时以通联为准" className="sm:col-span-2">
          <Input value={qrBase} onChange={(e) => setQrBase(e.target.value)} placeholder="空着 = 不打开票码" aria-label="开票码的对外地址" data-testid="rules-invoice-qr-base" />
        </Field>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button variant="primary" disabled={!rules || !!problem} loading={busy} onClick={save} data-testid="cashier-rules-save">
          保存收银台规则
        </Button>
        {problem && <span className="text-[13px] text-clay">{problem}</span>}
      </div>
      {error && <Notice tone="error" title={error} className="mt-3" />}
    </Card>
  );
}
