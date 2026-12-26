// 收银台规则（8.2.1，docs/V8221_CASHIER.md）：单项打折每一档的下限、手牌押金先填好的金额。存在前台规则里（frontdesk_rules），
// 只改这几项（服务端在规则锁里合并）。8.3.28（I05）：一笔押金 / 预付当前消费最多多少，默认 ¥100,000（不能超过它）。
// 8.3.31（D2）：解开结账锁单、门票一键降档要不要经理当场授权，默认都不要。
// 8.3.35（I20）：结账单开票码的对外地址（客人手机能打开的柚子地址），空着不打开票码。
// QY1（店主 2026-12-14）：赠送与减免的单笔限额——值班经理、部门负责人（店总）两档，默认 ¥200 / ¥1,000；收银员不能批，店主不限。
//下限的具体数值待店主定（docs/PENDING_DECISIONS.md 8.2.1-1），默认九折 / 七折 / 五折 / 能免单。
import { useEffect, useState, type ReactNode } from 'react';
import { DEFAULT_FRONTDESK_RULES, type FrontdeskRules } from '@shared/frontdesk';
import { DEFAULT_COMP_LIMITS, DEFAULT_LINE_DISCOUNT_FLOORS, floorLabel, LINE_DISCOUNT_TIER_LABELS, LINE_DISCOUNT_TIERS, MAX_COMP_LIMIT_CENTS, type LineDiscountFloors } from '@shared/line-discount';
import { centsToInput, parseYuan } from '@shared/money';
import { MAX_TAG_DEPOSIT } from '@shared/tag-deposit';
import { parseRate, rateText } from '@shared/cashier-v8230';
import { INVOICE_QR_BASE_URL } from '@shared/sales-invoices';
import { TICKET_AUTH_ENABLED } from '@shared/grants';
import { DEFAULT_REPEAT_MINUTES, MAX_REPEAT_MINUTES } from '@shared/repeat-order';
import { api } from '../../lib/api';
import { Button, Card, Field, Input, MoneyInput, Notice, PendingBadge, SectionTitle } from '../../components/ui';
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

export function CashierRulesCard({ rules, onSaved }: { rules: FrontdeskRules | undefined; onSaved: () => void }) {
  const [floors, setFloors] = useState<Record<keyof LineDiscountFloors, string>>({ cashier: '', duty: '', lead: '', owner: '' });
  const [compDuty, setCompDuty] = useState('');
  const [compLead, setCompLead] = useState('');
  const [deposit, setDeposit] = useState('');
  const [depositMax, setDepositMax] = useState('');
  // 8.2.30：港元汇率（空 = 不收港元）、大额找零门槛、交班盲点
  const [rate, setRate] = useState('');
  const [bigChange, setBigChange] = useState('');
  const [blind, setBlind] = useState(DEFAULT_FRONTDESK_RULES.shiftBlind);
  // 收银台改版 CX74：扫码通道正常时不许手工登记微信 / 支付宝
  const [manualBlock, setManualBlock] = useState(DEFAULT_FRONTDESK_RULES.manualScanPayBlock);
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
    const f = rules.lineDiscountFloors ?? DEFAULT_LINE_DISCOUNT_FLOORS;
    setFloors({ cashier: String(f.cashier), duty: String(f.duty), lead: String(f.lead), owner: String(f.owner) });
    const c = rules.compLimits ?? DEFAULT_COMP_LIMITS;
    setCompDuty(centsToInput(c.duty));
    setCompLead(centsToInput(c.lead));
    setDeposit(centsToInput(rules.tagDepositDefaultCents ?? 0));
    setDepositMax(centsToInput(rules.tagDepositMaxCents ?? MAX_TAG_DEPOSIT));
    setRate(rules.hkdRatePpm ? rateText(rules.hkdRatePpm) : '');
    setBigChange(centsToInput(rules.bigChangeCents ?? 50000));
    setBlind(rules.shiftBlind ?? DEFAULT_FRONTDESK_RULES.shiftBlind);
    setManualBlock(rules.manualScanPayBlock ?? DEFAULT_FRONTDESK_RULES.manualScanPayBlock);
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

  const parsed = Object.fromEntries(LINE_DISCOUNT_TIERS.map((t) => [t, Number(floors[t])])) as LineDiscountFloors;
  const compDutyCents = parseYuan(compDuty);
  const compLeadCents = parseYuan(compLead);
  const depositCents = deposit.trim() === '' ? 0 : parseYuan(deposit);
  const depositMaxCents = parseYuan(depositMax);
  const ratePpm = rate.trim() === '' ? null : parseRate(rate);
  const bigChangeCents = parseYuan(bigChange);
  const repeatValue = repeatOn ? Number(repeatMinutes) : 0;
  const problem = LINE_DISCOUNT_TIERS.some((t) => floors[t].trim() === '' || !Number.isInteger(parsed[t]) || parsed[t] < 0 || parsed[t] > 100)
    ? '下限填 0–100 的整数（90 = 最低九折，0 = 能免单，100 = 不能打折）'
    : !(parsed.cashier >= parsed.duty && parsed.duty >= parsed.lead && parsed.lead >= parsed.owner)
      ? '高一档的下限不能比低一档还高（前台收银 ≥ 值班经理 ≥ 部门负责人 ≥ 店主）'
      : compDutyCents === null || compLeadCents === null || compDutyCents < 0 || compLeadCents < 0 || compLeadCents > MAX_COMP_LIMIT_CENTS
        ? `赠送、减免的单笔限额填 0 – ${centsToInput(MAX_COMP_LIMIT_CENTS)} 元`
        : compDutyCents > compLeadCents
          ? '值班经理的限额不能比部门负责人、店总还高'
          : depositCents === null || depositCents < 0 || depositCents > MAX_TAG_DEPOSIT
            ? '押金金额不正确'
            : depositMaxCents === null || depositMaxCents < 100 || depositMaxCents > MAX_TAG_DEPOSIT || (depositCents !== null && depositCents > depositMaxCents)
              ? `一笔押金 / 预付的上限填 1 – ${centsToInput(MAX_TAG_DEPOSIT)} 元，不能小于先填好的押金`
              : rate.trim() !== '' && ratePpm === null
                ? '港元汇率填 0.5–1.5 之间的数，例如 0.92；不收港元就空着'
                : bigChangeCents === null || bigChangeCents <= 0
                  ? '大额找零的门槛要大于 0'
                  : qrBase.trim() !== '' && !INVOICE_QR_BASE_URL.test(qrBase.trim())
                    ? '开票码的对外地址要以 http:// 或 https:// 开头，不带问号、井号'
                    : repeatOn && (!Number.isInteger(repeatValue) || repeatValue < 1 || repeatValue > MAX_REPEAT_MINUTES)
                      ? `重复下单提醒填 1–${MAX_REPEAT_MINUTES} 的整数分钟；不要提醒就把勾去掉`
                      : null;

  const save = () =>
    run(async () => {
      await api.put('/api/frontdesk/rules', {
        lineDiscountFloors: parsed,
        compLimits: { duty: compDutyCents, lead: compLeadCents },
        tagDepositDefaultCents: depositCents,
        tagDepositMaxCents: depositMaxCents,
        hkdRatePpm: ratePpm,
        bigChangeCents,
        shiftBlind: blind,
        manualScanPayBlock: manualBlock,
        repeatOrderMinutes: repeatValue,
        deskPresence: presence,
        deskHold: hold,
        unplacedReminder: unplaced,
        billUnlockRequireAuth: unlockAuth,
        ticketDowngradeRequireAuth: downgradeAuth,
        invoiceQrBaseUrl: qrBase.trim(),
      });
      onSaved();
    });

  return (
    <Card className="p-5" data-testid="cashier-rules">
      <SectionTitle>
        <span className="flex items-center gap-1.5">
          收银台：单项打折、赠送减免与押金 <PendingBadge title="8.2.1：各档下限默认 90 / 70 / 50 / 0，待店主确认（docs/PENDING_DECISIONS.md 8.2.1-1）" />
        </span>
      </SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        下限是最低能打到收原价的百分之几：90 就是最低九折，0 是能免单。超过自己那一档的，请岗位下限够的人当场授权；打到 0 元（赠送）不看下限，按下面的单笔限额。打过折的一行不再用券、次卡、会员折扣。
      </p>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        {LINE_DISCOUNT_TIERS.map((t) => (
          <Field key={t} label={`${LINE_DISCOUNT_TIER_LABELS[t]}的下限`} hint={Number.isInteger(parsed[t]) && floors[t].trim() !== '' ? floorLabel(parsed[t]) : undefined}>
            <Input
              value={floors[t]}
              onChange={(e) => setFloors((f) => ({ ...f, [t]: e.target.value }))}
              inputMode="numeric"
              className="num"
              aria-label={`${LINE_DISCOUNT_TIER_LABELS[t]}的下限`}
              data-testid={`floor-${t}`}
            />
          </Field>
        ))}
        <Field label="值班经理单笔赠送、减免最多（元）" hint="整单减免 / 免单 / 整单打折、单项赠送（打到 0 元）都按单笔金额算；超过的请额度够的人当场授权">
          <MoneyInput value={compDuty} onChange={(e) => setCompDuty(e.target.value)} aria-label="值班经理赠送减免限额" data-testid="rules-comp-duty" />
        </Field>
        <Field label="部门负责人、店总单笔赠送、减免最多（元）" hint="再往上只有店主能批；前台收银等员工不能批赠送与减免">
          <MoneyInput value={compLead} onChange={(e) => setCompLead(e.target.value)} aria-label="店总赠送减免限额" data-testid="rules-comp-lead" />
        </Field>
        <Field label="手牌押金先填好的金额（元）" hint="收押金时先填好，可以改；填 0 不预填">
          <MoneyInput value={deposit} onChange={(e) => setDeposit(e.target.value)} aria-label="手牌押金默认金额" data-testid="rules-tag-deposit" />
        </Field>
        <Field label="一笔押金 / 预付最多多少（元）" hint={`预付当前消费按此刻应收收，大团队可能很多；最多 ${centsToInput(MAX_TAG_DEPOSIT)} 元`}>
          <MoneyInput value={depositMax} onChange={(e) => setDepositMax(e.target.value)} aria-label="一笔押金上限" data-testid="rules-tag-deposit-max" />
        </Field>
        <Field label="港元汇率（1 港元折多少人民币）" hint="例如 0.92；空着 = 不收港元。结账时记下当时的汇率，以后改不影响已结的单">
          <Input value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" className="num" aria-label="港元汇率" data-testid="rules-hkd-rate" />
        </Field>
        <Field label="大额找零要多确认一次（元）" hint="现金找零超过这个数，或超过这笔的 2 倍，结账时要再按一次「确认结清」">
          <MoneyInput value={bigChange} onChange={(e) => setBigChange(e.target.value)} aria-label="大额找零门槛" data-testid="rules-big-change" />
        </Field>
        <RuleCheck title="交班盲点" checked={blind} onChange={setBlind} testId="rules-shift-blind">
          ：交班时先点钱、填实点，提交以后才显示应有现金和长短款
        </RuleCheck>
        <RuleCheck title="扫码通道正常时不许手工登记微信 / 支付宝" checked={manualBlock} onChange={setManualBlock} testId="rules-manual-scan-block">
          ：结账、充值要扫客人的付款码收；通道出故障（调用失败、一笔扫码收款超过 2 分钟没结果）时自动放开，手工登记的每一笔进日报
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
          ：显示谁正在给哪张手牌（哪一桌）结账、加单；别处正在结账时加单先问一句，可以照样加。每台机器叫什么（例如 收银台1）在那台机器的「头像 → 网络与同步」里起
        </RuleCheck>
        <RuleCheck title="先占住" checked={hold} onChange={setHold} testId="rules-hold-on">
          ：谁先选中一间房、一张手牌，就先替谁占着。别人的房态和发卡台上几秒内看得到「某某 正在开房」，点到同一间时当场说一声，可以换一间，也可以「我来接手」；自动排房、自动分牌会跳过。做完、断网约 45
          秒、3 分钟没动作就放开
        </RuleCheck>
        <RuleCheck title="没加上的单一直提醒" checked={unplaced} onChange={setUnplaced} testId="rules-unplaced-on">
          ：加项目、点单、加钟被拒绝以后（例如客人刚被别处结了账），那台设备顶上一直列着，直到加上了或员工点「不用加了」。改了以后各台设备刷新一次生效
        </RuleCheck>
        <RuleCheck title="解开结账锁单要经理授权" checked={unlockAuth} onChange={setUnlockAuth} testId="rules-unlock-auth">
          ：关着时收银员写原因就能解；打开以后要值班经理、店总或店主当场授权
        </RuleCheck>
        {/* 店主 2026-12-04「免票和降档也放开」：8.3.50 起（TICKET_AUTH_ENABLED 关着）降档不用授权，这一项不显示（存的值不动） */}
        {TICKET_AUTH_ENABLED && (
          <RuleCheck title="门票一键降档每次都要经理授权" checked={downgradeAuth} onChange={setDowngradeAuth} testId="rules-downgrade-auth">
            ：关着时降一档写原因就行（记进敏感操作），累计降超过一档才要授权；打开以后每降一档都要
          </RuleCheck>
        )}
        <Field
          label="结账单开票码的对外地址"
          hint="客人手机能打开的柚子地址，例如 https://yuzu.example.com；填了以后结清的结账单（能开票的金额大于 0）在签字栏下面打一个开票码，客人扫码填抬头申请开票。空着不打；「财务 → 开票」开了通联开票码时，打的是通联的码，不看这里"
          className="sm:col-span-2"
        >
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
