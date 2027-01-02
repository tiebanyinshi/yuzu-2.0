// 平板选桌页（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 第 2 节）：打开就能用，不锁屏、不输密码。服务员用的一屏，走三步——
//   选区域（deskZones.tsx，只有一个能点的直接进）→ 这一餐有两份以上菜单时选菜单（只有一份不问；到了下一餐自己重新配）
//   → 选桌（deskTables.tsx）：空桌填手牌和人数（deskSeat.tsx）马上进菜单；用餐中的桌（deskActions.tsx）继续点餐、员工密码直进、
//   改人数、换手牌、清台。
// 这一屏只有改人数、换手牌、清台写库（deskOps.ts），每次都要当场输点单密码；选桌、填手牌只核对，台是下单那一刻才开的。
// 一分钟没人碰：关掉弹窗、清掉填了一半的，留在原地。从菜单返回来直接到上次那个区域的桌（back）。

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import type { TabletOrdered, TabletZones } from '@shared/emenu-menus';
import { LoadFailed } from '../../components/LoadFailed';
import { api, errorMessage } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { cn } from '../../lib/utils';
import { deskView } from './deskModel';
import { DeskTables } from './deskTables';
import { DeskBar, DeskKey, MenusPage, ZonesPage } from './deskZones';
import { loadDesk, saveDesk, type DeskState, type TableSession } from './store';

/** 多久没人碰就清掉填了一半的（MX17） */
export const DESK_IDLE_MS = 60_000;

export interface DeskPick {
  session: TableSession;
  /** 这张桌从几点开着（空桌为 null）：拿回没下单的菜时用 */
  since: string | null;
  /** 员工密码直进带出来的已下单（输过密码了） */
  ordered?: TabletOrdered;
}

export interface DeskProps {
  /** 从一张桌返回来的：直接到上次那个区域的桌；刚打开的从选区域开始 */
  back: boolean;
  /** 断网、补发、结果待确认、「A1 还有 3 道没下单」：顶上一条，有 onOpen 的能点。calm：只是告诉一声，不用红底 */
  notice?: { text: string; calm?: boolean; onOpen?: () => void } | null;
  /** 手牌和桌都核对过了：马上进菜单 */
  onEnter: (pick: DeskPick) => void;
  /** 断网了、店里有自助桌（ZB21）才给 */
  onOffline?: () => void;
  /** 打开退出界面（它自己问密码） */
  onExit: () => void;
}

export function TableDesk({ back, notice, onEnter, onOffline, onExit }: DeskProps) {
  const [desk, setDesk] = useState(loadDesk);
  const remember = (patch: Partial<DeskState>) => {
    saveDesk(patch);
    setDesk((d) => ({ ...d, ...patch }));
  };
  const [zoneId, setZoneId] = useState(back ? desk.zoneId : null);
  const [asking, setAsking] = useState(false);
  const q = useQuery({ queryKey: ['emenu', 'desk', 'zones'], queryFn: () => api.get<TabletZones>('/api/emenu/zones') });
  // 到了下一餐要知道：一分钟再取一次（后台不取、断网不取）
  useLivePoll(
    async () => {
      await q.refetch({ cancelRefetch: false });
    },
    [],
    { intervalMs: 60_000 },
  );
  const view = q.data ? deskView(q.data, zoneId, desk.picks, asking) : null;
  // 换了一餐要重新选的：选完就不再是「点了换菜单」
  const mealKey = q.data?.meal?.key ?? null;
  useEffect(() => setAsking(false), [mealKey]);

  const meal = q.data?.meal?.name ?? '现在';
  const changeZone = q.data && q.data.zones.length > 1 ? () => setZoneId(null) : undefined;
  const offline = onOffline && (
    <DeskKey variant="accent" onClick={onOffline} testId="emenu-desk-offline">
      断网点餐
    </DeskKey>
  );
  const bar = { onExit, below: !!notice };

  // 平板页整页按设计稿等比缩放（stage.tsx），缩放的那一层里 fixed 不贴屏幕：这一屏挂到 body 上
  return createPortal(
    <div className="fixed inset-0 z-40 flex flex-col overscroll-none bg-paper text-ink" data-testid="emenu-desk" data-view={view?.view ?? 'zones'}>
      {notice && <DeskNotice notice={notice} />}
      {view?.view === 'tables' ? (
        <DeskTables
          key={view.zone.id}
          zone={view.zone}
          menu={view.menu}
          sub={`${view.menu.name} · ${meal}`}
          idleMs={DESK_IDLE_MS}
          noticed={!!notice}
          onEnter={onEnter}
          onChangeZone={changeZone}
          onChangeMenu={view.zone.menus.length > 1 ? () => setAsking(true) : undefined}
          onOffline={onOffline}
          onExit={onExit}
        />
      ) : view?.view === 'menus' ? (
        <>
          <DeskBar title={view.zone.name} titleTestId="emenu-desk-zone-name" sub={`${meal} · 选菜单`} {...bar}>
            {changeZone && (
              <DeskKey onClick={changeZone} testId="emenu-desk-change-zone">
                换区域
              </DeskKey>
            )}
            {offline}
          </DeskBar>
          <MenusPage
            zone={view.zone}
            meal={meal}
            ended={view.ended}
            current={view.current}
            canChangeZone={!!changeZone}
            onPick={(m) => {
              if (mealKey) remember({ picks: { ...desk.picks, [view.zone.id]: { menuId: m.id, meal: mealKey } } });
              setAsking(false);
            }}
          />
        </>
      ) : (
        <>
          <DeskBar title="选区域" {...bar}>
            {offline}
          </DeskBar>
          {q.isError && (
            <LoadFailed className="m-5" title="区域没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} testId="emenu-desk-zones-failed">
              {errorMessage(q.error)}
            </LoadFailed>
          )}
          {q.data ? (
            <ZonesPage
              data={q.data}
              lastId={desk.zoneId}
              onPick={(z) => {
                remember({ zoneId: z.id });
                setAsking(false);
                setZoneId(z.id);
              }}
            />
          ) : (
            !q.isError && (
              <p className="p-5 text-[15px] text-ink-3" role="status" data-testid="emenu-desk-zones-loading">
                {q.isPaused ? '网络断了，连上以后会自动重新取' : '正在取区域…'}
              </p>
            )
          )}
        </>
      )}
    </div>,
    document.body,
  );
}

/** 顶上一条：避开 iPad 的状态栏 */
function DeskNotice({ notice }: { notice: NonNullable<DeskProps['notice']> }) {
  const cls = cn(
    'w-full shrink-0 pt-[max(0.625rem,env(safe-area-inset-top))] pr-[max(1.25rem,env(safe-area-inset-right))] pb-2.5 pl-[max(1.25rem,env(safe-area-inset-left))] text-center text-[15px]',
    notice.calm ? 'bg-pine-tint text-ink' : 'bg-clay text-paper',
  );
  return notice.onOpen ? (
    <button type="button" className={cn('min-h-11 font-semibold', cls)} onClick={notice.onOpen} data-testid="emenu-desk-notice">
      {notice.text}，点这里处理
    </button>
  ) : (
    <p className={cls} role="status" data-testid="emenu-desk-notice">
      {notice.text}
    </p>
  );
}
