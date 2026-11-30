import { useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Eye, EyeOff, Lock, User } from 'lucide-react';
import { versionText, type InstanceKind } from '@shared/instance';
import type { SessionInfo } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import { qk } from '../../lib/queries';
import { LandscapeIllustration, LogoMark } from '../../components/Brand';
import { InstanceBadge } from '../../components/InstanceTag';
import { Button, Field, Input, Notice } from '../../components/ui';

interface PublicInfo {
  storeName: string;
  env: string;
  version: string;
  commit: string;
  instance: InstanceKind;
  demoHint: boolean;
}

export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ['public-info'], queryFn: () => api.get<PublicInfo>('/api/public/info'), retry: 1 });
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const state = location.state as { from?: string; expired?: boolean } | null;
  // 员工从 WCP 来的（手机扫码打开 /oa 被送到登录页，店主 2026-11-25 v1.1，docs/OA_MOBILE.md）：写「员工登录」，品牌区压矮
  const staffEntry = !!state?.from && (state.from === '/oa' || state.from.startsWith('/oa/'));
  const env = loginEnv();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('请输入手机号和密码');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const session = await api.post<SessionInfo>('/api/auth/login', { username, password });
      qc.setQueryData(qk.session, session);
      // 登录后先到门户页（店主 2026-11-24）：打开网页（首页）登录的也是；会话过期、点了某一页的链接被送回登录页的，回到原来那一页
      navigate(state?.from && state.from !== '/login' && state.from !== '/' && state.from !== '/portal' ? state.from : '/', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setLoading(false);
    }
  };

  return (
    <div className="grid min-h-dvh bg-paper lg:grid-cols-[minmax(0,1.08fr)_minmax(440px,1fr)]">
      {/* 品牌区 */}
      <section className={`relative overflow-hidden bg-[#f3ead8] lg:h-auto ${staffEntry ? 'h-[150px] sm:h-[240px]' : 'h-[260px] sm:h-[320px]'}`}>
        <LandscapeIllustration className="absolute inset-0 h-full w-full" />
        <div className="relative flex h-full flex-col p-7 sm:p-10 lg:p-14">
          <div className="flex items-center gap-3">
            <LogoMark className="size-10" />
            <span className="text-[13px] font-bold tracking-[0.32em] text-pine">柚子 · YUZU</span>
          </div>
          <div className={`max-w-md sm:mt-10 lg:mt-24 ${staffEntry ? 'mt-3 max-sm:hidden' : 'mt-6'}`}>
            <p className="font-display text-[56px] leading-[0.9] tracking-tight text-ink italic sm:text-[76px] lg:text-[104px]">yuzu</p>
            <p className="mt-3 text-[15px] font-semibold tracking-[0.2em] text-ink-2 sm:text-[17px] lg:mt-5">城市里的山野汤泉</p>
          </div>
        </div>
      </section>

      {/* 登录表单 */}
      <section className={`flex items-center justify-center px-6 sm:px-10 ${staffEntry ? 'py-6' : 'py-10'}`}>
        <div className="w-full max-w-[380px] animate-rise">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-[13px] font-semibold text-ink-3">{info.data?.storeName ?? '柚子 · 城市汤泉'}</p>
            {info.data && <InstanceBadge instance={info.data.instance} />}
          </div>
          <h1 className="mt-1.5 text-[28px] font-bold tracking-tight text-ink" data-testid="login-title">
            {staffEntry ? '员工登录' : '欢迎回来'}
          </h1>
          <p className="mt-1.5 text-[14px] text-ink-3">{staffEntry ? '登录 WCP 员工工作台：打卡、排班、审批、工资条。' : '登录门店工作台，开始今天的接待。'}</p>

          {staffEntry && env.insecure && (
            <Notice tone="warning" className="mt-5" title="这个地址不是 https" data-testid="login-insecure">
              {env.wechat ? '在微信里' : '在手机上'}用 http 地址打开时拿不到定位、开不了摄像头，打不了卡。请扫门店贴的二维码打开。
            </Notice>
          )}

          {state?.expired && (
            <Notice tone="info" className="mt-6" title="登录已过期">
              为保护账务安全，请重新登录。
            </Notice>
          )}

          <form onSubmit={submit} className="mt-8 flex flex-col gap-5" noValidate>
            {/* 8.2.41（店主 2026-11-30）：登录写手机号；总裁、审核用的老账号照旧能用原来的账号名（服务端都认） */}
            <Field label="手机号" htmlFor="username">
              <div className="relative">
                <User className="pointer-events-none absolute top-1/2 left-3.5 size-[18px] -translate-y-1/2 text-ink-4" />
                <Input
                  id="username"
                  // 手机（含微信）上不自动弹键盘挡住页面
                  autoFocus={!env.touch}
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="11 位手机号"
                  className="h-12 pl-10 text-[15px]"
                />
              </div>
            </Field>
            <Field label="密码" htmlFor="password">
              <div className="relative">
                <Lock className="pointer-events-none absolute top-1/2 left-3.5 size-[18px] -translate-y-1/2 text-ink-4" />
                <Input
                  id="password"
                  type={show ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="密码"
                  className="h-12 pr-12 pl-10 text-[15px]"
                />
                <button
                  type="button"
                  onClick={() => setShow((v) => !v)}
                  aria-label={show ? '隐藏密码' : '显示密码'}
                  className="absolute top-1/2 right-2 flex size-9 -translate-y-1/2 items-center justify-center rounded-md text-ink-3 hover:bg-paper-2"
                >
                  {show ? <EyeOff className="size-[18px]" /> : <Eye className="size-[18px]" />}
                </button>
              </div>
            </Field>

            {error && <Notice tone="error" title={error} />}

            <Button type="submit" variant="primary" size="lg" loading={loading} className="mt-1 w-full">
              登录
              {!loading && <ArrowRight className="size-[18px]" />}
            </Button>
          </form>

          <p className="mt-6 text-[13px] text-ink-3">忘记密码请联系店主在「管理 → 员工」中重置。</p>

          {info.data?.demoHint && (
            <div className="mt-8 rounded-lg border border-dashed border-line-strong bg-card/70 px-4 py-3 text-[13px] text-ink-2">
              <p className="font-bold text-ink">演示环境 · 合成数据</p>
              <p className="mt-1">
                店主 <code className="num font-semibold text-pine">linlan</code>、店员 <code className="num font-semibold text-pine">xiaozhou</code>，密码均为{' '}
                <code className="num font-semibold text-pine">yuzu2026</code>
              </p>
            </div>
          )}
          {info.data && (
            <p className="num mt-10 text-[12px] text-ink-4" data-testid="login-version">
              柚子门店经营系统 · {versionText(info.data.version, info.data.commit)}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}

/** 登录页所在的环境：微信内置浏览器、触屏、是不是 https（本机调试的 localhost 不算） */
function loginEnv() {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  const touch = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
  const local = ['localhost', '127.0.0.1'].includes(window.location.hostname);
  return { wechat: /MicroMessenger/i.test(ua), touch, insecure: window.location.protocol !== 'https:' && !local };
}
