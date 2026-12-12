// 后台「餐饮」（S5）。菜单配置第 1 批（店主 2026-12-10 MC23、MC24，docs/MENU_CONFIG.md）起三个页签：
//   · 餐饮设置：原来的「餐饮规则」「档口与出品」合在一起，加上从电子菜单挪过来的平板点餐；要「餐饮设置」（和钱有关的几项照旧只有店主）。
//     逐道菜改档口的卡去掉了：档口按分组默认，个别菜在「菜品管理」里单独设。旧地址 /admin/dining/rules、/stations 回到这一页签。
//   · 菜品管理：从前台「餐饮」挪过来（前台的旧地址跳过来），要任一项菜品权限。
//   · 包房菜品管理（店主 2026-12-12，docs/DINING_ROOM_SETS.md 第 4 节）：包房套餐按金额排、人数范围、含的菜；要「餐厅菜品」权限。
//   · 桌台：不洗浴的客人在桌台上用餐、单独结账；停用不删除，正在用餐的桌不能停用（有低消、服务费，照旧「管理价目」）。

import { MAX_SERVICE_FEE_BP, serviceFeeText } from '@shared/table-charges';
import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileUp, Plus } from 'lucide-react';
import { ADMIN_SECTIONS } from '@shared/admin';
import {
  DEFAULT_DINING_RULES,
  diningOutletsOf,
  MAX_STATION_NAME,
  MAX_VOID_FREE_CENTS,
  MAX_TABLE_AREA,
  MAX_TABLE_NAME,
  OWNER_ONLY_DINING_RULES,
  type DiningAdmin,
  type DiningRules,
  type DiningTable,
  type KitchenStation,
  type TablesAdmin,
} from '@shared/dining';
import { MAX_DIRTY_ALERT_MINUTES } from '@shared/frontdesk-v8117';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import { qk } from '../../lib/queries';
import { useCan, useSession } from '../../lib/session';
import { DISH_OUTLET_PERMISSIONS, DISH_PERMISSIONS } from '@shared/dishes';
import type { Permission } from '@shared/permissions';
import { cn, formatDateTime } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, MoneyInput, Notice, PendingBadge, SectionTitle, Segmented, Select, Skeleton } from '../../components/ui';
import { AdminPage } from './AdminShell';
import { SubPane, type SubTab } from '../../components/SubNav';
import { DishesTab } from '../dining/DishesTab';
import { RoomSetsTab } from '../dining/RoomSetsTab';
import { TabletOpsCard } from './TabletOpsCard';
import { RoomOrderConfigCard } from './RoomOrderConfigCard';
import { groupsProblem, OutletGroupsEditor } from './DiningGroupsEditor';
import { GroupStationsCard } from './GroupStationsCard';
import { roomTypeText, RoomTypesCard } from './RoomTypesCard';
import { MAX_RETURN_WINDOW_MINUTES } from '@shared/dining-v8224';
import { MealPeriodsEditor, mealPeriodsProblem } from './MealPeriodsEditor';
import { BuffetTraysCard } from './BuffetTraysCard';
import { useDiningZones, ZonesCard } from './ZonesCard';
import { CategoryRulesCard } from './CategoryRulesCard';
import { PrepItemsCard } from './PrepItemsCard';
import { KitchenPassCard, printerOptionText, printerStateText } from './KitchenPassCard';
import { CupLabelPrinterCard } from './CupLabelPrinterCard';
import { TableImportDialog } from './TableImportDialog';

const adminKey = ['admin', 'dining'] as const;
const useDiningAdmin = () => useQuery({ queryKey: adminKey, queryFn: () => api.get<DiningAdmin>('/api/admin/dining') });
const tablesAdminKey = ['admin', 'dining', 'tables'] as const;
const useTablesAdmin = () => useQuery({ queryKey: tablesAdminKey, queryFn: () => api.get<TablesAdmin>('/api/admin/dining/tables') });

/** 能改档口、传菜单、托盘、备菜的（管理价目，或菜单配置第 1 批起的「餐饮设置」） */
const canStations = (can: (p: Permission) => boolean) => can('catalog.manage') || can('dining.settings');

/** 二级页签（8.0.17；菜单配置第 1 批改成三个）：规则 → 清单，各按自己的权限 */
export function diningAdminTabs(can: (p: Permission) => boolean): SubTab[] {
  return [
    ...(can('settings.manage') || can('catalog.manage') || can('dining.settings') ? [{ key: 'settings', label: '餐饮设置' }] : []),
    ...(DISH_PERMISSIONS.some((p) => can(p)) ? [{ key: 'dishes', label: '菜品管理' }] : []),
    // 餐饮菜单与包房套餐第 2 批（店主 2026-12-12，docs/DINING_ROOM_SETS.md 第 4 节）：包房套餐在餐厅，有「餐厅菜品」权限的进
    ...(can(DISH_OUTLET_PERMISSIONS.restaurant) ? [{ key: 'room-sets', label: '包房菜品管理' }] : []),
    ...(can('settings.manage') || can('catalog.manage') ? [{ key: 'tables', label: '桌台' }] : []),
  ];
}

export function DiningSection() {
  const can = useCan();
  const session = useSession();
  const tabs = diningAdminTabs(can);
  const has = (k: string) => tabs.some((t) => t.key === k);
  return (
    <AdminPage section="dining" description="餐饮设置（出品与桌台规则、档口与出单、传菜单、水吧杯贴、平板点餐）、全部菜品、桌台。" tabs={tabs}>
      {has('settings') && (
        <SubPane tab="settings" className="space-y-5">
          <RulesCard />
          <ZonesCard />
          <CategoryRulesCard />
          <StationsCard />
          <KitchenPassSection />
          <CupLabelPrinterSection />
          <GroupStationsSection />
          <TabletOpsCard />
          <BuffetTraysCard />
          <PrepItemsCard />
          <RoomOrderConfigCard />
        </SubPane>
      )}
      {has('dishes') && (
        <SubPane tab="dishes" lazy>
          {session.dining ? (
            <DishesTab />
          ) : (
            <Notice tone="info" title="餐饮功能没有开启">
              店主在「餐饮设置」里开启餐饮功能后，这里维护菜品。
            </Notice>
          )}
        </SubPane>
      )}
      {has('room-sets') && (
        <SubPane tab="room-sets" lazy>
          {session.dining ? (
            <RoomSetsTab />
          ) : (
            <Notice tone="info" title="餐饮功能没有开启">
              店主在「餐饮设置」里开启餐饮功能后，这里维护包房套餐。
            </Notice>
          )}
        </SubPane>
      )}
      {has('tables') && (
        <SubPane tab="tables" className="space-y-5">
          <RoomTypesSection />
          <TablesCard />
        </SubPane>
      )}
    </AdminPage>
  );
}

/** 餐厅第 2 批：传菜单（不出 / 传菜口 / 区域） */
function KitchenPassSection() {
  const can = useCan();
  const admin = useDiningAdmin();
  if (!admin.data) return <Skeleton className="h-32" />;
  return <KitchenPassCard data={admin.data} queryKey={adminKey} editable={canStations(can)} />;
}

/** 水吧下单自动出杯贴（店主 2026-12-12）：杯贴打到哪台标签机（与传菜单同一个权限） */
function CupLabelPrinterSection() {
  const can = useCan();
  const admin = useDiningAdmin();
  if (!admin.data) return <Skeleton className="h-24" />;
  return <CupLabelPrinterCard data={admin.data} queryKey={adminKey} editable={canStations(can)} />;
}

/** 8.2.4：菜单分组的默认档口与核对列表 */
function GroupStationsSection() {
  const can = useCan();
  const admin = useDiningAdmin();
  if (!admin.data) return <Skeleton className="h-32" />;
  return <GroupStationsCard outlets={diningOutletsOf(admin.data.rules)} stations={admin.data.stations} editable={canStations(can)} />;
}

/** 8.2.4：包房房型 */
function RoomTypesSection() {
  const can = useCan();
  const tables = useTablesAdmin();
  if (!tables.data) return <Skeleton className="h-32" />;
  return <RoomTypesCard data={tables.data} queryKey={tablesAdminKey} editable={can('catalog.manage')} />;
}

function RulesCard() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const admin = useDiningAdmin();
  const [draft, setDraft] = useState<DiningRules | null>(null);
  /** 小额退菜上限的输入（元）；null 为照规则里的值显示 */
  const [freeText, setFreeText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (admin.data && !draft) setDraft(admin.data.rules);
  if (!draft || !admin.data) return <Skeleton className="h-48" />;
  // 菜单配置第 1 批（MC24）：「餐饮设置」能改不碰钱的那些项；和钱有关的（OWNER_ONLY_DINING_RULES）照旧只有店主
  const full = can('settings.manage');
  const editable = full || can('dining.settings');
  const dirty = JSON.stringify(draft) !== JSON.stringify(admin.data.rules);
  const set = (patch: Partial<DiningRules>) => setDraft({ ...draft, ...patch });
  const minutesOk = Number.isInteger(draft.warnMinutes) && draft.warnMinutes >= 1 && draft.warnMinutes <= 180;
  // 8.1.17（BW-2）：待清台多久算久了
  const dirtyOk = Number.isInteger(draft.dirtyAlertMinutes) && draft.dirtyAlertMinutes >= 1 && draft.dirtyAlertMinutes <= MAX_DIRTY_ALERT_MINUTES;
  const freeCents = freeText === null ? draft.voidFreeCents : freeText.trim() === '' ? null : parseYuan(freeText);
  const freeOk = freeCents !== null && freeCents >= 0 && freeCents <= MAX_VOID_FREE_CENTS;
  // 8.2.4：门店的服务费默认（%）、返台时限
  const feeOk = Number.isInteger(draft.serviceFeeBp) && draft.serviceFeeBp >= 0 && draft.serviceFeeBp <= MAX_SERVICE_FEE_BP;
  const returnOk = Number.isInteger(draft.returnWindowMinutes) && draft.returnWindowMinutes >= 1 && draft.returnWindowMinutes <= MAX_RETURN_WINDOW_MINUTES;
  const mapped = admin.data.items.filter((i) => i.stationId !== null && !i.technicianRequired).length;
  // 8.1.39（R4）：菜单的小分类
  const groupsBad = groupsProblem(draft.outletGroups);
  // 8.2.8：餐段与裸票餐费
  const mealsBad = mealPeriodsProblem(draft.mealPeriods);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await api.put<DiningAdmin>('/api/admin/dining/rules', draft);
      qc.setQueryData(adminKey, next);
      setDraft(next.rules);
      setFreeText(null);
      await qc.invalidateQueries({ queryKey: qk.session });
      await qc.invalidateQueries({ queryKey: ['dining'] });
      toast({ tone: 'success', title: '餐饮规则已保存', body: next.rules.enabled ? '主导航有「餐饮」：点单、厨房出品与沽清。' : '餐饮功能已关闭，前台挂账与升级前一样。' });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const row = (label: string, hint: string, control: React.ReactNode, pending = false) => (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
      <div className="min-w-[200px] flex-1">
        <p className="flex items-center gap-2 text-[14px] font-bold">
          {label}
          {pending && <PendingBadge title="按洗浴中心餐厅常见做法先定的默认，待店主确认" />}
        </p>
        <p className="text-[12.5px] text-ink-3">{hint}</p>
      </div>
      {control}
    </div>
  );

  return (
    <Card className="p-5" data-testid="dining-rules-card">
      <SectionTitle aside={!editable ? <Badge>只有店主能改</Badge> : !full && <Badge>和钱有关的几项只有店主能改</Badge>}>出品与桌台规则</SectionTitle>
      {/* 保存的请求在路上时整块锁住：回来以后照服务器存的显示，不会把这期间改的盖掉（docs/VERIFICATION.md R37） */}
      <fieldset disabled={busy} className="m-0 mt-1 min-w-0 divide-y divide-line/70 border-0 p-0">
        {row(
          '餐饮功能',
          `开启后主导航有「餐饮」：服务员按手牌点单，挂了档口的菜下单后到厨房屏。关闭时前台挂账与升级前完全一样。现在有 ${mapped} 道菜挂在档口上。`,
          <Segmented
            ariaLabel="餐饮功能"
            value={draft.enabled ? 'on' : 'off'}
            onChange={(v) => full && set({ enabled: v === 'on' })}
            options={[
              { value: 'off', label: '关闭', disabled: !full },
              { value: 'on', label: '开启', disabled: !full },
            ]}
          />,
        )}
        {row(
          '出餐后要服务员点「上菜」',
          '开启时厨房出餐后菜在「待上菜」，服务员送到客人手上再点「上菜」；关闭后出餐即算上菜。',
          <Segmented
            ariaLabel="出餐后要服务员点上菜"
            value={draft.trackServed ? 'on' : 'off'}
            onChange={(v) => editable && set({ trackServed: v === 'on' })}
            options={[
              { value: 'on', label: '要点上菜', disabled: !editable },
              { value: 'off', label: '出餐即上菜', disabled: !editable },
            ]}
          />,
          true,
        )}
        {row(
          '多久没出餐标红',
          '下单超过这么多分钟还没出餐，厨房屏上标红提醒。',
          <span className="flex shrink-0 items-center gap-2 whitespace-nowrap">
            <Input
              type="number"
              inputMode="numeric"
              min={1}
              max={180}
              value={Number.isNaN(draft.warnMinutes) ? '' : draft.warnMinutes}
              disabled={!editable}
              onChange={(e) => set({ warnMinutes: e.target.value === '' ? NaN : Number(e.target.value) })}
              className="num h-10 w-20"
              aria-label="多久没出餐标红（分钟）"
              data-testid="dining-warn-minutes"
            />
            <span className="text-[13px] text-ink-3">分钟</span>
          </span>,
          true,
        )}
        {row(
          '桌台点单',
          '下架时（默认）点单页只能挂手牌点单，不能开台、点到桌台；已经开着的桌在「桌台账单」里照常结账、退菜。桌台档案照旧（小程序扫码点餐的送餐位置）。',
          <Segmented
            ariaLabel="桌台点单"
            value={draft.tablesEnabled ? 'on' : 'off'}
            onChange={(v) => editable && set({ tablesEnabled: v === 'on' })}
            options={[
              { value: 'off', label: '下架', disabled: !editable },
              { value: 'on', label: '开放', disabled: !editable },
            ]}
          />,
        )}
        {row(
          '餐厅点单必须填桌号',
          '开启后，点单页只刷手牌（没选桌台）的单不能点餐厅的菜，要先选桌台再点，这样才知道客人坐在哪个分区；水吧、果吧在吧台刷手牌点照常，送到客房、按房号点的也照常。关闭（默认）时和原来一样。',
          <Segmented
            ariaLabel="餐厅点单必须填桌号"
            value={draft.requireTable ? 'on' : 'off'}
            onChange={(v) => editable && set({ requireTable: v === 'on' })}
            options={[
              { value: 'off', label: '不要求', disabled: !editable },
              { value: 'on', label: '必须选桌台', disabled: !editable },
            ]}
          />,
        )}
        {row(
          '结账后先待清台',
          '开启时（默认）桌台结完账先是「待清台」，服务员收拾好点「清台」才回到可用，之前不能开台、不能换过去；关闭后结账就空出来（与原来一样）。',
          <Segmented
            ariaLabel="结账后先待清台"
            value={draft.clearAfterCheckout ? 'on' : 'off'}
            onChange={(v) => editable && set({ clearAfterCheckout: v === 'on' })}
            options={[
              { value: 'on', label: '先待清台', disabled: !editable },
              { value: 'off', label: '直接可用', disabled: !editable },
            ]}
          />,
        )}
        {row(
          '维修到点自动恢复',
          '开启时，维修中的桌过了预计恢复时间，系统每分钟替人点「恢复」（桌台记录的经办人写「系统」）；关闭时（默认）格子上标「已过预计恢复时间」、进待办数，等人去点「恢复」。',
          <Segmented
            ariaLabel="维修到点自动恢复"
            value={draft.autoRestore ? 'on' : 'off'}
            onChange={(v) => editable && set({ autoRestore: v === 'on' })}
            options={[
              { value: 'off', label: '等人恢复', disabled: !editable },
              { value: 'on', label: '自动恢复', disabled: !editable },
            ]}
          />,
          true,
        )}
        {row(
          '待清台多久算久了',
          '结账以后待清台超过这么多分钟还没清台，格子上标出来、进待办数。',
          <span className="flex shrink-0 items-center gap-2 whitespace-nowrap">
            <Input
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_DIRTY_ALERT_MINUTES}
              value={Number.isNaN(draft.dirtyAlertMinutes) ? '' : draft.dirtyAlertMinutes}
              disabled={!editable}
              onChange={(e) => set({ dirtyAlertMinutes: e.target.value === '' ? NaN : Number(e.target.value) })}
              className="num h-11 w-20"
              aria-label="待清台多久算久了（分钟）"
              data-testid="dining-dirty-alert-minutes"
            />
            <span className="text-[13px] text-ink-3">分钟</span>
          </span>,
          true,
        )}
        {row(
          '服务费（门店默认）',
          '桌台没单独设服务费的按这个比例收，按这一桌点了、没退、没赠送的菜算（不算房费、低消补足）。默认只用在挂了房型的包房；桌台自己设了比例（含 0）的照桌台的。',
          <span className="flex shrink-0 flex-wrap items-center gap-2 whitespace-nowrap">
            <Input
              type="number"
              inputMode="decimal"
              min={0}
              max={MAX_SERVICE_FEE_BP / 100}
              value={Number.isNaN(draft.serviceFeeBp) ? '' : draft.serviceFeeBp / 100}
              disabled={!full}
              onChange={(e) => set({ serviceFeeBp: e.target.value === '' ? NaN : Math.round(Number(e.target.value) * 100) })}
              className="num h-10 w-20"
              aria-label="服务费门店默认（%）"
              data-testid="dining-service-fee"
            />
            <span className="text-[13px] text-ink-3">%</span>
            <Segmented
              ariaLabel="门店默认服务费用在哪些桌"
              value={draft.serviceFeeScope}
              onChange={(v) => full && set({ serviceFeeScope: v as DiningRules['serviceFeeScope'] })}
              options={[
                { value: 'rooms', label: '只收包房', disabled: !full },
                { value: 'all', label: '所有桌台', disabled: !full },
              ]}
            />
          </span>,
          true,
        )}
        {row(
          '返台时限',
          '包房结账时补了低消、客人还没走（桌台待清台）的，结账后这么多分钟以内可以返台：反结账这张单、回到桌台继续点，补到低消再结。清了台就不能返台。',
          <span className="flex shrink-0 items-center gap-2 whitespace-nowrap">
            <Input
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_RETURN_WINDOW_MINUTES}
              value={Number.isNaN(draft.returnWindowMinutes) ? '' : draft.returnWindowMinutes}
              disabled={!full}
              onChange={(e) => set({ returnWindowMinutes: e.target.value === '' ? NaN : Number(e.target.value) })}
              className="num h-10 w-20"
              aria-label="返台时限（分钟）"
              data-testid="dining-return-window"
            />
            <span className="text-[13px] text-ink-3">分钟</span>
          </span>,
          true,
        )}
        {row(
          '水吧首杯免费',
          '每位客人水吧每个小分类（手作饮料、糖水、调酒……）第一杯自动折掉、小票上标【赠】写原价与实收 0，第二杯起照价收（走场 2026-11-27）。',
          <Segmented
            ariaLabel="水吧首杯免费"
            value={draft.firstCupFree ? 'on' : 'off'}
            onChange={(v) => full && set({ firstCupFree: v === 'on' })}
            options={[
              { value: 'on', label: '首杯免费', disabled: !full },
              { value: 'off', label: '都照价', disabled: !full },
            ]}
          />,
          true,
        )}
        <MealPeriodsEditor value={draft.mealPeriods} saved={admin.data.rules.mealPeriods} onChange={(mealPeriods) => set({ mealPeriods })} timesEditable={editable} pricesEditable={full} />
        <OutletGroupsEditor value={draft.outletGroups} onChange={(outletGroups) => set({ outletGroups })} editable={editable} items={admin.data.items} saved={admin.data.rules.outletGroups} />
        {row(
          '小额退菜上限',
          '单条不超过这个金额的菜，服务员写原因就能直接退；超过的本人点的、规定时间内或经理照旧直接退，其余请值班经理及以上当场授权。填 0 不分级。退菜在「餐饮 → 台账」里按「退菜」看。',
          <span className="w-32 shrink-0">
            <MoneyInput
              value={freeText ?? (draft.voidFreeCents / 100).toString()}
              disabled={!full}
              invalid={!freeOk}
              onChange={(e) => {
                setFreeText(e.target.value);
                const cents = e.target.value.trim() === '' ? null : parseYuan(e.target.value);
                if (cents !== null && cents >= 0 && cents <= MAX_VOID_FREE_CENTS) set({ voidFreeCents: cents });
              }}
              aria-label="小额退菜上限（元）"
              data-testid="dining-void-free"
            />
          </span>,
          true,
        )}
      </fieldset>
      {!minutesOk && <Notice tone="error" title="分钟数要在 1 到 180 之间" className="mt-3" />}
      {!dirtyOk && <Notice tone="error" title={`待清台的分钟数要在 1 到 ${MAX_DIRTY_ALERT_MINUTES} 之间`} className="mt-3" />}
      {!freeOk && <Notice tone="error" title={`小额退菜上限填 0 到 ${formatYuan(MAX_VOID_FREE_CENTS)} 之间的金额`} className="mt-3" />}
      {!feeOk && <Notice tone="error" title={`服务费填 0 到 ${MAX_SERVICE_FEE_BP / 100} 之间的比例`} className="mt-3" />}
      {!returnOk && <Notice tone="error" title={`返台时限填 1 到 ${MAX_RETURN_WINDOW_MINUTES} 分钟`} className="mt-3" />}
      {mealsBad && <Notice tone="error" title={mealsBad} className="mt-3" />}
      {groupsBad && <Notice tone="error" title={groupsBad} className="mt-3" />}
      {error && <Notice tone="error" title={error} className="mt-3" />}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-3">
        <span className="mr-auto text-[12px] text-ink-4">
          {admin.data.rulesUpdatedAt ? `最近由${admin.data.rulesUpdatedBy ?? '系统'}于 ${formatDateTime(admin.data.rulesUpdatedAt)} 修改` : '一直按默认'}
        </span>
        {editable &&
          (draft.trackServed !== DEFAULT_DINING_RULES.trackServed ||
            draft.warnMinutes !== DEFAULT_DINING_RULES.warnMinutes ||
            draft.tablesEnabled !== DEFAULT_DINING_RULES.tablesEnabled ||
            draft.requireTable !== DEFAULT_DINING_RULES.requireTable ||
            draft.clearAfterCheckout !== DEFAULT_DINING_RULES.clearAfterCheckout ||
            draft.autoRestore !== DEFAULT_DINING_RULES.autoRestore ||
            draft.dirtyAlertMinutes !== DEFAULT_DINING_RULES.dirtyAlertMinutes ||
            draft.voidFreeCents !== DEFAULT_DINING_RULES.voidFreeCents) && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                // 小分类不跟着恢复（还有菜在用的改不回去），在上面单独改；只有「餐饮设置」的人恢复时，和钱有关的几项照旧（餐段带着餐费，也照旧）
                const kept = full ? {} : { ...Object.fromEntries(OWNER_ONLY_DINING_RULES.map((k) => [k, draft[k]])), mealPeriods: draft.mealPeriods };
                setDraft({ ...DEFAULT_DINING_RULES, enabled: draft.enabled, outletGroups: draft.outletGroups, groupStations: draft.groupStations, ...kept });
                setFreeText(null);
              }}
            >
              其他规则恢复默认
            </Button>
          )}
        {editable && (
          <Button
            variant="primary"
            loading={busy}
            disabled={!dirty || !minutesOk || !freeOk || !dirtyOk || !feeOk || !returnOk || !!groupsBad || !!mealsBad}
            onClick={save}
            data-testid="dining-rules-save"
          >
            保存餐饮规则
          </Button>
        )}
      </div>
    </Card>
  );
}

function StationsCard() {
  const can = useCan();
  const admin = useDiningAdmin();
  const [editing, setEditing] = useState<KitchenStation | 'new' | null>(null);
  if (!admin.data) return <Skeleton className="h-40" />;
  const editable = canStations(can);
  const stations = stationTree(admin.data.stations);
  const printing = stations.some((s) => s.active && s.printerDeviceId);
  return (
    <Card className="p-5" data-testid="dining-stations">
      <SectionTitle
        aside={
          editable && (
            <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')} data-testid="dining-station-new">
              新建档口
            </Button>
          )
        }
      >
        出品档口
      </SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">厨房按档口分屏（热菜、凉菜、主食、水吧……），每块屏只看自己档口的菜。停用的档口上的菜不再进厨房（照常挂账）；档口不删除，历史出品单照常显示。</p>
      <p className="mt-1 text-[12.5px] text-ink-3">
        档口选了出单打印机，下单后自动出一张厨房单；打印机缺纸、离线时单子先记着，换好纸、恢复后按下单顺序补打，厨房屏顶上会提示哪几张没打出来。
        {can('device.manage') && (
          <>
            {' '}
            打印机在
            <Link to={ADMIN_SECTIONS.devices.path} className="mx-0.5 font-semibold text-pine hover:underline">
              设备
            </Link>
            里添加，通不通在那里点「测试打印」。
          </>
        )}
      </p>
      {printing && admin.data.printMode === 'local' && (
        <Notice tone="warning" title="打印方式是「本机打印」，厨房单不会出纸" className="mt-3" data-testid="dining-stations-local">
          档口配了出单打印机，但门店的打印方式是本机打印：厨房单只在屏上。要出纸单，在
          {can('settings.manage') ? (
            <Link to={ADMIN_SECTIONS.rules.path} className="mx-0.5 font-semibold underline underline-offset-2">
              门店基本规则
            </Link>
          ) : (
            '「门店基本规则」'
          )}
          里把打印方式改成网口打印。
        </Notice>
      )}
      {stations.length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-line-strong px-4 py-8 text-center text-[13px] text-ink-3">还没有档口。{editable ? '点「新建档口」，例如「热菜」「水吧」。' : ''}</p>
      ) : (
        <ul className="mt-3 divide-y divide-line/70 rounded-lg border border-line">
          {stations.map((s) => (
            <li
              key={s.id}
              className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5', s.parentId && 'pl-8', !s.active && 'bg-paper-2/50 opacity-70')}
              data-testid={`dining-station-${s.name}`}
            >
              <span className="min-w-[96px] flex-1 text-[14.5px] font-bold">
                {s.parentId ? <span className="mr-1 font-normal text-ink-4">└</span> : null}
                {s.name}
              </span>
              <StationRole s={s} all={admin.data.stations} />
              <span className="text-[12.5px] text-ink-3">{s.itemCount} 道菜</span>
              <span className="num text-[12px] text-ink-4">排序 {s.sortOrder}</span>
              <StationPrinter s={s} />
              {!s.active && <Badge tone="clay">已停用</Badge>}
              {editable && (
                <Button size="sm" variant="ghost" onClick={() => setEditing(s)}>
                  编辑
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <StationDialog target={editing} onClose={() => setEditing(null)} />
    </Card>
  );
}

/** 档口排成上下级：总档口后面跟着它的分档口（各自按排序） */
function stationTree(list: KitchenStation[]): KitchenStation[] {
  const ids = new Set(list.map((s) => s.id));
  const out: KitchenStation[] = [];
  for (const s of list) {
    if (s.parentId && ids.has(s.parentId)) continue;
    out.push(s, ...list.filter((c) => c.parentId === s.id));
  }
  return out;
}

/** 总档口出总单、分档口一道菜一张（餐厅第 2 批） */
function StationRole({ s, all }: { s: KitchenStation; all: KitchenStation[] }) {
  const parent = s.parentId ? all.find((x) => x.id === s.parentId) : undefined;
  const children = all.filter((x) => x.parentId === s.id && x.active).length;
  // 窄屏上可以折行（档口名长时不撑出行外）
  const wrap = '!h-auto min-h-[22px] !shrink py-0.5 !whitespace-normal';
  if (parent)
    return (
      <Badge tone="neutral" className={wrap}>
        {parent.active ? `分档口 · 属于${parent.name}` : `上级${parent.name}已停用 · 照独立档口出`}
      </Badge>
    );
  if (children > 0)
    return (
      <Badge tone="pine" className={wrap}>
        总档口 · 管 {children} 个分档口
      </Badge>
    );
  return null;
}

/** 档口一行里的出单打印机：没配写「不出纸单」，有问题的标出来（缺纸、离线、停用） */
function StationPrinter({ s }: { s: KitchenStation }) {
  if (!s.printerDeviceId) return <span className="text-[12px] text-ink-4">不出纸单</span>;
  const st = printerStateText({ enabled: s.printerEnabled ?? true, status: s.printerStatus, statusCode: s.printerStatusCode });
  return (
    <span className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-2" data-testid={`dining-station-printer-${s.id}`}>
      出单 {s.printerName}
      <Badge tone={st.ok ? 'pine' : 'clay'}>{st.text}</Badge>
    </span>
  );
}

function StationDialog({ target, onClose }: { target: KitchenStation | 'new' | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const admin = useDiningAdmin();
  const printers = admin.data?.printers ?? [];
  const all = admin.data?.stations ?? [];
  const selfId = target && target !== 'new' ? target.id : null;
  const hasChildren = selfId !== null && all.some((s) => s.parentId === selfId);
  const [name, setName] = useState('');
  const [sortOrder, setSortOrder] = useState('0');
  const [active, setActive] = useState(true);
  const [printer, setPrinter] = useState('');
  const [parent, setParent] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<typeof target>(null);
  if (target !== opened) {
    setOpened(target);
    setName(target && target !== 'new' ? target.name : '');
    setSortOrder(target && target !== 'new' ? String(target.sortOrder) : '0');
    setActive(target && target !== 'new' ? target.active : true);
    setPrinter(target && target !== 'new' && target.printerDeviceId ? String(target.printerDeviceId) : '');
    setParent(target && target !== 'new' && target.parentId ? String(target.parentId) : '');
    setError(null);
  }
  // 能当上级的：启用的、自己没有上级的别的档口（只分一层）；已经选着的照旧列出
  const parents = all.filter((s) => s.id !== selfId && !s.parentId && (s.active || String(s.id) === parent));
  const order = Number(sortOrder);
  const ok = name.trim().length >= 1 && name.trim().length <= MAX_STATION_NAME && Number.isInteger(order) && order >= 0 && order <= 9999;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = { name: name.trim(), sortOrder: order, active, printerDeviceId: printer ? Number(printer) : null, parentId: parent ? Number(parent) : null };
      const next = target === 'new' ? await api.post<DiningAdmin>('/api/admin/dining/stations', body) : await api.put<DiningAdmin>(`/api/admin/dining/stations/${target!.id}`, body);
      qc.setQueryData(adminKey, next);
      void qc.invalidateQueries({ queryKey: ['dining'] });
      toast({ tone: 'success', title: target === 'new' ? `已新建档口「${body.name}」` : '档口已保存' });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={!!target}
      onClose={busy ? () => {} : onClose}
      title={target === 'new' ? '新建出品档口' : '编辑出品档口'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={!ok} onClick={save} data-testid="dining-station-save">
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="档口名称" htmlFor="station-name" hint={`最多 ${MAX_STATION_NAME} 字，例如 热菜、凉菜、水吧`}>
          <Input id="station-name" value={name} maxLength={MAX_STATION_NAME} onChange={(e) => setName(e.target.value)} data-autofocus data-testid="dining-station-name" />
        </Field>
        <Field label="排序" htmlFor="station-order" hint="小的排前面（厨房屏、点单页的顺序）">
          <Input id="station-order" type="number" inputMode="numeric" min={0} max={9999} value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} className="num w-28" />
        </Field>
        <Field
          label="出单打印机"
          htmlFor="station-printer"
          hint={
            printers.length === 0
              ? '还没有小票打印机：先在「设备」里添加网口打印机'
              : '本店的打印机（各店各配）：下单后自动出这个档口的厨房单；缺纸、离线时等恢复后自动补打。水吧杯贴的标签机在本页「水吧杯贴」里另选'
          }
        >
          <Select id="station-printer" value={printer} onChange={(e) => setPrinter(e.target.value)} data-testid="dining-station-printer">
            <option value="">不出纸单（只在厨房屏上）</option>
            {printers.map((p) => (
              <option key={p.id} value={p.id}>
                {printerOptionText(p)}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="上级档口"
          htmlFor="station-parent"
          hint={hasChildren ? '这个档口下面挂着分档口，是总档口，不能再挂到别的档口下面（只分一层）' : '选了上级就是分档口：一道菜出一张分单；上级（总档口）出一张总单，列它和分档口的菜'}
        >
          <Select id="station-parent" value={parent} disabled={hasChildren || busy} onChange={(e) => setParent(e.target.value)} data-testid="dining-station-parent">
            <option value="">没有（独立档口或总档口）</option>
            {parents.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        {target !== 'new' && (
          <Segmented
            ariaLabel="档口状态"
            value={active ? 'on' : 'off'}
            onChange={(v) => setActive(v === 'on')}
            options={[
              { value: 'on', label: '启用' },
              { value: 'off', label: '停用' },
            ]}
          />
        )}
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

/** 桌台：不洗浴的客人在桌台上用餐（开台、点单、单独结账）。按区域分组显示在餐饮「桌台」页 */
function TablesCard() {
  const can = useCan();
  const tables = useTablesAdmin();
  const [editing, setEditing] = useState<DiningTable | 'new' | null>(null);
  /** 2026-12-11：批量导入（下载模板 → 选文件 → 预览 → 导入） */
  const [importing, setImporting] = useState(false);
  if (!tables.data) return <Skeleton className="h-40" />;
  const editable = can('catalog.manage');
  const list = tables.data.tables;
  return (
    <Card className="p-5" data-testid="dining-tables">
      <SectionTitle
        aside={
          editable && (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="ghost" icon={<FileUp className="size-4" />} onClick={() => setImporting(true)} data-testid="dining-table-import">
                批量导入
              </Button>
              <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')} data-testid="dining-table-new">
                新建桌台
              </Button>
            </div>
          )
        }
      >
        桌台
      </SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        不洗浴的客人（只来吃饭）在桌台上开台、点单，单独结账；洗浴客人的菜照常挂在手牌上。可按区域分组（大厅、包间……）。正在用餐的桌不能停用；桌台不删除，历史结账单照常显示桌号。
      </p>
      {list.length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-line-strong px-4 py-8 text-center text-[13px] text-ink-3">
          还没有桌台。{editable ? '点「新建桌台」，例如「A1」「包间 1」；桌多的点「批量导入」，下载模板填好再导进来。' : ''}
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-line/70 rounded-lg border border-line">
          {list.map((t) => (
            <li key={t.id} className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5', !t.active && 'bg-paper-2/50 opacity-70')} data-testid={`dining-table-${t.name}`}>
              <span className="num min-w-[72px] text-[14.5px] font-bold">{t.name}</span>
              <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-3">
                {t.area || '不分区'} · {t.seats} 座{t.minSpend ? ` · 低消 ${formatYuan(t.minSpend)}` : ''}
                {t.serviceFeeBp ? ` · ${serviceFeeText(t.serviceFeeBp)}` : t.serviceFeeBp === 0 ? ' · 不收服务费' : ''}
                {(() => {
                  const rt = tables.data.roomTypes.find((r) => r.id === t.roomTypeId);
                  return rt ? ` · 包房 ${rt.name}（${roomTypeText(rt)}）` : '';
                })()}
              </span>
              <span className="text-[12px] text-ink-4">开台 {t.sessionCount} 次</span>
              <span className="num text-[12px] text-ink-4">排序 {t.sortOrder}</span>
              {!t.active && <Badge tone="clay">已停用</Badge>}
              {editable && (
                <Button size="sm" variant="ghost" onClick={() => setEditing(t)}>
                  编辑
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <TableDialog target={editing} roomTypes={tables.data.roomTypes} onClose={() => setEditing(null)} />
      {editable && <TableImportDialog open={importing} roomTypes={tables.data.roomTypes} queryKey={tablesAdminKey} onClose={() => setImporting(false)} />}
    </Card>
  );
}

function TableDialog({ target, roomTypes, onClose }: { target: DiningTable | 'new' | null; roomTypes: TablesAdmin['roomTypes']; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [area, setArea] = useState('');
  const [seats, setSeats] = useState('4');
  const [sortOrder, setSortOrder] = useState('0');
  const [active, setActive] = useState(true);
  /** 8.1.39：低消（元）、服务费（%） */
  const [minSpend, setMinSpend] = useState('');
  const [feePct, setFeePct] = useState('');
  /** 8.2.4：包房的房型（空为不是包房） */
  const [roomTypeId, setRoomTypeId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<typeof target>(null);
  // 菜单配置第 2 批：分区从「餐饮设置 → 分区」来（停用的不给选新桌；这张桌原来的照列出来）
  const zones = useDiningZones(!!target).data?.zones;
  if (target !== opened && (target === null || zones)) {
    setOpened(target);
    const t = target && target !== 'new' ? target : null;
    setName(t?.name ?? '');
    // 新桌默认排第一的分区（8.1.7，CF5；第 2 批起按分区列表）
    setArea(t ? t.area : (zones?.find((z) => z.active)?.name ?? ''));
    setSeats(String(t?.seats ?? 4));
    setSortOrder(String(t?.sortOrder ?? 0));
    setActive(t?.active ?? true);
    setMinSpend(t?.minSpend ? centsToInput(t.minSpend) : '');
    // 8.2.4：空着为跟门店默认，填 0 为这张桌不收
    setFeePct(t?.serviceFeeBp === null || t?.serviceFeeBp === undefined ? '' : String(t.serviceFeeBp / 100));
    setRoomTypeId(t?.roomTypeId ?? null);
    setError(null);
  }
  const minSpendCents = minSpend.trim() ? parseYuan(minSpend) : 0;
  const feeBp = feePct.trim() ? Math.round(Number(feePct) * 100) : null;
  const chargesOk = minSpendCents !== null && minSpendCents >= 0 && (feeBp === null || (Number.isFinite(feeBp) && feeBp >= 0 && feeBp <= MAX_SERVICE_FEE_BP));
  const seatNum = Number(seats);
  const order = Number(sortOrder);
  const ok =
    name.trim().length >= 1 &&
    name.trim().length <= MAX_TABLE_NAME &&
    area.trim().length <= MAX_TABLE_AREA &&
    Number.isInteger(seatNum) &&
    seatNum >= 1 &&
    seatNum <= 99 &&
    Number.isInteger(order) &&
    order >= 0 &&
    order <= 9999 &&
    chargesOk;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = { name: name.trim(), area: area.trim(), seats: seatNum, sortOrder: order, active, minSpend: minSpendCents ?? 0, serviceFeeBp: feeBp, roomTypeId };
      const next = target === 'new' ? await api.post<TablesAdmin>('/api/admin/dining/tables', body) : await api.put<TablesAdmin>(`/api/admin/dining/tables/${target!.id}`, body);
      qc.setQueryData(tablesAdminKey, next);
      void qc.invalidateQueries({ queryKey: ['dining'] });
      toast({ tone: 'success', title: target === 'new' ? `已新建桌台「${body.name}」` : '桌台已保存' });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={!!target}
      onClose={busy ? () => {} : onClose}
      title={target === 'new' ? '新建桌台' : '编辑桌台'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={!ok} onClick={save} data-testid="dining-table-save">
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="桌号" htmlFor="table-name" hint={`最多 ${MAX_TABLE_NAME} 字，例如 A1、包间 1`}>
          <Input id="table-name" value={name} maxLength={MAX_TABLE_NAME} onChange={(e) => setName(e.target.value)} data-autofocus data-testid="dining-table-name" />
        </Field>
        <Field label="分区" htmlFor="table-area" hint="分区在「餐饮设置 → 分区」里加、改名、排序、开自助餐">
          <Select id="table-area" value={area} onChange={(e) => setArea(e.target.value)} data-testid="dining-table-area">
            {(zones ?? [])
              .filter((z) => z.active || (opened && opened !== 'new' && opened.area === z.name))
              .map((z) => (
                <option key={z.id} value={z.name}>
                  {z.name}
                  {z.active ? '' : '（已停用）'}
                  {z.buffet ? ' · 自助餐' : ''}
                </option>
              ))}
            {/* 区名不在分区列表里的老桌：照旧能留着，改了以后就不再出现（CF5） */}
            {opened && opened !== 'new' && opened.area && !(zones ?? []).some((z) => z.name === opened.area) && <option value={opened.area}>{opened.area}（原区域）</option>}
            <option value="">不分区</option>
          </Select>
        </Field>
        <div className="flex flex-wrap gap-4">
          <Field label="座位" htmlFor="table-seats" hint="1–99，开台时人数默认按座位数">
            <Input id="table-seats" type="number" inputMode="numeric" min={1} max={99} value={seats} onChange={(e) => setSeats(e.target.value)} className="num w-28" data-testid="dining-table-seats" />
          </Field>
          <Field label="排序" htmlFor="table-order" hint="小的排前面">
            <Input id="table-order" type="number" inputMode="numeric" min={0} max={9999} value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} className="num w-28" />
          </Field>
        </div>
        {/* 8.1.39（docs/V8139.md 第 3 节）：包房的低消与服务费；空着为不设 */}
        <div className="flex flex-wrap gap-4">
          <Field label="包房房型" htmlFor="table-room-type" hint="挂了房型就是包房：低消按房型，服务费跟门店默认">
            <Select id="table-room-type" value={roomTypeId ?? ''} onChange={(e) => setRoomTypeId(Number(e.target.value) || null)} className="w-44" data-testid="dining-table-room-type">
              <option value="">不是包房</option>
              {roomTypes
                .filter((r) => r.active || r.id === roomTypeId)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                    {r.active ? '' : '（停用）'}
                  </option>
                ))}
            </Select>
          </Field>
        </div>
        <div className="flex flex-wrap gap-4">
          <Field label="低消（元）" htmlFor="table-min-spend" hint="桌台自己设的优先于房型；菜钱不到低消不能直接结账：补足低消、返台再点或先转挂账；空着为不设">
            <MoneyInput id="table-min-spend" value={minSpend} onChange={(e) => setMinSpend(e.target.value)} className="w-36" data-testid="dining-table-min-spend" />
          </Field>
          <Field label="服务费（%）" htmlFor="table-fee" hint="结账时按没赠送、没退的菜算；空着为跟门店默认，填 0 为不收，最多 30">
            <Input id="table-fee" inputMode="decimal" value={feePct} onChange={(e) => setFeePct(e.target.value)} className="num w-28" data-testid="dining-table-fee" />
          </Field>
        </div>
        {target !== 'new' && (
          <Segmented
            ariaLabel="桌台状态"
            value={active ? 'on' : 'off'}
            onChange={(v) => setActive(v === 'on')}
            options={[
              { value: 'on', label: '启用' },
              { value: 'off', label: '停用' },
            ]}
          />
        )}
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}
