// 后台「员工账号」里一位员工的当场授权（8.3.29，I17，D4；docs/CASHIER_V8326.md 第 11 节）：
//   · 授权密码：6 位数字，系统生成、只显示一次（当面告诉本人）；收银员在授权弹窗里点选他、他输这 6 位就授权。可以重新生成、收回；
//   · 权限卡：把卡放到读卡器上（或手输芯片号）绑上，授权弹窗里一刷就授权；一张卡只绑一个人，不能是手牌或技师工牌。可以解绑。
// 只有店主（管理员工账号）能用；岗位能不能授权、能授权哪几项照「岗位权限」，这里不改。
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Nfc } from 'lucide-react';
import type { StaffRecord } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import { qk } from '../../lib/queries';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { relativeTime } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Field, Input, Notice } from '../../components/ui';
import { useCardReader } from '../frontdesk/TagCardInput';

export function StaffAuthDialog({ target, onClose }: { target: StaffRecord | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [pin, setPin] = useState<string | null>(null);
  const [card, setCard] = useState('');
  const [error, setError] = useState<string | null>(null);
  const open = !!target;
  useResetOnOpen(open, () => {
    setPin(null);
    setCard('');
    setError(null);
  });
  // 读卡器刷进来的芯片号直接填进框里（光标在框里时键盘式读卡器本来就打进框里）
  useCardReader(open && !busy && !pin, { onCard: (uid) => setCard(uid), onReadError: (message) => setError(message) });

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      void qc.invalidateQueries({ queryKey: qk.staff });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  if (!target) return null;
  const s = target;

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
          <section className="space-y-2">
            <p className="font-bold text-ink">授权密码（6 位数字）</p>
            <p>同事要当场授权（优惠、免单、退菜、超上限……）时，在弹窗里点选{s.displayName}、输这 6 位就授权；不用再输手机号和登录密码。</p>
            <p data-testid="staff-auth-pin-status">
              {s.authPinSetAt
                ? `现在的密码是 ${relativeTime(s.authPinSetAt)}生成的。重新生成后旧的马上失效；收回后不能再点选他输密码授权。`
                : '还没有授权密码。系统生成、只显示一次；本人登录后也能在「修改密码」页自己重新生成。'}
            </p>
            <div className="flex gap-2">
              <Button
                variant="primary"
                size="sm"
                loading={busy}
                onClick={() => run(async () => setPin((await api.post<{ pin: string }>(`/api/staff/${s.id}/auth-pin`)).pin))}
                data-testid="staff-auth-pin-make"
              >
                {s.authPinSetAt ? '重新生成' : '生成授权密码'}
              </Button>
              {s.authPinSetAt && (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={busy}
                  onClick={() =>
                    run(async () => {
                      await api.post(`/api/staff/${s.id}/auth-pin/clear`);
                      toast({ tone: 'success', title: `已收回 ${s.displayName} 的授权密码` });
                      onClose();
                    })
                  }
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
            <p>{s.hasAuthCard ? '已经绑了权限卡：授权弹窗里一刷就授权。卡丢了先解绑。' : '把卡放到读卡器上（或手输芯片号）再点「绑上」。一张卡只绑一个人，不能是手牌或技师工牌。'}</p>
            {s.hasAuthCard ? (
              <Button
                variant="secondary"
                size="sm"
                loading={busy}
                onClick={() =>
                  run(async () => {
                    await api.post(`/api/staff/${s.id}/auth-card`, { cardUid: null });
                    toast({ tone: 'success', title: `已解绑 ${s.displayName} 的权限卡` });
                    onClose();
                  })
                }
                data-testid="staff-auth-card-unbind"
              >
                解绑
              </Button>
            ) : (
              <div className="flex items-end gap-2">
                <Field label="芯片号" htmlFor="staff-auth-card" className="flex-1">
                  <Input id="staff-auth-card" value={card} onChange={(e) => setCard(e.target.value)} autoComplete="off" className="num" data-testid="staff-auth-card-uid" />
                </Field>
                <Button
                  variant="primary"
                  size="sm"
                  loading={busy}
                  disabled={!card.trim()}
                  onClick={() =>
                    run(async () => {
                      await api.post(`/api/staff/${s.id}/auth-card`, { cardUid: card.trim() });
                      toast({ tone: 'success', title: `已给 ${s.displayName} 绑上权限卡` });
                      onClose();
                    })
                  }
                  data-testid="staff-auth-card-bind"
                >
                  绑上
                </Button>
              </div>
            )}
          </section>
          <p className="text-[12.5px] text-ink-3">能授权哪几项照「岗位权限」（例如优惠 / 免单要「当场授权优惠」）；岗位不够的人有授权密码、权限卡也授权不了。</p>
        </div>
      )}
      {error && <Notice tone="error" title={error} className="mt-3" />}
    </Dialog>
  );
}
