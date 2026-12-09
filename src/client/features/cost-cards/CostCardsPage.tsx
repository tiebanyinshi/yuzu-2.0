// 成本卡系统（店主 2026-12-06；2026-12-09 按店主的样稿重做，docs/COST_CARDS.md 第 10 节）：整屏的页面，照样稿的界面，不套 ERP 侧栏。
// 不再有「选身份」的首页：能看到哪些页签按后台「账号权限」里配的成本卡权限——
//   · 各部门（costcard.dining / ent / kangmei / daily）：我要建单、当日汇总、历史记录，只看自己负责的板块；
//   · 外联部（costcard.price）：填单换价、价格浮动（样稿里「供应链」看到的两个页签）；
//   · 管理者（costcard.all）：五个页签，四个板块都能看。
// 写入都带操作编号，先存本机再发（lib/erpPending）：没收到结果时页面上方「结果待确认」里查回、原样重提或确认作废，不会多建一张、多出一单。

import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { COST_BOARD_LABELS, costBoardsOf, type CostBoard, type CostCard, type CostCardDay, type CostCardOptions, type CostPriceChange } from '@shared/cost-cards';
import { ERP_MODULES, type ErpOpType } from '@shared/erp';
import { versionText } from '@shared/instance';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { InstanceBadge } from '../../components/InstanceTag';
import { LoadFailed } from '../../components/LoadFailed';
import { Notice } from '../../components/ui';
import { api } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { byOwner, CcContext, ccKey, type CcCtx, type CcView, type Draft, type Owner } from './cc-context';
import { boardCls, CcHost, Ic, useFmt, type IconName } from './cc-kit';
import { CalcView } from './CalcView';
import { HistoryView } from './HistoryView';
import { PriceHistView, PriceView } from './PriceViews';
import { TodayView } from './TodayView';
import './cost-cards.css';

const PENDING_TYPES: readonly ErpOpType[] = ['cost_card', 'cost_card_issue', 'cost_card_void', 'cost_item', 'cost_item_price', 'cost_item_delete', 'cost_card_send'];

const TABS: Record<CcView, { label: string; sub: string; icon: IconName }> = {
  calc: { label: '我要建单', sub: '点原料出成本', icon: 'list' },
  today: { label: '当日汇总', sub: '一键出单', icon: 'bill' },
  history: { label: '历史记录', sub: '随时回溯', icon: 'clock' },
  price: { label: '填单换价', sub: '维护原料价格', icon: 'tag' },
  hist: { label: '价格浮动', sub: '涨跌曲线', icon: 'trend' },
};

export function CostCardsPage() {
  const session = useSession();
  const can = useCan();
  const boards = costBoardsOf(can);
  const all = can('costcard.all');
  const canPrice = all || can('costcard.price');
  if (!boards.length && !canPrice) return <Navigate to="/erp" replace />;
  if (!session.erpModules.includes('costCards')) {
    return (
      <div className="mx-auto w-full max-w-[720px] px-5 py-8" data-testid="erp-module-off">
        <Notice tone="info" title={`ERP 的「${ERP_MODULES.costCards.label}」模块没有开启`}>
          店主在「ERP 设置 → 模块开关」里开启后才能使用。
        </Notice>
      </div>
    );
  }
  return <CostCardsApp boards={boards} all={all} canPrice={canPrice} />;
}

function CostCardsApp({ boards, all, canPrice }: { boards: CostBoard[]; all: boolean; canPrice: boolean }) {
  const session = useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const fmt = useFmt();
  const me = useMemo(() => ({ id: session.staff.id, name: session.staff.displayName }), [session.staff]);
  const canBuild = boards.length > 0;
  const views: CcView[] = [...(canBuild ? (['calc', 'today', 'history'] as const) : []), ...(canPrice ? (['price', 'hist'] as const) : [])];
  // 样稿：只建单的（业务部门）与只换价的（供应链）页签带小字；两样都能做的（管理者）不带
  const withSubs = !(canBuild && canPrice);
  // 样稿的「一线简化模式」：只建单的人货架、按钮、字都大一号
  const bizMode = canBuild && !canPrice;
  const scope = all
    ? { cls: boardCls('all'), name: '全公司', role: '管理者' }
    : canBuild
      ? boards.length === 1
        ? { cls: boardCls(boards[0]!), name: COST_BOARD_LABELS[boards[0]!], role: COST_BOARD_LABELS[boards[0]!] }
        : { cls: boardCls('all'), name: boards.map((b) => COST_BOARD_LABELS[b]).join(' · '), role: boards.map((b) => COST_BOARD_LABELS[b]).join(' · ') }
      : { cls: boardCls('price'), name: '供应链', role: '供应链' };

  const [view, setView] = useState<CcView>(views[0]!);
  const [draft, setDraft] = useState<Draft>({ board: boards[0] ?? 'dining', name: '', lines: [] });
  const [shelfQuery, setShelfQuery] = useState('');
  const [focusDone, setFocusDone] = useState(false);
  const [todayOwner, setTodayOwner] = useState<Owner>(all ? 'all' : 'mine');
  const [histOwner, setHistOwner] = useState<Owner>(all ? 'all' : 'mine');
  const [histDay, setHistDay] = useState<string | null>(null);
  const [sel, setSel] = useState<Record<number, boolean>>({});
  const selInit = useRef<Owner | null>(null);
  const [menu, setMenu] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.title = `成本卡系统 · ${session.storeName}`;
    return () => {
      document.title = session.storeName;
    };
  }, [session.storeName]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener('click', onDown);
    return () => document.removeEventListener('click', onDown);
  }, [menu]);

  const options = useQuery({ queryKey: [...ccKey, 'options'], queryFn: () => api.get<CostCardOptions>('/api/erp/cost-cards/options') });
  const today = options.data?.today ?? '';
  const todayCards = useQuery({
    queryKey: [...ccKey, 'cards', today],
    queryFn: () => api.get<CostCard[]>(`/api/erp/cost-cards/cards?date=${today}`),
    enabled: canBuild && !!today,
  });
  const days = useQuery({ queryKey: [...ccKey, 'days'], queryFn: () => api.get<CostCardDay[]>('/api/erp/cost-cards/days'), enabled: canBuild });
  const prices = useQuery({ queryKey: [...ccKey, 'prices'], queryFn: () => api.get<CostPriceChange[]>('/api/erp/cost-cards/prices'), enabled: canPrice });
  const todayList = useMemo(() => byOwner(todayCards.data ?? [], todayOwner, me.id), [todayCards.data, todayOwner, me.id]);

  // 当日汇总的勾选：第一次看到（或换了「我建立的 / 部门他人 / 全部」）时默认全选；后来新建的卡不自动勾（照样稿）
  useEffect(() => {
    if (!todayCards.data) return;
    const init = selInit.current !== todayOwner;
    selInit.current = todayOwner;
    setSel((prev) => {
      const next: Record<number, boolean> = {};
      for (const c of todayList) {
        const v = prev[c.id];
        if (v !== undefined) next[c.id] = v;
        else if (init) next[c.id] = true;
      }
      return next;
    });
  }, [todayCards.data, todayOwner]);

  useEffect(() => {
    if (view === 'calc' && options.data) setFocusDone(true);
  }, [view, options.data]);

  const go = (v: CcView) => {
    if (!views.includes(v)) return;
    setView(v);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const refresh = () => qc.invalidateQueries({ queryKey: ccKey });
  const ctx: CcCtx = { me, all, boards, canPrice, scope, today, items: options.data?.items ?? [], fmt, go, refresh };
  const logout = async () => {
    await api.post('/api/auth/logout').catch(() => {});
    qc.clear();
    navigate('/login', { replace: true });
  };

  const body = () => {
    if (options.isPending)
      return (
        <section className="view on">
          <div className="empty">
            <div className="t">正在读取…</div>
          </div>
        </section>
      );
    if (options.isError && !options.data)
      return (
        <section className="view on">
          <LoadFailed title="成本卡系统没读出来" onRetry={() => void options.refetch()} retrying={options.isFetching} className="cc-loadfail" />
        </section>
      );
    switch (view) {
      case 'calc':
        return <CalcView draft={draft} setDraft={setDraft} shelfQuery={shelfQuery} setShelfQuery={setShelfQuery} focusName={bizMode && !focusDone} />;
      case 'today':
        return (
          <TodayView
            cards={todayCards}
            list={todayList}
            owner={todayOwner}
            setOwner={(o) => {
              setTodayOwner(o);
              setSel({});
            }}
            sel={sel}
            setSel={setSel}
          />
        );
      case 'history':
        return <HistoryView days={days} owner={histOwner} setOwner={setHistOwner} histDay={histDay} setHistDay={setHistDay} />;
      case 'price':
        return <PriceView prices={prices} defaultBoard={all ? draft.board : (boards[0] ?? 'dining')} />;
      case 'hist':
        return <PriceHistView prices={prices} />;
    }
  };

  return (
    <div className={cn('cc-app', bizMode && 'biz-mode')} data-testid="cc-page">
      <CcContext.Provider value={ctx}>
        <CcHost>
          <div className="app-shell">
            <header className="topbar">
              <div className="brand">
                <div className="brand-mark">
                  <Ic n="brand" w={1.7} />
                </div>
                <div>
                  <div className="brand-name">成本卡系统</div>
                  <div className="brand-sub">建单算成本 · 当日一键出单 · 历史随时回溯</div>
                </div>
              </div>
              <div className={cn('dept-scope', scope.cls)} data-testid="cc-scope">
                <span className="d" />
                <span>{scope.name}</span>
              </div>
              {/* 实例标识与「版本 + SHA」常显：电脑上在右边按钮前，手机上另起一行（样稿的顶栏一行放不下） */}
              <span className="cc-inst" title={versionText(session.version, session.commit)} data-testid="cc-instance">
                <InstanceBadge instance={session.instance} className="h-5 px-2 text-[12px]" />
                <span className="num">{versionText(session.version, session.commit)}</span>
              </span>
              <div className="topbar-right">
                <button type="button" className="btn ghost sm exit-btn" title="退出成本卡系统，回到 ERP" onClick={() => navigate('/erp')}>
                  <Ic n="logout" w={2} />
                  退出
                </button>
                <div className="user-wrap" ref={wrapRef}>
                  <button type="button" className="user-chip" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
                    <span className={cn('avatar', scope.cls)}>{me.name.slice(0, 1)}</span>
                    <span className="uc-tx">
                      <b>{me.name}</b>
                      <i>{scope.role}</i>
                    </span>
                    <svg className="cc-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </button>
                  <div className={cn('user-menu', menu && 'on')} role="menu">
                    <div className="um-head">
                      <b>{me.name}</b>
                      <i>{scope.role} · 当前账号</i>
                    </div>
                    <button type="button" className="um-item" role="menuitem" onClick={() => navigate('/')}>
                      <Ic n="home" />
                      回到门户
                    </button>
                    <div className="um-sep" />
                    <button type="button" className="um-item" role="menuitem" onClick={() => void logout()}>
                      <Ic n="logout" />
                      退出此账号
                    </button>
                  </div>
                </div>
              </div>
            </header>

            <div className="tabs-wrap">
              <nav className="tabs" aria-label="成本卡的页签">
                {views.map((v) => (
                  <button key={v} type="button" className={cn('tab', view === v && 'on')} aria-current={view === v ? 'page' : undefined} onClick={() => go(v)} data-testid={`cc-tab-${v}`}>
                    <Ic n={TABS[v].icon} />
                    <span>{TABS[v].label}</span>
                    {withSubs ? <span className="t-sub">{TABS[v].sub}</span> : null}
                    {v === 'today' ? <span className={cn('tab-badge', !todayList.length && 'hidden')}>{todayList.length}</span> : null}
                  </button>
                ))}
              </nav>
            </div>

            <main>
              <div className="cc-pending">
                <ErpPendingPanel types={PENDING_TYPES} onFound={() => void refresh()} />
              </div>
              {body()}
            </main>
          </div>
        </CcHost>
      </CcContext.Provider>
    </div>
  );
}
