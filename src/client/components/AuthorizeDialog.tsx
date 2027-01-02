import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Nfc, ShieldCheck } from 'lucide-react';
import { AUTH_PIN_LENGTH, GRANT_TTL_MINUTES, QUICK_AUTH_ENABLED, type Approver, type AuthorizeCredentials, type GrantPurpose, type GrantRequest, type Granted } from '@shared/grants';
import { api, errorMessage } from '../lib/api';
import { useResetOnOpen } from '../lib/useResetOnOpen';
import { cn } from '../lib/utils';
import { useCardReader } from '../features/frontdesk/TagCardInput';
import { Dialog, DialogActions } from './Overlay';
import { Field, Input, Notice } from './ui';

const TEXT: Record<GrantPurpose, { title: string; who: string }> = {
  vip_tag: { title: '使用 VIP 柜', who: '请值班经理、店总或店主授权' },
  over_limit: { title: '超过单笔上限', who: '请店总或店主授权' },
  checkout_discount: { title: '优惠 / 免单', who: '请有授权权限的部门负责人、总经办成员或总裁授权' },
  ticket_discount: { title: '降低票种 / 免票', who: '请值班经理、店总或店主授权' },
  member_refund: { title: '退储值', who: '请店总或店主授权' },
  member_phone: { title: '改会员手机号', who: '请值班经理、店总或店主授权' },
  line_void: { title: '退菜（超过小额上限）', who: '请值班经理、店总或店主看过菜名、金额与原因后授权' },
  checkin_risk: { title: '前台风控（未结离店发牌 / 超时加收）', who: '请值班经理、店总或店主看过下面的内容后授权' },
  line_discount: { title: '单项打折 / 赠送（超过本单限额）', who: '请本单额度够且有授权权限的部门负责人、总经办成员或总裁看过项目与累计优惠后授权' },
  company_charge: { title: '公司承担', who: '请值班经理、店总或店主看过金额与原因后授权（不能由收银的本人授权）' },
  bill_unlock: { title: '解开结账锁单', who: '请值班经理、店总或店主看过手牌与原因后授权' },
  ticket_downgrade: { title: '门票降档', who: '请值班经理、店总或店主看过手牌、档数与原因后授权' },
  ticket_line_discount: { title: '门票打折 / 改价 / 赠送（超过本单限额）', who: '请本单额度够且有授权权限的部门负责人、总经办成员或总裁看过手牌、门票与累计优惠后授权' },
  pay_tx_reuse: { title: '扫码收款挪到别的手牌', who: '请值班经理、店总或店主看过这笔扫码原来是哪张手牌的、原因后授权' },
  prepay_refund: { title: '退预付（手牌还在店）', who: '请值班经理、店总或店主看过手牌、金额与谁付的后授权' },
  member_attach: { title: '按手机号挂会员', who: '请值班经理、店总或店主核对客人与会员后授权' },
  member_detach: { title: '撤下会员', who: '请值班经理、店总或店主看过手牌、会员与原因后授权' },
  pay_conflict: { title: '还有没处理的扫码 / POS 钱，先结账', who: '请值班经理、店总或店主看过是哪几笔、原因后授权；放过的钱仍要在「扫码收款待处理」里用掉或退回客人' },
  room_over_capacity: { title: '房间超过核定人数，照样安排', who: '请值班经理、店总或店主看过房间、房里现在几位与原因后授权' },
  room_fee_revoke: { title: '撤销计费（超过 15 分钟）', who: '请值班经理、店总或店主看过房间、开始计费多久与原因后授权' },
  wallet_pay: { title: '没带手机和会员卡，用储值付款', who: '请值班经理、店总或店主向客人核对身份与手机后 4 位后授权（不能由收银的本人授权）' },
};

/** 桌台送菜（店主 2027-01-02 JD4）用退菜的同一种授权，授权人看到的要写明是送 */
const GIFT_TEXT = { title: '送菜（菜照出、不收钱）', who: '请值班经理、店总或店主看过菜名、金额与原因后授权' };
const textOf = (r: GrantRequest) => (r.purpose === 'line_void' && r.scope.gift ? GIFT_TEXT : TEXT[r.purpose]);

/**
 * 当场授权：服务端核对授权人后签发 5 分钟内一次有效的授权，业务请求只带授权编号。
 * 授权人怎么证明是自己（8.3.29，I17，D4）：刷自己的权限卡，或点选自己、输 6 位授权密码；手机号 + 登录密码收在「其他方式」里。
 * 本店能授权这一项的人都还没有授权密码、权限卡时，直接显示手机号 + 登录密码（与 8.3.29 以前一样）。
 * 店主 2026-12-04 CQ4「这个功能先去除，暂时不用」：8.3.50 起快捷授权关着（QUICK_AUTH_ENABLED），不查授权人、不听读卡器，只有手机号 + 登录密码。
 * 卡号、密码只随这一次授权请求发出，不保存、不进入「结果待确认」记录。
 * 用于 VIP 柜（散客或等级不够的会员）、超过单笔上限的充值 / 消费、结账的优惠 / 免单与降低票种 / 免票（R1.2）等。
 */
export function AuthorizeDialog<R extends GrantRequest>({
  open,
  request,
  lines,
  onClose,
  onGranted,
}: {
  open: boolean;
  /** 授权用途与对象（与业务请求一致，服务端核销时逐项核对） */
  request: R;
  /** 给授权人看的内容，例如「散客 · VIP 柜 9058（第 3 级）」「会员 沈知夏 · 充值实收 ¥600,000.00」 */
  lines: string[];
  onClose: () => void;
  onGranted: (grant: Granted<R>) => void;
}) {
  const [mode, setMode] = useState<'quick' | 'password' | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [pin, setPin] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useResetOnOpen(open, () => {
    setMode(null);
    setPicked(null);
    setPin('');
    setUsername('');
    setPassword('');
    setError(null);
  });
  // 本店能授权这一项的人（点选用）；取不回来就只给手机号 + 登录密码
  const approvers = useQuery({
    queryKey: ['auth', 'approvers', request.purpose],
    queryFn: () => api.get<Approver[]>(`/api/auth/approvers?purpose=${request.purpose}`),
    enabled: open && QUICK_AUTH_ENABLED,
    staleTime: 30_000,
  });
  const list = approvers.data ?? [];
  const quickReady = QUICK_AUTH_ENABLED && list.some((a) => a.hasPin || a.hasCard);
  const shown = mode ?? (quickReady ? 'quick' : 'password');

  const submit = async (credentials: AuthorizeCredentials) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const grant = await api.post<Granted<R>>('/api/auth/authorize', { ...credentials, ...request });
      onGranted(grant);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPin('');
      setPassword('');
      setBusy(false);
    }
  };
  // 刷权限卡：哪一种方式下都认（光标在输入框里时键盘式读卡器打进框里，不当刷卡）
  useCardReader(open && !busy && QUICK_AUTH_ENABLED, {
    onCard: (uid) => void submit({ mode: 'card', cardUid: uid }),
    onReadError: (message) => setError(message),
  });

  const pinReady = picked !== null && pin.length === AUTH_PIN_LENGTH;
  const passwordReady = !!username.trim() && !!password;
  const go = () => {
    if (shown === 'quick') {
      if (pinReady) void submit({ mode: 'pin', staffId: picked, pin });
    } else if (passwordReady) void submit({ mode: 'password', username: username.trim(), password });
  };

  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title={
        <span className="flex items-center gap-2">
          <ShieldCheck className="size-5 text-pine" /> 当场授权 · {textOf(request).title}
        </span>
      }
      description={`${textOf(request).who}。授权 ${GRANT_TTL_MINUTES} 分钟内有效，只能用于这一次办理。`}
      footer={
        <DialogActions onCancel={onClose} cancelDisabled={busy} loading={busy} disabled={shown === 'quick' ? !pinReady : !passwordReady} onClick={go} data-testid="authorize-submit">
          授权
        </DialogActions>
      }
    >
      <form
        className="space-y-4"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        <ul className="space-y-1 rounded-lg border border-yuzu-deep/25 bg-yuzu-tint px-4 py-3 text-[13.5px] font-semibold text-ink">
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
        {shown === 'quick' ? (
          <div className="space-y-3" data-testid="authorize-quick">
            <p className="flex items-center gap-2 rounded-lg border border-pine/30 bg-pine-tint px-3 py-2 text-[13.5px] font-semibold text-pine">
              <Nfc className="size-4 shrink-0" /> 授权人把自己的权限卡放到读卡器上，一刷就授权
            </p>
            <div>
              <p className="mb-1.5 text-[12.5px] text-ink-3">或者点选授权人，输他的 {AUTH_PIN_LENGTH} 位授权密码：</p>
              <div className="flex flex-wrap gap-2">
                {list.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    disabled={!a.hasPin || busy}
                    aria-pressed={picked === a.id}
                    title={a.hasPin ? undefined : '还没有授权密码（店主在后台「员工账号」里生成，或本人在「修改密码」里生成）'}
                    onClick={() => {
                      setPicked(a.id);
                      setPin('');
                      setError(null);
                    }}
                    className={cn(
                      'flex min-h-11 flex-col items-start rounded-lg border px-3 py-1.5 text-left disabled:cursor-not-allowed disabled:opacity-45',
                      picked === a.id ? 'border-pine bg-pine-tint' : 'border-line-strong bg-card hover:border-pine/60',
                    )}
                    data-testid={`approver-${a.id}`}
                  >
                    <span className="text-[14px] font-bold text-ink">{a.name}</span>
                    <span className="text-[12px] text-ink-3">{a.hasPin ? a.roleLabel : `${a.roleLabel} · 没有授权密码`}</span>
                  </button>
                ))}
              </div>
            </div>
            {picked !== null && (
              <Field label={`${list.find((a) => a.id === picked)?.name ?? ''}的授权密码（${AUTH_PIN_LENGTH} 位数字）`} htmlFor="authorize-pin">
                <Input
                  id="authorize-pin"
                  type="password"
                  inputMode="numeric"
                  autoFocus
                  maxLength={AUTH_PIN_LENGTH}
                  value={pin}
                  onChange={(e) => {
                    const next = e.target.value.replace(/\D/g, '').slice(0, AUTH_PIN_LENGTH);
                    setPin(next);
                    // 输满 6 位直接授权
                    if (next.length === AUTH_PIN_LENGTH && picked !== null) void submit({ mode: 'pin', staffId: picked, pin: next });
                  }}
                  autoComplete="new-password"
                  className="num tracking-[0.4em]"
                  data-testid="authorize-pin"
                />
              </Field>
            )}
            <button type="button" className="text-[12.5px] font-semibold text-ink-3 underline underline-offset-2" onClick={() => setMode('password')} data-testid="authorize-other">
              其他方式：授权人手机号 + 登录密码
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="授权人手机号" htmlFor="authorize-username">
                <Input id="authorize-username" data-autofocus value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" autoCapitalize="off" />
              </Field>
              <Field label="授权人密码" htmlFor="authorize-password">
                <Input id="authorize-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
              </Field>
            </div>
            {quickReady && (
              <button type="button" className="text-[12.5px] font-semibold text-ink-3 underline underline-offset-2" onClick={() => setMode('quick')} data-testid="authorize-quick-back">
                刷权限卡，或点选授权人输授权密码
              </button>
            )}
          </div>
        )}
        {/* 回车提交 */}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
        {error && <Notice tone="error" title={error} />}
      </form>
    </Dialog>
  );
}
