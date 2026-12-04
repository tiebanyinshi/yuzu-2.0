import { useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, ShieldCheck, UtensilsCrossed } from 'lucide-react';
import type { OrderPinStatus } from '@shared/emenu';
import { GRANT_APPROVER_PERMISSIONS, QUICK_AUTH_ENABLED, type AuthQuickStatus } from '@shared/grants';
import type { SessionInfo } from '@shared/types';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { qk } from '../../lib/queries';
import { useCan, useSession } from '../../lib/session';
import { relativeTime } from '../../lib/utils';
import { LogoMark } from '../../components/Brand';
import { PageHeader } from '../../components/AppShell';
import { useToast } from '../../components/Toast';
import { Button, Card, Field, Input, Notice } from '../../components/ui';

export function ChangePasswordPage({ forced = false }: { forced?: boolean }) {
  const session = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!current) errs.currentPassword = '请输入当前密码';
    if (next.length < 8) errs.newPassword = '新密码至少 8 位';
    else if (!/[A-Za-z]/.test(next) || !/\d/.test(next)) errs.newPassword = '新密码需同时包含字母和数字';
    if (next !== confirm) errs.confirm = '两次输入的新密码不一致';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setLoading(true);
    try {
      const info = await api.post<SessionInfo>('/api/auth/change-password', { currentPassword: current, newPassword: next });
      qc.setQueryData(qk.session, info);
      toast({ tone: 'success', title: '密码已修改', body: '其他设备上的登录已退出。' });
      // 改好以后回到门户页（店主 2026-11-24：登录后先到门户页；首次登录先改密码的也是）
      navigate('/', { replace: true });
    } catch (err) {
      const field = err instanceof ApiError ? (err.details?.field as string | undefined) : undefined;
      setErrors(field ? { [field]: errorMessage(err) } : { form: errorMessage(err) });
    } finally {
      setLoading(false);
    }
  };

  const form = (
    <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
      <Field label={forced ? '临时密码' : '当前密码'} htmlFor="cur" error={errors.currentPassword}>
        <Input id="cur" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} invalid={!!errors.currentPassword} autoFocus />
      </Field>
      <Field label="新密码" htmlFor="new" hint="至少 8 位，同时包含字母和数字" error={errors.newPassword}>
        <Input id="new" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} invalid={!!errors.newPassword} />
      </Field>
      <Field label="再次输入新密码" htmlFor="confirm" error={errors.confirm}>
        <Input id="confirm" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} invalid={!!errors.confirm} />
      </Field>
      {errors.form && <Notice tone="error" title={errors.form} />}
      <Button type="submit" variant="primary" size="lg" loading={loading}>
        保存新密码
      </Button>
    </form>
  );

  if (forced) {
    return (
      <div className="paper-grain flex min-h-dvh items-center justify-center bg-paper px-6 py-10">
        <div className="w-full max-w-[420px] animate-rise">
          <LogoMark className="size-11" />
          <h1 className="mt-6 text-[26px] font-bold tracking-tight">设置你的密码</h1>
          <p className="mt-2 text-[14px] text-ink-2">你好，{session.staff.displayName}。首次登录请把临时密码换成只有你知道的新密码，之后的每笔操作都会记录在你的名下。</p>
          <Card className="mt-7 p-6">{form}</Card>
        </div>
      </div>
    );
  }

  return (
    <>
      <PageHeader title="修改密码" subtitle={`${session.staff.displayName} · ${session.staff.username}`} />
      <div className="scroll-thin flex-1 overflow-y-auto p-5 md:p-8">
        <Card className="mx-auto max-w-md p-6">
          <div className="mb-5 flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-full bg-pine-soft text-pine">
              <ShieldCheck className="size-5" />
            </span>
            <p className="text-[13px] text-ink-2">修改后，其他设备上的登录会自动退出。</p>
          </div>
          {form}
        </Card>
        <OrderPinCard />
        <AuthPinCard />
      </div>
    </>
  );
}

/**
 * 本人的点单密码（8.0.10，docs/EMENU.md 第 3.7 节）：在点餐平板上确认下单用的 6 位数字。
 * 系统生成、只显示一次；能点单的岗位、平板点餐开着才显示这一块。
 */
function OrderPinCard() {
  const session = useSession();
  const can = useCan();
  return (
    <SelfPinCard
      show={!!session.emenu && can('dining.order') && can('frontdesk.operate')}
      url="/api/auth/order-pin"
      read={(d: OrderPinStatus) => ({ has: d.has, setAt: d.setAt })}
      icon={<UtensilsCrossed className="size-5" />}
      name="点单密码"
      intro="客人在餐桌的平板上选好菜，你输这 6 位数字确认下单，这一单记在你名下。"
      testId="order-pin"
    />
  );
}

/**
 * 本人的授权密码（8.3.29，I17，D4）：当场授权时，收银员在弹窗里点选你、你输这 6 位数字授权（也可以刷你的权限卡）。
 * 系统生成、只显示一次；岗位能授权至少一项的人才显示这一块。权限卡由店主在后台「员工账号」里绑。
 * 店主 2026-12-04 CQ4：8.3.46 起快捷授权关着（QUICK_AUTH_ENABLED），这一块不显示。
 */
function AuthPinCard() {
  const can = useCan();
  return (
    <SelfPinCard
      show={QUICK_AUTH_ENABLED && GRANT_APPROVER_PERMISSIONS.some((p) => can(p))}
      url="/api/auth/auth-pin"
      read={(d: AuthQuickStatus) => ({
        has: d.hasPin,
        setAt: d.pinSetAt,
        version: d.version,
        extra: d.hasCard ? '你也绑了权限卡，刷卡同样能授权。' : '还没有绑权限卡（店主在后台「员工账号」里绑）。',
      })}
      icon={<KeyRound className="size-5" />}
      name="授权密码"
      intro="同事要你当场授权（优惠、免单、退菜、超上限……）时，在他的弹窗里点选你，输这 6 位数字。"
      testId="auth-pin"
    />
  );
}

/** 本人的一种 6 位数字密码：看有没有、生成 / 重新生成（只显示这一次） */
function SelfPinCard<T>({
  show,
  url,
  read,
  icon,
  name,
  intro,
  testId,
}: {
  show: boolean;
  url: string;
  /** version：带版本号的（授权密码，8.3.29）生成时原样带回，没回音时作废那一次（Codex 审查 43ecd49） */
  read: (data: T) => { has: boolean; setAt: string | null; version?: number; extra?: string };
  icon: ReactNode;
  name: string;
  intro: string;
  testId: string;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ['auth', testId], queryFn: () => api.get<T>(url), enabled: show });
  const [pin, setPin] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  if (!show) return null;
  const info = status.data ? read(status.data) : null;

  const make = async () => {
    setBusy(true);
    const version = info?.version;
    try {
      const r = await api.post<{ pin: string }>(url, version === undefined ? undefined : { version });
      setPin(r.pin);
      setConfirming(false);
    } catch (err) {
      // 没回音的：那一次可能已经生效（新密码没显示出来）。带版本号的先作废那一次（晚到也不会生效），再按现在的状态显示
      if (err instanceof UncertainError && version !== undefined) {
        const r = await api.post<{ voided: boolean }>(`${url}/abandon`, { version }).catch(() => null);
        toast({
          tone: 'error',
          title: !r ? `${errorMessage(err)}；那一次可能稍后才生效，稍后刷新再看` : r.voided ? '服务器没有回音，那一次已作废，请再点一次' : `那一次已经生效但新${name}没显示出来，请再「重新生成」一次`,
        });
      } else toast({ tone: 'error', title: errorMessage(err) });
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ['auth', testId] });
    }
  };

  return (
    <Card className="mx-auto mt-5 max-w-md p-6" data-testid={`${testId}-card`}>
      <div className="mb-4 flex items-center gap-3">
        <span className="flex size-10 items-center justify-center rounded-full bg-yuzu-soft text-yuzu-deep">{icon}</span>
        <div>
          <p className="text-[15px] font-bold">{name}</p>
          <p className="text-[13px] text-ink-2">{intro}</p>
        </div>
      </div>
      {pin ? (
        <div className="rounded-lg border border-dashed border-pine/40 bg-pine-tint px-4 py-5 text-center">
          <p className="text-[13px] text-ink-2">你的新{name}（只显示这一次，请记住）</p>
          <p className="num mt-2 text-[26px] font-bold tracking-wider text-pine select-all" data-testid={`${testId}-value`}>
            {pin}
          </p>
          <Button className="mt-4" variant="secondary" size="sm" onClick={() => setPin(null)}>
            我记住了
          </Button>
        </div>
      ) : (
        <>
          <p className="text-[13.5px] text-ink-2" data-testid={`${testId}-status`}>
            {status.isPending ? '正在查…' : !info ? '没查到，稍后再试。' : info.has ? `已有${name}（${relativeTime(info.setAt!)}生成）。忘了可以重新生成，旧的马上失效。` : `还没有${name}。`}
            {info?.extra && ` ${info.extra}`}
          </p>
          {confirming ? (
            <div className="mt-4 flex items-center gap-2">
              <span className="text-[13px] text-ink-2">重新生成后旧密码马上失效，确定吗？</span>
              <Button variant="primary" size="sm" loading={busy} onClick={make} data-testid={`${testId}-confirm`}>
                确定
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setConfirming(false)}>
                取消
              </Button>
            </div>
          ) : (
            <Button className="mt-4" variant="secondary" loading={busy} disabled={status.isPending} onClick={() => (info?.has ? setConfirming(true) : void make())} data-testid={`${testId}-make`}>
              {info?.has ? '重新生成' : `生成${name}`}
            </Button>
          )}
        </>
      )}
    </Card>
  );
}
