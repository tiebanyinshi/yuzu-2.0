// 成本卡系统（店主 2026-12-06；2026-12-09 按店主的样稿重做，docs/COST_CARDS.md 第 10 节）：整屏的页面，照样稿的界面，不套 ERP 侧栏。
// 不再有「选身份」的首页：能看到哪些页签按后台「账号权限」里配的成本卡权限——
//   · 各部门（costcard.dining / ent / kangmei / daily）：我要建单、当日汇总、历史记录，只看自己负责的板块；
//   · 外联部（costcard.price）：填单换价、价格浮动（样稿里「供应链」看到的两个页签）；
//   · 管理者（costcard.all）：五个页签，四个板块都能看。
// 写入都带操作编号，先存本机再发（lib/erpPending）：没收到结果时页面上方「结果待确认」里查回、原样重提或确认作废，不会多建一张、多出一单。
// 第三次开发（店主 2026-12-10，docs/COST_CARDS.md 第 11 节）：去掉右上角的账号按钮与几行重复的说明；只管板块的人只看本部门的卡（顶栏写部门）；
// 建单时可以设快捷成本卡；历史记录里能修改卡；「转交成本卡」去掉了（出单表发给财务照旧）。
// 2026-12-12：管理者（「成本卡：全部」）顶栏多一个「导入成本卡表」（ImportModal.tsx，docs/COST_CARDS.md 第 12.2 节）。

import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { COST_BOARD_LABELS, costBoardsOf, type CostBoard, type CostCard, type CostCardDay, type CostCardOptions, type CostPriceChange } from '@shared/cost-cards';
import { ERP_MODULES, type ErpOpType } from '@shared/erp';
import { versionText } from '@shared/instance';
import { positionOf } from '@shared/positions';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { InstanceBadge } from '../../components/InstanceTag';
import { LoadFailed } from '../../components/LoadFailed';
import { Notice } from '../../components/ui';
import { api } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { byOwner, CcContext, ccKey, emptyDraft, type CcCtx, type CcView, type Draft, type Owner } from './cc-context';
import { boardCls, CcHost, Ic, useFmt, type IconName } from './cc-kit';
import { CalcView } from './CalcView';
import { HistoryView } from './HistoryView';
import { ImportButton } from './ImportModal';
import { PriceHistView, PriceView } from './PriceViews';
import { TodayView } from './TodayView';
import './cost-cards.css';

const PENDING_TYPES: readonly ErpOpType[] = [
  'cost_card',
  'cost_card_issue',
  'cost_card_void',
  'cost_card_revise',
  'cost_card_quick',
  'cost_item',
  'cost_item_price',
  'cost_item_delete',
  'cost_card_send',
  'cost_card_import',
];

const TABS: Record<CcView, { label: string; icon: IconName }> = {
  calc: { label: '我要建单', icon: 'list' },
  today: { label: '当日汇总', icon: 'bill' },
  history: { label: '历史记录', icon: 'clock' },
  price: { label: '填单换价', icon: 'tag' },
  hist: { label: '价格浮动', icon: 'trend' },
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
  const me = useMemo(() => ({ id: session.staff.id, name: session.staff.displayName, dept: session.staff.position ? positionOf(session.staff.position).department : null }), [session.staff]);
  const canBuild = boards.length > 0;
  const views: CcView[] = [...(canBuild ? (['calc', 'today', 'history'] as const) : []), ...(canPrice ? (['price', 'hist'] as const) : [])];
  // 样稿的「一线简化模式」：只建单的人货架、按钮、字都大一号
  const bizMode = canBuild && !canPrice;

  const [view, setView] = useState<CcView>(views[0]!);
  const [draft, setDraft] = useState<Draft>(() => emptyDraft(boards[0] ?? 'dining'));
  const [shelfQuery, setShelfQuery] = useState('');
  const [quickQuery, setQuickQuery] = useState('');
  const [focusDone, setFocusDone] = useState(false);
  const [todayOwner, setTodayOwner] = useState<Owner>(all ? 'all' : 'mine');
  const [histOwner, setHistOwner] = useState<Owner>(all ? 'all' : 'mine');
  const [histDay, setHistDay] = useState<string | null>(null);
  const [sel, setSel] = useState<Record<number, boolean>>({});
  const selInit = useRef<Owner | null>(null);

  useEffect(() => {
    document.title = `成本卡系统 · ${session.storeName}`;
    return () => {
      document.title = session.storeName;
    };
  }, [session.storeName]);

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
  // 顶栏的范围：全公司（管理者）、部门 · 板块（只管板块的人，第三次开发起按部门看卡）、供应链（外联部）
  const dept = options.data?.dept ?? null;
  const boardNames = boards.map((b) => COST_BOARD_LABELS[b]).join(' · ');
  const scope = all
    ? { cls: boardCls('all'), name: '全公司' }
    : canBuild
      ? { cls: boardCls(boards.length === 1 ? boards[0]! : 'all'), name: dept ? `${dept.name} · ${boardNames}` : boardNames }
      : { cls: boardCls('price'), name: '供应链' };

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
  const items = options.data?.items ?? [];
  const ctx: CcCtx = {
    me,
    all,
    boards,
    canPrice,
    scope,
    today,
    items,
    quicks: options.data?.quicks ?? [],
    dept,
    fmt,
    go,
    refresh,
    drafting: draft.editing ? draft.editing.id : draft.lines.length || draft.name.trim() ? 0 : null,
    edit: (card) => {
      // 删掉了的原料带不进来（货架上没有了）；用量照原卡
      const live = new Set(items.filter((i) => i.board === card.board).map((i) => i.id));
      const lines = card.lines.flatMap((l) => (l.itemId !== null && live.has(l.itemId) ? [{ itemId: l.itemId, qtyMilli: l.qtyMilli }] : []));
      setDraft({
        board: card.board,
        name: card.name,
        lines,
        quick: false,
        editing: { id: card.id, name: card.name, cardNo: card.cardNo, businessDate: card.businessDate, createdBy: card.createdBy, dept: card.dept },
      });
      setShelfQuery('');
      go('calc');
      return card.lines.length - lines.length;
    },
    replaced: (oldId, newId) => setSel(({ [oldId]: was, ...rest }) => (was === undefined ? rest : { ...rest, [newId]: was })),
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
        return (
          <CalcView draft={draft} setDraft={setDraft} shelfQuery={shelfQuery} setShelfQuery={setShelfQuery} quickQuery={quickQuery} setQuickQuery={setQuickQuery} focusName={bizMode && !focusDone} />
        );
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
                <div className="brand-name">成本卡系统</div>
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
                {/* 导入成本卡表（店主 2026-12-12，docs/COST_CARDS.md 第 12.2 节）：只有「成本卡：全部」 */}
                {all ? <ImportButton /> : null}
                <button type="button" className="btn ghost sm exit-btn" title="退出成本卡系统，回到 ERP" onClick={() => navigate('/erp')}>
                  <Ic n="logout" w={2} />
                  退出
                </button>
              </div>
            </header>

            <div className="tabs-wrap">
              <nav className="tabs" aria-label="成本卡的页签">
                {views.map((v) => (
                  <button key={v} type="button" className={cn('tab', view === v && 'on')} aria-current={view === v ? 'page' : undefined} onClick={() => go(v)} data-testid={`cc-tab-${v}`}>
                    <Ic n={TABS[v].icon} />
                    <span>{TABS[v].label}</span>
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
