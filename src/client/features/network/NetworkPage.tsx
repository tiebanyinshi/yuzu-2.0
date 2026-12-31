// 「网络与同步」（8.1.3，docs/RESILIENCE_V813.md 第 3.6 节，WL12）：头像菜单、断网提示条进。
// 本机：连没连上、最近一次连上服务器、往返多久；这一页与服务器的版本；这台电脑上的「结果待确认」；本机存储能不能用；最近的问题。
// 按钮：立即检查连接、重新查回待确认、清掉页面缓存并刷新（只清页面数据缓存，不清待确认记录）。
// 店主、店长另看全店最近的页面报错（服务器内存里最近 200 条，重启清空）。
// 不用登录也能打开（断网时、登录页出问题时也要看得到）；全店的报错要登录、要「查看操作审计」。

import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, RefreshCw, Trash2, Wifi, WifiOff } from 'lucide-react';
import { ERP_OP_TYPES } from '@shared/erp';
import { MAX_DEVICE_NAME } from '@shared/desk-presence';
import type { ClientErrorRecord } from '@shared/resilience';
import { api } from '../../lib/api';
import { PAGE_ENTRY, useProblems, type ProblemKind } from '../../lib/clientLog';
import { lastContactAt, probe, requestRecheck, useConnection } from '../../lib/connection';
import { saveDeviceName, useDeviceName } from '../../lib/deviceName';
import { useErpPending } from '../../lib/erpPending';
import { usePendingOps } from '../../lib/pendingOps';
import { useSessionQuery } from '../../lib/queries';
import { useTerminalState } from '../devices/terminal';
import { useFrontdeskPending } from '../frontdesk/pending';
import { Badge, Button, Card, Input, Notice } from '../../components/ui';
import { cn, formatClock, formatFullDateTime } from '../../lib/utils';

const time = (at: number | null) => (at ? formatClock(at) : '—');

const KIND_TEXT: Record<ProblemKind, string> = { offline: '断开', online: '恢复', retry: '自动重发', error: '页面报错', update: '系统更新' };
const KIND_TONE: Record<ProblemKind, string> = { offline: 'text-clay', online: 'text-pine', retry: 'text-yuzu-deep', error: 'text-clay', update: 'text-lake' };

function storageWorks(): boolean {
  try {
    const k = 'yuzu.storage-check';
    localStorage.setItem(k, '1');
    const ok = localStorage.getItem(k) === '1';
    localStorage.removeItem(k);
    return ok;
  } catch {
    return false;
  }
}

/**
 * 本机屏幕（8.1.6，docs/EMENU.md 第 15.1 节，QZ1）：网页看到的大小、像素密度，以及平板点餐页在这块屏上放大几倍、两边多出多少。
 * 平板的「显示大小」设置会改变网页看到的大小，以这里在真机上显示的数为准
 */
function useScreenInfo() {
  const read = () => ({ w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio || 1, sw: window.screen?.width ?? 0, sh: window.screen?.height ?? 0 });
  const [info, setInfo] = useState(read);
  useEffect(() => {
    const on = () => setInfo(read());
    window.addEventListener('resize', on);
    window.addEventListener('orientationchange', on);
    return () => {
      window.removeEventListener('resize', on);
      window.removeEventListener('orientationchange', on);
    };
  }, []);
  return info;
}

function ScreenRow() {
  const { w, h, dpr, sw, sh } = useScreenInfo();
  const scale = Math.min(w / 1024, h / 768);
  const bx = scale > 0 ? (w - 1024 * scale) / 2 / scale : 0;
  const by = scale > 0 ? (h - 768 * scale) / 2 / scale : 0;
  const r = (n: number) => Math.round(n * 100) / 100;
  return (
    <>
      <dt className="text-ink-3">本机屏幕</dt>
      <dd data-testid="network-screen">
        网页 {w} × {h}，{r(dpr)} 倍像素（约 {Math.round(sw * dpr)} × {Math.round(sh * dpr)} 实际像素）
        <span className="block text-[12px] text-ink-3">
          平板点餐页按 {r(scale)} 倍显示{bx >= 0.5 ? `，左右各多出 ${Math.round(bx)}` : by >= 0.5 ? `，上下各多出 ${Math.round(by)}` : ''}（设计稿 1024 × 768）
        </span>
      </dd>
    </>
  );
}

/** 本机名称（防并发 BK12）：「正在操作」标签上写是哪一台；没起的用登记的终端编号 */
function DeviceNameRow() {
  const saved = useDeviceName();
  const terminal = useTerminalState().terminal;
  const [name, setName] = useState(saved);
  const [failed, setFailed] = useState(false);
  const save = () => setFailed(!saveDeviceName(name));
  return (
    <>
      <dt className="self-center text-ink-3">
        <label htmlFor="device-name">本机名称</label>
      </dt>
      <dd>
        <span className="flex flex-wrap items-center gap-2">
          <Input
            id="device-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && save()}
            maxLength={MAX_DEVICE_NAME}
            placeholder={terminal ?? '例如 收银台1'}
            className="w-44"
            data-testid="device-name"
          />
          <Button size="sm" variant="secondary" onClick={save} disabled={name.trim() === saved} data-testid="device-name-save">
            {name.trim() === saved && saved ? '已保存' : '保存'}
          </Button>
        </span>
        <span className={cn('block text-[12px]', failed ? 'font-bold text-clay' : 'text-ink-3')}>
          {failed ? '没存上：这台机器的浏览器存不了东西' : '别的员工看到「谁正在结账、加单」时写在名字后面，只影响这台机器'}
        </span>
      </dd>
    </>
  );
}

interface ServerRuntime {
  version: string;
  startedAt: string;
  memoryMb: { rss: number; heapUsed: number };
  protection: { inFlight: number; lagMs: number };
  jobs: { name: string; lastMs: number; ok: boolean; lastError: string | null; failures: number }[];
}

export function NetworkPage() {
  const conn = useConnection();
  const problems = useProblems();
  const qc = useQueryClient();
  const session = useSessionQuery();
  const memberOps = usePendingOps();
  const erpOps = useErpPending(ERP_OP_TYPES);
  const frontdeskOps = useFrontdeskPending();
  const storageOk = useMemo(storageWorks, []);
  const [checking, setChecking] = useState(false);
  const canSeeStore = Boolean(session.data?.permissions.includes('audit.read'));
  // 服务器的运行状态（8.1.53 后端评估）：每分钟的任务哪项在出错、过载保护、内存；只给店主，打开这一页时取一次
  const canSeeRuntime = Boolean(session.data?.permissions.includes('settings.manage'));
  const runtime = useQuery({ queryKey: ['admin-runtime'], queryFn: () => api.get<ServerRuntime>('/api/admin/runtime'), enabled: canSeeRuntime });
  const storeErrors = useQuery({
    queryKey: ['client-errors'],
    queryFn: () => api.get<ClientErrorRecord[]>('/api/client-errors'),
    enabled: canSeeStore,
    refetchInterval: 30_000,
  });

  const check = async () => {
    setChecking(true);
    await probe();
    setChecking(false);
  };
  const versionMismatch = conn.updated;
  const pendingTotal = memberOps.length + erpOps.length + frontdeskOps.length;

  return (
    <div className="min-h-dvh bg-paper px-4 py-6 md:px-8" data-testid="network-page">
      <div className="mx-auto max-w-3xl space-y-4">
        <div className="flex items-center gap-3">
          <Link to="/" className="tap relative flex size-9 items-center justify-center rounded-full text-ink-2 hover:bg-paper-2" aria-label="回首页">
            <ArrowLeft className="size-5" />
          </Link>
          <h1 className="text-[20px] font-bold">网络与同步</h1>
        </div>

        <Card className="space-y-3 p-5">
          <div className="flex flex-wrap items-center gap-3">
            {conn.state === 'offline' ? <WifiOff className="size-6 text-clay" /> : <Wifi className="size-6 text-pine" />}
            <p className="text-[16px] font-bold" data-testid="network-state">
              {conn.state === 'offline' ? '连不上服务器' : conn.state === 'checking' ? '正在确认连接…' : '连接正常'}
            </p>
            <Button size="sm" variant="secondary" onClick={() => void check()} loading={checking} icon={<RefreshCw className="size-4" />} data-testid="network-check">
              立即检查连接
            </Button>
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-[13.5px]">
            <dt className="text-ink-3">最近一次连上服务器</dt>
            <dd>{time(lastContactAt() ?? conn.lastOkAt)}</dd>
            {conn.state === 'offline' && (
              <>
                <dt className="text-ink-3">从几点开始连不上</dt>
                <dd>
                  {time(conn.downSince)}（已经重新问了 {conn.attempts} 次）
                </dd>
              </>
            )}
            <dt className="text-ink-3">往返时间</dt>
            <dd>{conn.rttMs === null ? '—' : `${conn.rttMs} 毫秒`}</dd>
            <dt className="text-ink-3">服务器版本</dt>
            <dd>{conn.server ? `${conn.server.version}${conn.server.commit ? ` · ${conn.server.commit.slice(0, 7)}` : ''}` : '—'}</dd>
            <dt className="text-ink-3">这一页</dt>
            <dd className={cn(versionMismatch && 'font-bold text-clay')}>
              {versionMismatch ? '更新前打开的旧页面' : '和服务器一致'}
              {PAGE_ENTRY ? <span className="ml-2 text-[12px] text-ink-4">{PAGE_ENTRY.replace('/assets/', '')}</span> : null}
            </dd>
            <dt className="text-ink-3">本机存储</dt>
            <dd className={cn(!storageOk && 'font-bold text-clay')}>{storageOk ? '能用（「结果待确认」存得下）' : '暂时无法保存记录。请保留浏览器数据，联系店主核对待确认记录。'}</dd>
            <ScreenRow />
            <DeviceNameRow />
          </dl>
          {versionMismatch && (
            <Notice
              tone="warning"
              action={
                <Button size="sm" variant="primary" onClick={() => window.location.reload()}>
                  刷新
                </Button>
              }
            >
              系统已经更新，这一页还是更新前打开的；页面空闲时会自动换成新版（有人在用、有没提交的内容时不刷），也可以现在刷新。
            </Notice>
          )}
        </Card>

        <Card className="space-y-3 p-5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-[15px] font-bold">这台电脑上的「结果待确认」</h2>
            <span data-testid="network-pending-total">
              <Badge tone={pendingTotal ? 'yuzu' : 'neutral'}>{pendingTotal} 笔</Badge>
            </span>
            <Button size="sm" variant="secondary" onClick={requestRecheck} disabled={!pendingTotal} data-testid="network-recheck">
              重新查回
            </Button>
          </div>
          <p className="text-[13px] text-ink-3">提交时网络断了、超时，结果不知道的记录存在这台电脑的浏览器里，刷新、重新登录都不会丢；查回、按原内容重提或确认作废都用原来的编号，不会重复入账。</p>
          <ul className="space-y-1 text-[13.5px]">
            <li>
              会员记账（充值、消费、撤销）：{memberOps.length} 笔
              {memberOps.length ? (
                <Link to="/" className="ml-2 text-pine underline">
                  去会员工作台处理
                </Link>
              ) : null}
            </li>
            <li>
              发卡台与收银台（手牌、结账、客房、预约等）：{frontdeskOps.length} 笔
              {frontdeskOps.length ? (
                <Link to="/crm/frontdesk" className="ml-2 text-pine underline">
                  去处理
                </Link>
              ) : null}
            </li>
            <li>
              ERP 单据：{erpOps.length} 笔{erpOps.length ? <span className="ml-2 text-ink-3">（在登记它的那一页上方处理）</span> : null}
            </li>
          </ul>
        </Card>

        <Card className="space-y-3 p-5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-[15px] font-bold">最近的问题（这一页打开以后）</h2>
            <Button
              size="sm"
              variant="ghost"
              icon={<Trash2 className="size-4" />}
              onClick={() => {
                qc.clear();
                window.location.reload();
              }}
              data-testid="network-clear-cache"
            >
              清掉页面缓存并刷新
            </Button>
          </div>
          {problems.length === 0 ? (
            <p className="text-[13px] text-ink-3">没有。</p>
          ) : (
            <ul className="space-y-1 text-[13px]" data-testid="network-problems">
              {problems.map((p, i) => (
                <li key={`${p.at}-${i}`} className="flex gap-3">
                  <span className="w-[70px] shrink-0 text-ink-3 tabular-nums">{time(p.at)}</span>
                  <span className={cn('w-[64px] shrink-0 font-semibold', KIND_TONE[p.kind])}>{KIND_TEXT[p.kind]}</span>
                  <span className="min-w-0 break-words text-ink-2">{p.text}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="text-[12px] text-ink-4">「清掉页面缓存」只清这一页暂存的数据，不清「结果待确认」的记录。</p>
        </Card>

        {canSeeRuntime && runtime.data && (
          <Card className="space-y-3 p-5" data-testid="network-runtime">
            <h2 className="text-[15px] font-bold">服务器的后台任务</h2>
            <p className="text-[12.5px] text-ink-3">
              版本 {runtime.data.version}，{formatFullDateTime(runtime.data.startedAt)} 起在跑；内存 {runtime.data.memoryMb.rss} MB；在处理的请求 {runtime.data.protection.inFlight} 个、事件循环延迟{' '}
              {runtime.data.protection.lagMs} 毫秒。下面是每分钟的任务最近一次的情况（重启清零）。
            </p>
            <ul className="divide-y divide-line text-[13px]">
              {[...runtime.data.jobs]
                .sort((a, b) => Number(a.ok) - Number(b.ok) || b.failures - a.failures)
                .map((j) => (
                  <li key={j.name} className="flex flex-wrap items-baseline gap-x-3 py-1.5" data-testid="network-runtime-job" data-ok={j.ok}>
                    <span className={j.ok ? 'text-ink' : 'font-bold text-clay'}>{j.name}</span>
                    <span className="tabular-nums text-ink-3">{j.lastMs} 毫秒</span>
                    {!j.ok && (
                      <span className="break-words text-clay">
                        连着失败 {j.failures} 次：{j.lastError}
                      </span>
                    )}
                  </li>
                ))}
            </ul>
          </Card>
        )}

        {canSeeStore && (
          <Card className="space-y-3 p-5" data-testid="network-store-errors">
            <h2 className="text-[15px] font-bold">全店最近的页面报错</h2>
            <p className="text-[12.5px] text-ink-3">各台电脑、平板报上来的，服务器只记最近 200 条，重启清空；只有错误本身与地址，不带填的内容。</p>
            {storeErrors.data?.length ? (
              <ul className="divide-y divide-line text-[13px]">
                {storeErrors.data.slice(0, 50).map((e) => (
                  <li key={e.id} className="py-2">
                    <div className="flex flex-wrap gap-x-3 text-ink-3">
                      <span className="tabular-nums">{formatFullDateTime(e.at)}</span>
                      <span>{e.path}</span>
                      <span>{e.staff?.name ?? '没登录'}</span>
                      <span>{e.ip}</span>
                    </div>
                    <p className="mt-0.5 break-words font-medium text-ink">{e.message}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[13px] text-ink-3">
                {storeErrors.fetchStatus === 'paused' ? '连上服务器以后再取。' : storeErrors.isPending ? '正在取…' : storeErrors.isError ? '没取回来，稍后会自己再取。' : '没有。'}
              </p>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}
