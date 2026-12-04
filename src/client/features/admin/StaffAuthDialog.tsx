// 后台「员工账号」里一位员工的当场授权（8.3.29，I17，D4；docs/CASHIER_V8326.md 第 11 节）：
//   · 授权密码：6 位数字，系统生成、只显示一次（当面告诉本人）；收银员在授权弹窗里点选他、他输这 6 位就授权。可以重新生成、收回；
//   · 权限卡：把卡放到读卡器上（或手输芯片号）绑上，授权弹窗里一刷就授权；一张卡只绑一个人，不能是手牌或技师工牌。可以解绑。
// 只有店主（管理员工账号）能用；岗位能不能授权、能授权哪几项照「岗位权限」，这里不改。
// 店主 2026-12-04 CQ4「这个功能先去除，暂时不用」：8.3.48 起快捷授权关着（QUICK_AUTH_ENABLED），这里只能收回已有的授权密码、解绑权限卡，
// 不能再生成、绑（员工名单上也只给还有的人留入口）。
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Nfc } from 'lucide-react';
import { QUICK_AUTH_ENABLED, type AuthQuickStatus } from '@shared/grants';
import type { StaffRecord } from '@shared/types';
import { api, errorMessage, isRejected, notSentAsRejection, UncertainError } from '../../lib/api';
import { qk } from '../../lib/queries';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { relativeTime } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Field, Input, Notice } from '../../components/ui';
import { useCardReader } from '../frontdesk/TagCardInput';

/** 一次操作：发到哪、带什么（版本号另带）、做完的提示 */
interface AuthOp {
  url: string;
  body: Record<string, unknown>;
  label: string;
  done: string;
}

export function StaffAuthDialog({ target, onClose }: { target: StaffRecord | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [pin, setPin] = useState<string | null>(null);
  const [card, setCard] = useState('');
  const [error, setError] = useState<string | null>(null);
  // 结果不确定（超时、断网、服务器出错）的那一次：带的版本号记着，原样重提或作废（Codex 审查 43ecd49）
  const [pending, setPending] = useState<(AuthOp & { version: number }) | null>(null);
  const open = !!target;
  const statusKey = ['staff-auth', target?.id] as const;
  const status = useQuery({ queryKey: statusKey, queryFn: () => api.get<AuthQuickStatus>(`/api/staff/${target!.id}/auth-quick`), enabled: open, staleTime: 0 });
  useResetOnOpen(open, () => {
    setPin(null);
    setCard('');
    setError(null);
    setPending(null);
  });
  // 读卡器刷进来的芯片号直接填进框里（光标在框里时键盘式读卡器本来就打进框里）
  useCardReader(open && !busy && !pin && !pending && QUICK_AUTH_ENABLED, { onCard: (uid) => setCard(uid), onReadError: (message) => setError(message) });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.staff });
    void qc.invalidateQueries({ queryKey: statusKey });
  };
  /** 发一次：第一次带读到的版本号；从「结果待确认」里原样重提带原来的版本号（之前那次生效了，重提对不上就被拒） */
  const send = async (op: AuthOp, version: number, resubmit: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<Partial<AuthQuickStatus> & { pin?: string }>(op.url, { ...op.body, version });
      setPending(null);
      refresh();
      if (r.pin) setPin(r.pin);
      else {
        toast({ tone: 'success', title: op.done });
        onClose();
      }
    } catch (e) {
      const err = resubmit ? e : notSentAsRejection(e);
      if (err instanceof UncertainError) setPending({ ...op, version });
      else {
        // 明确被拒：从待确认里重提被拒（版本号对不上）说明之前那次已经生效或别人改过，按现在的状态显示
        setPending(null);
        setError(errorMessage(err));
        if (isRejected(err)) refresh();
      }
    } finally {
      setBusy(false);
    }
  };
  /** 作废没回音的那一次：版本号还是那次带的就加 1，那次晚到也不会生效 */
  const abandon = async () => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<AuthQuickStatus & { voided: boolean }>(`/api/staff/${target!.id}/auth-quick/abandon`, { version: pending.version });
      const wasPin = pending.url.endsWith('/auth-pin');
      setPending(null);
      refresh();
      toast({
        tone: r.voided ? 'success' : 'info',
        title: r.voided
          ? `「${pending.label}」那一次已作废，不会再生效`
          : wasPin
            ? '那一次已经生效（授权密码换了但没显示出来），请再「重新生成」一次并当面告知'
            : `「${pending.label}」那一次已经生效（或别人刚改过），以现在显示的为准`,
      });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  if (!target) return null;
  const s = target;
  const st = status.data;
  const run = (op: AuthOp) => {
    if (st) void send(op, st.version, false);
  };
  const ready = !!st && !pending && !busy;

  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title="当场授权：授权密码与权限卡"
      description={`${s.displayName}（${s.username}）`}
      footer={
        <Button variant="secondary" onClick={onClose} disabled={busy}>
          {pin ? '我已告知' : '关闭'}
        </Button>
      }
    >
      {pin ? (
        <div className="rounded-lg border border-dashed border-pine/40 bg-pine-tint px-4 py-5 text-center">
          <p className="text-[13px] text-ink-2">{s.displayName} 的授权密码（只显示这一次，请当面告知本人）</p>
          <p className="num mt-2 text-[26px] font-bold tracking-wider text-pine select-all" data-testid="staff-auth-pin-value">
            {pin}
          </p>
        </div>
      ) : (
        <div className="space-y-5 text-[14px] text-ink-2">
          {!QUICK_AUTH_ENABLED && (
            <Notice tone="info" title="快捷授权暂时不用（店主 2026-12-04）" data-testid="staff-auth-off">
              授权弹窗只认授权人手机号 + 登录密码；这里只能把已有的授权密码收回、权限卡解绑。
            </Notice>
          )}
          <section className="space-y-2">
            <p className="font-bold text-ink">授权密码（6 位数字）</p>
            {QUICK_AUTH_ENABLED && <p>同事要当场授权（优惠、免单、退菜、超上限……）时，在弹窗里点选{s.displayName}、输这 6 位就授权；不用再输手机号和登录密码。</p>}
            <p data-testid="staff-auth-pin-status">
              {!st
                ? status.isError
                  ? '没查到，关掉再打开试试。'
                  : '正在查…'
                : !QUICK_AUTH_ENABLED
                  ? st.pinSetAt
                    ? `还留着一份 ${relativeTime(st.pinSetAt)}生成的授权密码（现在用不上），可以收回。`
                    : '没有授权密码。'
                  : st.pinSetAt
                    ? `现在的密码是 ${relativeTime(st.pinSetAt)}生成的。重新生成后旧的马上失效；收回后不能再点选他输密码授权。`
                    : '还没有授权密码。系统生成、只显示一次；本人登录后也能在「修改密码」页自己重新生成。'}
            </p>
            <div className="flex gap-2">
              {QUICK_AUTH_ENABLED && (
                <Button
                  variant="primary"
                  size="sm"
                  loading={busy}
                  disabled={!ready}
                  onClick={() => run({ url: `/api/staff/${s.id}/auth-pin`, body: {}, label: '生成授权密码', done: '' })}
                  data-testid="staff-auth-pin-make"
                >
                  {st?.hasPin ? '重新生成' : '生成授权密码'}
                </Button>
              )}
              {st?.hasPin && (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={busy}
                  disabled={!ready}
                  onClick={() => run({ url: `/api/staff/${s.id}/auth-pin/clear`, body: {}, label: '收回授权密码', done: `已收回 ${s.displayName} 的授权密码` })}
                  data-testid="staff-auth-pin-clear"
                >
                  收回
                </Button>
              )}
            </div>
          </section>
          <section className="space-y-2 border-t border-line pt-4">
            <p className="flex items-center gap-1.5 font-bold text-ink">
              <Nfc className="size-4" /> 权限卡
            </p>
            <p>
              {!QUICK_AUTH_ENABLED
                ? st?.hasCard
                  ? '还绑着一张权限卡（现在刷了不认），可以解绑，卡收回来能另作他用。'
                  : '没有绑权限卡。'
                : st?.hasCard
                  ? '已经绑了权限卡：授权弹窗里一刷就授权。卡丢了先解绑。'
                  : '把卡放到读卡器上（或手输芯片号）再点「绑上」。一张卡只绑一个人，不能是手牌或技师工牌。'}
            </p>
            {st?.hasCard ? (
              <Button
                variant="secondary"
                size="sm"
                loading={busy}
                disabled={!ready}
                onClick={() => run({ url: `/api/staff/${s.id}/auth-card`, body: { cardUid: null }, label: '解绑权限卡', done: `已解绑 ${s.displayName} 的权限卡` })}
                data-testid="staff-auth-card-unbind"
              >
                解绑
              </Button>
            ) : (
              QUICK_AUTH_ENABLED && (
                <div className="flex items-end gap-2">
                  <Field label="芯片号" htmlFor="staff-auth-card" className="flex-1">
                    <Input id="staff-auth-card" value={card} onChange={(e) => setCard(e.target.value)} autoComplete="off" className="num" data-testid="staff-auth-card-uid" />
                  </Field>
                  <Button
                    variant="primary"
                    size="sm"
                    loading={busy}
                    disabled={!ready || !card.trim()}
                    onClick={() => run({ url: `/api/staff/${s.id}/auth-card`, body: { cardUid: card.trim() }, label: '绑权限卡', done: `已给 ${s.displayName} 绑上权限卡` })}
                    data-testid="staff-auth-card-bind"
                  >
                    绑上
                  </Button>
                </div>
              )
            )}
          </section>
          {QUICK_AUTH_ENABLED && <p className="text-[12.5px] text-ink-3">能授权哪几项照「岗位权限」（例如优惠 / 免单要「当场授权优惠」）；岗位不够的人有授权密码、权限卡也授权不了。</p>}
        </div>
      )}
      {pending && (
        <Notice tone="warning" title={`「${pending.label}」结果不确定`} className="mt-3" data-testid="staff-auth-pending">
          <p>服务器没有回音（超时、断网或出错），那一次可能已经生效、也可能稍后才到。可以原样重提（已经生效的话会提示刚改过），或者作废那一次（之后再到也不会生效）。</p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="primary" loading={busy} onClick={() => void send(pending, pending.version, true)} data-testid="staff-auth-resubmit">
              原样重提
            </Button>
            <Button size="sm" variant="secondary" loading={busy} onClick={() => void abandon()} data-testid="staff-auth-abandon">
              作废那一次
            </Button>
          </div>
        </Notice>
      )}
      {error && <Notice tone="error" title={error} className="mt-3" />}
    </Dialog>
  );
}
