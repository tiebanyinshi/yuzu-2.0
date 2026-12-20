// ERP「柚子饭堂」（docs/CANTEEN.md）：今天的概况、饭卡名单、菜单、用餐记录、柚子信箱、门口终端、设置。
// 8.2.47 起员工吃饭（菜单、饭卡码）、跟柚子说都在员工小程序 → 工作台里（柚子饭堂网页停用）；改菜单、核餐、柚子信箱看 WCP 岗位权限。

import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Circle } from 'lucide-react';
import { MEAL_EMOJI, MEAL_LABELS, MEALS, type CanteenOverview, type Meal } from '@shared/canteen';
import { api } from '../../lib/api';
import { useCan } from '../../lib/session';
import { relativeTime } from '../../lib/utils';
import { Badge, Card, Notice, SectionTitle, Segmented, Skeleton } from '../../components/ui';
import { Mascot } from '../../canteen-kit/Mascot';
import { AdminModuleGate, AdminPage } from '../admin/AdminShell';
import { FeedbackTab } from './FeedbackTab';
import { MenusTab } from './MenusTab';
import { RecordsTab } from './RecordsTab';
import { RosterTab } from './RosterTab';
import { SettingsTab } from './SettingsTab';
import { TerminalsTab } from './TerminalsTab';

type Tab = 'today' | 'roster' | 'menus' | 'records' | 'mailbox' | 'terminals' | 'settings';

export const useOverview = (enabled = true) => useQuery({ queryKey: ['canteen', 'overview'], queryFn: () => api.get<CanteenOverview>('/api/erp/canteen/overview'), refetchInterval: 60_000, enabled });

export function CanteenPage() {
  return (
    <AdminPage
      section="canteen"
      description="员工在员工小程序 → 工作台里看菜单、点赞、亮饭卡码、跟柚子说；出品部改菜单、扫码核餐，人事回柚子信箱（按 WCP 岗位权限）。这里管饭卡名单、看用餐记录、回员工的话。"
    >
      {/* 模块关着时不画里面的内容（里面一进来就取数，接口会被拒绝） */}
      <AdminModuleGate section="canteen">
        <CanteenBody />
      </AdminModuleGate>
    </AdminPage>
  );
}

function CanteenBody() {
  const can = useCan();
  const canManage = can('canteen.manage');
  const canMenu = can('canteen.menu');
  const canMailbox = can('canteen.mailbox');
  if (canManage) return <CanteenTabs showAll />;
  // 只有柚子信箱权限的（8.2.44，人事）：只看柚子信箱
  if (!canMenu && canMailbox) return <FeedbackTab />;
  // 只有改菜单权限的（出品部负责人）：只看菜单与开饭时间（如同时有信箱权限也一并显示）
  return <CanteenTabs showAll={false} showMenu={canMenu} showMailbox={canMailbox} />;
}

function CanteenTabs({ showAll, showMenu = true, showMailbox = true }: { showAll: boolean; showMenu?: boolean; showMailbox?: boolean }) {
  // 应用工作台（8.2.42）的「设置」直接打开设置页签：?tab=settings；也认 ?tab=terminals 等别的页签
  const [search] = useSearchParams();
  const asked = search.get('tab');
  const overview = useOverview(showAll);
  const unread = overview.data?.feedbackUnread ?? 0;
  const options: { value: Tab; label: string }[] = showAll
    ? [
        { value: 'today', label: '今天' },
        { value: 'roster', label: '饭卡名单' },
        { value: 'menus', label: '菜单' },
        { value: 'records', label: '用餐记录' },
        { value: 'mailbox', label: unread ? `柚子信箱 · ${unread}` : '柚子信箱' },
        { value: 'terminals', label: '门口终端' },
        { value: 'settings', label: '设置' },
      ]
    : [
        ...(showMenu ? [{ value: 'menus' as const, label: '菜单' }] : []),
        ...(showMenu ? [{ value: 'settings' as const, label: '开饭时间' }] : []),
        ...(showMailbox ? [{ value: 'mailbox' as const, label: '柚子信箱' }] : []),
      ];
  const allowed = options.map((o) => o.value);
  const initialTab: Tab = asked && allowed.includes(asked as Tab) ? (asked as Tab) : (allowed[0] ?? 'menus');
  const [tab, setTab] = useState<Tab>(initialTab);
  const activeTab = allowed.includes(tab) ? tab : initialTab;
  return (
    <div className="space-y-5" data-testid="canteen-page">
      <Segmented<Tab> value={activeTab} onChange={setTab} ariaLabel="柚子饭堂" options={options} />
      {activeTab === 'today' && showAll && <TodayTab go={setTab} />}
      {activeTab === 'roster' && showAll && <RosterTab />}
      {activeTab === 'menus' && (showAll || showMenu) && <MenusTab />}
      {activeTab === 'records' && showAll && <RecordsTab />}
      {activeTab === 'mailbox' && (showAll || showMailbox) && <FeedbackTab />}
      {activeTab === 'terminals' && showAll && <TerminalsTab />}
      {activeTab === 'settings' && (showAll || showMenu) && <SettingsTab mealsOnly={!showAll} />}
    </div>
  );
}

function TodayTab({ go }: { go: (t: Tab) => void }) {
  const q = useOverview();
  const o = q.data;
  if (!o) return q.isError ? <Notice tone="error" title="取不到柚子饭堂的概况" /> : <Skeleton className="h-64" />;
  const meals = o.settings.meals.filter((m) => m.enabled).map((m) => m.meal);
  const steps = [
    { done: o.settings.meals.some((m) => m.enabled), label: '设好开饭时间', detail: meals.map((m) => MEAL_LABELS[m]).join('、') || '一顿都没开', tab: 'settings' as Tab },
    {
      done: o.people.linked > 0,
      label: '员工在员工小程序 → 工作台 → 柚子饭堂里「开通饭卡」（或人事在「WCP 设置 → 员工小程序」里对上）',
      detail: `在用 ${o.people.active} 张饭卡，对上 WCP 账号的 ${o.people.linked} 张`,
      tab: 'roster' as Tab,
    },
  ];
  const ready = steps.every((s) => s.done);
  const maxDay = Math.max(1, ...o.days.map((d) => MEALS.reduce((n, m) => n + d.counts[m], 0)));
  return (
    <div className="space-y-5">
      {!o.codeReady && (
        <Notice tone="warning" title="这台 yuzu 还没配饭卡码的密钥" data-testid="canteen-code-unset">
          员工小程序里的饭卡码、门口终端核餐都要它：部署时设 <code>CANTEEN_CODE_SECRET</code>（至少 32 个字符，docs/CANTEEN.md 第 9 节）。名单可以先在这里准备好。
        </Notice>
      )}
      {!ready && (
        <Card className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center" data-testid="canteen-setup">
          <Mascot mood="wink" pose="point" className="h-28 w-auto shrink-0 self-center" />
          <div className="min-w-0 flex-1">
            <p className="text-[16px] font-bold">开张前还差几步</p>
            <ol className="mt-2 space-y-1.5">
              {steps.map((s) => (
                <li key={s.label} className="flex items-center gap-2 text-[13.5px]">
                  {s.done ? <CheckCircle2 className="size-4 shrink-0 text-pine" /> : <Circle className="size-4 shrink-0 text-ink-4" />}
                  <button type="button" onClick={() => go(s.tab)} className={s.done ? 'text-ink-3' : 'font-semibold text-ink hover:underline'}>
                    {s.label}
                  </button>
                  <span className="truncate text-[12.5px] text-ink-3">{s.detail}</span>
                </li>
              ))}
            </ol>
          </div>
        </Card>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {meals.map((m) => (
          <Card key={m} className={`p-4 ${o.today.current?.meal === m ? 'ring-2 ring-yuzu' : ''}`} data-testid={`canteen-count-${m}`}>
            <p className="text-[13px] font-semibold text-ink-3">
              {MEAL_EMOJI[m]} 今天{MEAL_LABELS[m]}
              {o.today.current?.meal === m && (
                <Badge tone="yuzu" className="ml-1.5">
                  开饭中
                </Badge>
              )}
            </p>
            <p className="num mt-1 text-[30px] leading-none font-bold">{o.today.counts[m]}</p>
            <p className="mt-1 text-[12px] text-ink-3">人</p>
          </Card>
        ))}
      </div>

      <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
        <Card className="p-5">
          <SectionTitle>最近 14 天每天多少人吃饭</SectionTitle>
          <div className="mt-4 flex h-40 items-end gap-1.5" data-testid="canteen-days">
            {o.days.map((d) => {
              const total = MEALS.reduce((n, m) => n + d.counts[m], 0);
              return (
                <div key={d.date} className="flex min-w-0 flex-1 flex-col items-center gap-1" title={`${d.date}：${meals.map((m) => `${MEAL_LABELS[m]} ${d.counts[m]}`).join('，')}`}>
                  <span className="num text-[12px] text-ink-3">{total || ''}</span>
                  <div className="flex w-full flex-col-reverse overflow-hidden rounded-t-md" style={{ height: `${(total / maxDay) * 120}px` }}>
                    {meals.map((m) => (
                      <div key={m} className={MEAL_BAR[m]} style={{ height: `${total ? (d.counts[m] / total) * 100 : 0}%` }} />
                    ))}
                  </div>
                  <span className="num text-[12px] text-ink-3">{Number(d.date.slice(8))}</span>
                </div>
              );
            })}
          </div>
          <div className="mt-3 flex flex-wrap gap-3 text-[12px] text-ink-3">
            {meals.map((m) => (
              <span key={m} className="flex items-center gap-1">
                <span className={`size-2.5 rounded-sm ${MEAL_BAR[m]}`} />
                {MEAL_LABELS[m]}
              </span>
            ))}
          </div>
        </Card>
        <Card className="p-5">
          <SectionTitle>这周最受欢迎的菜</SectionTitle>
          {o.topDishes.length === 0 ? (
            <p className="mt-4 text-[13px] text-ink-3">还没有人点赞。员工在员工小程序的柚子饭堂里给喜欢的菜点 ❤️，这里就会排出来。</p>
          ) : (
            <ol className="mt-3 space-y-2">
              {o.topDishes.map((d, i) => (
                <li key={`${d.date}-${d.meal}-${d.name}`} className="flex items-center gap-3">
                  <span className="num w-5 text-[13px] font-bold text-ink-3">{i + 1}</span>
                  <span className="text-[20px]">{d.emoji}</span>
                  <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{d.name}</span>
                  <span className="text-[12px] text-ink-3">
                    {d.date.slice(5)} {MEAL_LABELS[d.meal]}
                  </span>
                  <Badge tone="clay">❤️ {d.likes}</Badge>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>

      {o.feedbackUnread > 0 && (
        <Card className="flex items-center gap-4 p-4" data-testid="canteen-mailbox-summary">
          <Mascot mood="love" className="h-20 w-auto shrink-0" still />
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-bold">柚子信箱里有 {o.feedbackUnread} 条还没看</p>
            <p className="text-[13px] text-ink-3">员工在「跟柚子说」里写的心愿和碎碎念，回一句话他们就看得到。</p>
          </div>
          <button type="button" onClick={() => go('mailbox')} className="text-[13.5px] font-semibold text-pine hover:underline">
            去看看
          </button>
        </Card>
      )}

      <Card className="p-5">
        <SectionTitle
          aside={
            <span className="text-[12.5px] text-ink-3">
              饭卡：在用 {o.people.active} 张，对上 WCP 账号的 {o.people.linked} 张
            </span>
          }
        >
          今天刚打卡的
        </SectionTitle>
        {o.today.recent.length === 0 ? (
          <p className="mt-4 text-[13px] text-ink-3">今天还没有人打卡</p>
        ) : (
          <ul className="mt-3 grid gap-x-6 gap-y-2 sm:grid-cols-2">
            {o.today.recent.slice(0, 12).map((r) => (
              <li key={r.id} className={`flex items-center gap-2.5 text-[13.5px] ${r.voidedAt ? 'opacity-50' : ''}`}>
                <span className="text-[20px]">{r.avatar}</span>
                <span className={`font-semibold ${r.voidedAt ? 'line-through' : ''}`}>{r.name}</span>
                <span className="num text-ink-3">{r.empNo}</span>
                <span className="ml-auto text-ink-3">
                  {MEAL_LABELS[r.meal as Meal]} · {relativeTime(r.scannedAt)}
                  {r.method === 'manual' && ' · 手动'}
                  {r.method === 'face' && ' · 刷脸'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

const MEAL_BAR: Record<Meal, string> = { breakfast: 'bg-yuzu', lunch: 'bg-pine', dinner: 'bg-ember', supper: 'bg-lake' };
