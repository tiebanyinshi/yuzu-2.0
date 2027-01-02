import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type { StoreBrief } from '@shared/stores';
import { KeyRound, Search, ShieldCheck, TabletSmartphone, UserPlus, UtensilsCrossed, X } from 'lucide-react';
import { DUTY_LABELS, ROLE_HINTS, ROLE_LABELS } from '@shared/labels';
import { ALL_PERMISSIONS, PERMISSION_LABELS, dutyConflict, type Permission, type Role } from '@shared/permissions';
import {
  ADMIN_LEVEL_LABELS,
  hasAllPermissions,
  isCustomPosition,
  PERMISSION_COLUMN,
  PERMISSION_COLUMNS,
  positionDefaults,
  positionLabel,
  positionOf,
  positionsOfDepartment,
  setCustomDepartmentNames,
  type PositionDepartment,
  type PositionKey,
} from '@shared/positions';
import type { EditablePosition, RolePermissionMatrix } from '@shared/admin';
import { EMP_NO_PATTERN, flattenOrgTree, PHONE_PATTERN, type OrgDepartmentBrief } from '@shared/oa';
import { QUICK_AUTH_ENABLED } from '@shared/grants';
import type { StaffRecord } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import { qk, useStaff } from '../../lib/queries';
import { useCan, useSession } from '../../lib/session';
import { avatarTone, cn, relativeTime } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, Segmented, Select, Skeleton } from '../../components/ui';
import { useDepartments } from '../inventory/queries';
import { StaffAuthDialog } from './StaffAuthDialog';
import { useDebounced } from '../../lib/useDebounced';
import { OnOffSwitch, optionList, DialogActions } from './formParts';
import { useSaving } from './useSaving';

/** 专用账号（8.1.18，GW3）：不是组织里的岗位，照旧按旧岗位建 */
const SPECIAL_ROLES = ['tablet', 'other_store', 'designer', 'room_terminal'] as const;
type SpecialRole = (typeof SPECIAL_ROLES)[number];
const isSpecial = (r: Role): r is SpecialRole => (SPECIAL_ROLES as readonly Role[]).includes(r);

/** 员工名单上的岗位徽章：新岗位显示岗位名与管理员级别；老账号显示旧岗位 */
function PositionBadges({ s }: { s: StaffRecord }) {
  if (s.position) {
    const def = positionOf(s.position);
    const extra = s.permissionAdjust.add.length + s.permissionAdjust.remove.length;
    return (
      <>
        <Badge tone={def.level === 'super' ? 'pine' : def.level === 'senior' ? 'yuzu' : 'neutral'}>{def.title}</Badge>
        <Badge tone="lake">{ADMIN_LEVEL_LABELS[def.level]}</Badge>
        {extra > 0 && <Badge tone="moss">个人微调 {extra} 项</Badge>}
        {s.positionChosenAt && s.active && (
          <span title="老账号第一次登录自己选的岗位，请核对；在「编辑」里改了岗位以后不再标">
            <Badge tone="ember">自选岗位</Badge>
          </span>
        )}
      </>
    );
  }
  // 店主账号就是总裁（迁移时定成总裁；演示库、脚本建的店主账号没写岗位，也按总裁显示）
  if (s.role === 'owner') {
    return (
      <>
        <Badge tone="pine">总裁</Badge>
        <Badge tone="lake">{ADMIN_LEVEL_LABELS.super}</Badge>
      </>
    );
  }
  return (
    <>
      <Badge
        tone={s.role === 'backoffice' || s.role === 'other_store' ? 'lake' : s.role === 'clerk' || s.role === 'tablet' || s.role === 'room_terminal' ? 'neutral' : 'yuzu'}
        icon={s.role === 'tablet' || s.role === 'room_terminal' ? <TabletSmartphone className="size-3" /> : undefined}
      >
        {isSpecial(s.role) ? ROLE_LABELS[s.role] : `旧岗位：${ROLE_LABELS[s.role]}`}
      </Badge>
      {s.duties.map((d) => (
        <Badge key={d} tone="moss">
          {DUTY_LABELS[d].title}
        </Badge>
      ))}
      {s.needsPosition && s.active && <Badge tone="ember">待本人选新岗位</Badge>}
    </>
  );
}

/** 组织架构的部门树（员工账号的部门筛选、添加员工选部门用）；顺手记下新建部门的名字，岗位名跟着显示（8.2.41） */
function useStaffDepartments() {
  const q = useQuery({ queryKey: [...qk.staff, 'departments'], queryFn: () => api.get<OrgDepartmentBrief[]>('/api/staff/departments') });
  if (q.data) setCustomDepartmentNames(q.data);
  return q;
}

/** 搜索命中的关键词标出来（WCP RD-03 加分项；不分大小写） */
function Hit({ text, q }: { text: string; q: string }) {
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-xs bg-yuzu/40 text-inherit">{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  );
}

export function StaffTab() {
  const session = useSession();
  const can = useCan();
  // 部门负责人（8.1.18，GW6）只管本部门的「员工」岗位：不能生成点单密码、改门店、个人微调
  const manageAll = can('staff.manage');
  const staff = useStaff();
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<StaffRecord | 'new' | null>(null);
  // 直达某个人的档案编辑（8.2.32 R7：采购商城「去补齐」所属部门）：?edit=<员工>&back=<回到哪一页>，存好或关掉以后回去
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const editId = Number(params.get('edit')) || null;
  const back = params.get('back');
  const opened = useRef(false);
  useEffect(() => {
    if (!editId || opened.current || !staff.data) return;
    const target = staff.data.find((x) => x.id === editId);
    if (target) {
      opened.current = true;
      setEditing(target);
    }
  }, [editId, staff.data]);
  // 部门筛选 + 姓名 / 账号模糊搜索（WCP RD-03）：两个条件叠加、服务端过滤；输入停 300 毫秒或按回车就搜
  const [text, setText] = useState('');
  const [entered, setEntered] = useState<string | null>(null);
  const [dept, setDept] = useState('');
  const typed = useDebounced(text, 300);
  const q = (entered === text ? text : typed).trim();
  const filtering = q !== '' || dept !== '';
  const depts = useStaffDepartments();
  const filtered = useQuery({
    queryKey: [...qk.staff, 'filter', q, dept],
    queryFn: () => api.get<StaffRecord[]>(`/api/staff?${new URLSearchParams({ ...(q ? { q } : {}), ...(dept ? { dept } : {}) }).toString()}`),
    enabled: filtering,
    placeholderData: keepPreviousData,
  });
  const list = filtering ? filtered : staff;
  const clearFilters = () => {
    setText('');
    setEntered(null);
    setDept('');
  };
  const [secret, setSecret] = useState<{ name: string; password: string; kind: 'password' | 'pin' } | null>(null);
  const [resetting, setResetting] = useState<StaffRecord | null>(null);
  // 点单密码（8.0.10，docs/EMENU.md）：服务员在点餐平板上确认下单用的 6 位数字，系统生成、只显示一次
  const [pinTarget, setPinTarget] = useState<StaffRecord | null>(null);
  const [pinBusy, setPinBusy] = useState(false);
  // 当场授权的授权密码与权限卡（8.3.29，I17）
  const [authTarget, setAuthTarget] = useState<StaffRecord | null>(null);

  const reset = async (s: StaffRecord) => {
    try {
      const r = await api.post<{ temporaryPassword: string }>(`/api/staff/${s.id}/reset-password`);
      setResetting(null);
      setSecret({ name: s.displayName, password: r.temporaryPassword, kind: 'password' });
      void qc.invalidateQueries({ queryKey: qk.staff });
    } catch (err) {
      toast({ tone: 'error', title: errorMessage(err) });
    }
  };

  const makePin = async (s: StaffRecord) => {
    setPinBusy(true);
    try {
      const r = await api.post<{ pin: string }>(`/api/staff/${s.id}/order-pin`);
      setPinTarget(null);
      setSecret({ name: s.displayName, password: r.pin, kind: 'pin' });
      void qc.invalidateQueries({ queryKey: qk.staff });
    } catch (err) {
      toast({ tone: 'error', title: errorMessage(err) });
    } finally {
      setPinBusy(false);
    }
  };

  const clearPin = async (s: StaffRecord) => {
    setPinBusy(true);
    try {
      await api.post(`/api/staff/${s.id}/order-pin/clear`);
      setPinTarget(null);
      toast({ tone: 'success', title: `已收回 ${s.displayName} 的点单密码` });
      void qc.invalidateQueries({ queryKey: qk.staff });
    } catch (err) {
      toast({ tone: 'error', title: errorMessage(err) });
    } finally {
      setPinBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-ink-3">
          {manageAll
            ? '每位员工使用自己的账号，登录账号就是手机号，所有余额与库存操作都记录经办人。新建账号填手机号、姓名、工号，先选部门、再选岗位，系统按岗位套用管理员级别与权限。停用后立即退出登录。'
            : `您是${positionLabel(session.staff.position)}：这里只列本部门「员工」岗位的账号，可以新建、编辑、停用、重置密码。`}
        </p>
        {(() => {
          const conflicts = (staff.data ?? []).filter((s) => s.active && !s.position && dutyConflict(s.role, s.duties));
          return conflicts.length > 0 ? (
            <Notice tone="warning" title={`${conflicts.length} 名员工的职责跨了组，请改成一组（仓库、采购、部门、财务、负责人不兼任）`} className="w-full">
              {conflicts.map((s) => `${s.displayName}（${dutyConflict(s.role, s.duties)}）`).join('、')}。不改也照常能用，但下次保存这名员工时要先改成一组。
            </Notice>
          ) : null;
        })()}
        <Button variant="primary" size="sm" icon={<UserPlus className="size-4" />} onClick={() => setEditing('new')}>
          添加员工
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2" data-testid="staff-filters">
        <Select className="w-auto min-w-40" value={dept} onChange={(e) => setDept(e.target.value)} aria-label="部门筛选" data-testid="staff-filter-dept">
          <option value="">全部部门</option>
          {optionList(flattenOrgTree(depts.data ?? []), ({ dept: d, depth }) => [d.key, `${'　'.repeat(depth)}${d.name}`])}
        </Select>
        <div className="relative min-w-48 flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-4" aria-hidden />
          <Input
            className="pl-9"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') setEntered(text);
            }}
            placeholder="搜姓名、手机号或工号"
            aria-label="搜姓名、手机号或工号"
            maxLength={40}
            data-testid="staff-filter-q"
          />
        </div>
        {filtering && (
          <Button size="sm" variant="ghost" icon={<X className="size-4" />} onClick={clearFilters} data-testid="staff-filter-clear">
            清空筛选
          </Button>
        )}
        {filtering && list.data && (
          <span className="text-[13px] text-ink-3" data-testid="staff-filter-count">
            找到 {list.data.length} 个账号
          </span>
        )}
      </div>
      {filtering && list.data?.length === 0 ? (
        <EmptyState
          title="未找到匹配的员工账号"
          description="换个关键词，或选「全部部门」再找"
          art="search"
          className="rounded-lg border border-dashed border-line-strong"
          testId="staff-filter-empty"
          action={
            <Button size="sm" variant="secondary" onClick={clearFilters} data-testid="staff-filter-empty-clear">
              清空搜索
            </Button>
          }
        />
      ) : (
        <Card className="divide-y divide-line/70" data-testid="staff-list">
          {list.isPending
            ? [0, 1, 2].map((i) => <Skeleton key={i} className="m-3 h-12" />)
            : list.data?.map((s) => (
                <div key={s.id} className={cn('flex flex-wrap items-center gap-3 px-4 py-3', !s.active && 'opacity-55')}>
                  <span className={cn('flex size-10 items-center justify-center rounded-full text-[15px] font-bold', avatarTone(s.id))}>{s.displayName.slice(0, 1)}</span>
                  <div className="min-w-[140px] flex-1">
                    <p className="flex items-center gap-2 text-[14.5px] font-bold" data-testid={`staff-row-${s.username}`}>
                      <Hit text={s.displayName} q={q} />
                      {s.id === session.staff.id && <span className="text-[12px] font-semibold text-ink-3">（我）</span>}
                    </p>
                    <p className="num text-[12.5px] text-ink-3">
                      <Hit text={s.username} q={q} />
                      {s.empNo && (
                        <>
                          {' · 工号 '}
                          <Hit text={s.empNo} q={q} />
                        </>
                      )}{' '}
                      · 上次登录 {relativeTime(s.lastLoginAt)}
                    </p>
                  </div>
                  <span className="flex flex-wrap gap-1" data-testid={`staff-position-${s.username}`}>
                    <PositionBadges s={s} />
                  </span>
                  {s.departmentName && <span className="text-[12.5px] text-ink-2">领料小仓：{s.departmentName}</span>}
                  {!s.active && <Badge tone="clay">已停用</Badge>}
                  {s.active && !s.position && dutyConflict(s.role, s.duties) && <Badge tone="ember">职责跨组</Badge>}
                  {s.mustChangePassword && s.active && <Badge tone="yuzu">待首次改密</Badge>}
                  {s.orderPinSetAt && s.active && (
                    <span data-testid={`staff-pin-badge-${s.username}`}>
                      <Badge tone="moss">有点单密码</Badge>
                    </span>
                  )}
                  {(s.authPinSetAt || s.hasAuthCard) && s.active && (
                    <span data-testid={`staff-auth-badge-${s.username}`}>
                      <Badge tone="moss">{s.authPinSetAt && s.hasAuthCard ? '有授权密码与权限卡' : s.authPinSetAt ? '有授权密码' : '有权限卡'}</Badge>
                    </span>
                  )}
                  <div className="flex gap-1.5">
                    {/* 只对同时具备「餐饮点单」与「前台挂账」权限的在职员工显示入口；已生成过旧密码的保留入口以便收回 */}
                    {manageAll && s.active && s.role !== 'tablet' && s.role !== 'room_terminal' && (s.canOrderPin || !!s.orderPinSetAt) && (
                      <Button size="sm" variant="ghost" icon={<UtensilsCrossed className="size-3.5" />} onClick={() => setPinTarget(s)} data-testid={`staff-pin-${s.username}`}>
                        点单密码
                      </Button>
                    )}
                    {/* 快捷授权关着（CQ4，8.3.50）时只给还有授权密码、权限卡的人留入口（收回、解绑） */}
                    {manageAll && s.role !== 'tablet' && s.role !== 'room_terminal' && (QUICK_AUTH_ENABLED ? s.active || s.hasAuthCard : !!s.authPinSetAt || s.hasAuthCard) && (
                      <Button size="sm" variant="ghost" icon={<ShieldCheck className="size-3.5" />} onClick={() => setAuthTarget(s)} data-testid={`staff-auth-${s.username}`}>
                        授权
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" icon={<KeyRound className="size-3.5" />} onClick={() => setResetting(s)}>
                      重置密码
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => setEditing(s)}>
                      编辑
                    </Button>
                  </div>
                </div>
              ))}
        </Card>
      )}

      <StaffDialog
        target={editing}
        manageAll={manageAll}
        myPosition={session.staff.position}
        onClose={() => {
          setEditing(null);
          if (opened.current && back?.startsWith('/') && !back.startsWith('//')) navigate(back);
        }}
        onCreated={(name, password) => setSecret({ name, password, kind: 'password' })}
      />

      <Dialog
        open={!!resetting}
        onClose={() => setResetting(null)}
        title="重置密码"
        description={resetting ? `${resetting.displayName}（${resetting.username}）` : ''}
        footer={<DialogActions onCancel={() => setResetting(null)} onConfirm={() => resetting && void reset(resetting)} label="生成临时密码" cancelVariant="secondary" />}
      >
        <p className="text-[14px] text-ink-2">将生成一个临时密码，并让该员工在所有设备上退出登录。员工用临时密码登录后需要设置新密码。</p>
      </Dialog>

      <Dialog
        open={!!pinTarget}
        onClose={() => setPinTarget(null)}
        title="点单密码"
        description={pinTarget ? `${pinTarget.displayName}（${pinTarget.username}）` : ''}
        footer={
          <>
            <Button variant="secondary" onClick={() => setPinTarget(null)}>
              取消
            </Button>
            {pinTarget?.orderPinSetAt && (
              <Button variant={pinTarget.canOrderPin ? 'secondary' : 'primary'} loading={pinBusy} onClick={() => pinTarget && clearPin(pinTarget)} data-testid="staff-pin-clear">
                收回
              </Button>
            )}
            {pinTarget?.canOrderPin && (
              <Button variant="primary" loading={pinBusy} onClick={() => pinTarget && makePin(pinTarget)} data-testid="staff-pin-make">
                {pinTarget.orderPinSetAt ? '重新生成' : '生成点单密码'}
              </Button>
            )}
          </>
        }
      >
        <div className="space-y-2 text-[14px] text-ink-2">
          <p>点单密码是 6 位数字：客人在餐桌的平板上选好菜，服务员输自己的点单密码确认下单，这一单记在这位服务员名下。</p>
          {pinTarget && !pinTarget.canOrderPin ? (
            <p className="text-clay">这位员工当前的岗位与权限不同时具备「餐饮点单」和「前台挂账」，现有密码在平板上无法使用，可直接收回。</p>
          ) : (
            <p>
              {pinTarget?.orderPinSetAt
                ? `现在的密码是 ${relativeTime(pinTarget.orderPinSetAt)}生成的。重新生成后旧密码马上失效；收回后这位员工不能在平板上确认下单。`
                : '密码由系统生成、只显示一次，请当面告诉本人；本人登录后也能在「修改密码」页自己重新生成。'}
            </p>
          )}
          <p className="text-[12.5px] text-ink-3">岗位要有「餐饮点单」和「前台挂账」两项权限，点单密码才用得上（见「岗位权限」）。</p>
        </div>
      </Dialog>

      <StaffAuthDialog target={authTarget} onClose={() => setAuthTarget(null)} />

      <Dialog
        open={!!secret}
        onClose={() => setSecret(null)}
        title={secret?.kind === 'pin' ? '点单密码' : '临时密码'}
        description="只显示这一次，请当面告知员工。"
        footer={
          <Button variant="primary" onClick={() => setSecret(null)}>
            我已告知
          </Button>
        }
      >
        <div className="rounded-lg border border-dashed border-pine/40 bg-pine-tint px-4 py-5 text-center">
          <p className="text-[13px] text-ink-2">
            {secret?.name} 的{secret?.kind === 'pin' ? '点单密码' : '临时密码'}
          </p>
          <p className="num mt-2 text-[26px] font-bold tracking-wider text-pine select-all" data-testid="staff-secret">
            {secret?.password}
          </p>
        </div>
      </Dialog>
    </div>
  );
}

function StaffDialog({
  target,
  manageAll,
  myPosition,
  onClose,
  onCreated,
}: {
  target: StaffRecord | 'new' | null;
  manageAll: boolean;
  myPosition: PositionKey | null;
  onClose: () => void;
  onCreated: (name: string, password: string) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const isNew = target === 'new';
  const existing = target && target !== 'new' ? target : null;
  // 负责人只能建、改本部门的「员工」岗位
  const leadPosition: PositionKey | null = !manageAll && myPosition && myPosition !== 'president' && myPosition !== 'gmo' ? (`${positionOf(myPosition).department}.staff` as PositionKey) : null;
  const [username, setUsername] = useState('');
  const [name, setName] = useState('');
  // 手机号（就是登录账号）与工号（8.2.41，店主 2026-11-30「账号信息不可以随便起，只能是手机号，然后姓名，工号」）
  const [phone, setPhone] = useState('');
  const [empNo, setEmpNo] = useState('');
  const [kind, setKind] = useState<'org' | 'special'>('org');
  const [dept, setDept] = useState<PositionDepartment | ''>('');
  // 部门：组织架构里的（含新建的部门，8.2.41）；公司选了就是总裁
  const deptTree = useStaffDepartments();
  const deptOptions = flattenOrgTree((deptTree.data ?? []).filter((d) => manageAll || d.key !== 'company'));
  const [position, setPosition] = useState<PositionKey | null>(null);
  const [special, setSpecial] = useState<SpecialRole>('tablet');
  const [adjust, setAdjust] = useState<{ add: Permission[]; remove: Permission[] }>({ add: [], remove: [] });
  const [showAdjust, setShowAdjust] = useState(false);
  // 领料小仓（原「所属部门」，v0.7.8）：部门申购只能给它提需求单；读不到部门列表时不改原来的设置
  const departments = useDepartments(true);
  // 没动过的跟着岗位走（docs/DEPT_ORG.md，和服务端同一条规则）：新账号是岗位所在部门的小仓；改了岗位、原来用的就是原部门的（或没设）跟着换
  const [pickedDept, setPickedDept] = useState<number | null | undefined>(undefined);
  const [active, setActive] = useState(true);
  // 挂哪几家门店（8.0.22）：只有一家店时不显示；总裁不用挂（所有门店都能进）
  const storesQ = useQuery({
    queryKey: ['staff', 'stores', existing?.id ?? 0],
    queryFn: () => api.get<{ storeIds: number[]; stores: StoreBrief[] }>(`/api/staff/${existing!.id}/stores`),
    enabled: !!existing && manageAll,
  });
  // 岗位按后台调整以后的权限（个人微调在它的基础上增减）
  const matrix = useQuery({ queryKey: ['admin', 'permissions'], queryFn: () => api.get<RolePermissionMatrix>('/api/admin/permissions'), enabled: manageAll && !!target });
  const [storeIds, setStoreIds] = useState<number[] | null>(null);
  const role: Role = kind === 'special' ? special : position ? positionOf(position).legacyRole : (existing?.role ?? 'clerk');
  const shownStores = storesQ.data && storesQ.data.stores.length > 1 && role !== 'owner' ? storesQ.data.stores : null;
  const { busy: saving, error, setError, run } = useSaving();
  const [lastTarget, setLastTarget] = useState<typeof target>(null);
  const [askSwitch, setAskSwitch] = useState<{ dept: PositionDepartment | ''; position: PositionKey | null } | null>(null);

  if (target !== lastTarget) {
    setLastTarget(target);
    setUsername(existing?.username ?? '');
    setName(existing?.displayName ?? '');
    setPhone(existing?.phone ?? '');
    setEmpNo(existing?.empNo ?? '');
    const p = existing?.position ?? leadPosition;
    setKind(existing && !existing.position && isSpecial(existing.role) ? 'special' : 'org');
    setSpecial(existing && isSpecial(existing.role) ? existing.role : 'tablet');
    setPosition(p);
    setDept(p ? positionOf(p).department : '');
    setAdjust(existing?.permissionAdjust ?? { add: [], remove: [] });
    setShowAdjust(false);
    setAskSwitch(null);
    setPickedDept(undefined);
    setActive(existing?.active ?? true);
    setStoreIds(null);
    setError(null);
  }

  // 换部门 / 岗位：权限跟着换成新岗位的；给这个人逐项微调过的（换岗位就不再适用），先问是否放弃（回测整改 P06，回测 5-1）
  const applySwitch = (d: PositionDepartment | '', p: PositionKey | null) => {
    setDept(d);
    setPosition(p);
    setAdjust({ add: [], remove: [] });
    setAskSwitch(null);
  };
  const requestSwitch = (d: PositionDepartment | '', p: PositionKey | null) => {
    if (p === position && d === dept) return;
    if (adjust.add.length + adjust.remove.length > 0) setAskSwitch({ dept: d, position: p });
    else applySwitch(d, p);
  };
  // 选了部门先落在「员工」上（财务部另有库管，排在员工后面，不默认选它）
  const pickDept = (d: PositionDepartment | '') => requestSwitch(d, d ? (positionsOfDepartment(d).find((k) => k.endsWith('.staff')) ?? positionsOfDepartment(d).at(-1) ?? null) : null);
  // 岗位权限（模板 + 后台按岗位的调整）；拿不到后台调整时按模板。总裁、技术支持部固定全部权限
  const positionPerms: Permission[] = position
    ? hasAllPermissions(position)
      ? [...ALL_PERMISSIONS]
      : (matrix.data?.positions.effective[position as EditablePosition] ?? positionDefaults(position, ALL_PERMISSIONS))
    : [];
  const effective = new Set(positionPerms);
  for (const p of adjust.remove) effective.delete(p);
  for (const p of adjust.add) effective.add(p);
  const toggle = (p: Permission, on: boolean) => {
    const inBase = positionPerms.includes(p);
    setAdjust((a) => ({
      add: on && !inBase ? [...a.add.filter((x) => x !== p), p] : a.add.filter((x) => x !== p),
      remove: !on && inBase ? [...a.remove.filter((x) => x !== p), p] : a.remove.filter((x) => x !== p),
    }));
  };

  const homeOf = (p: PositionKey | null) => (p && departments.data?.find((d) => d.active && d.orgKey === positionOf(p).department)?.id) || null;
  const nextPosition = kind === 'special' ? null : position;
  const kept = existing?.departmentId ?? null;
  const followsPosition = !existing || (nextPosition !== existing.position && (kept === null || kept === homeOf(existing.position)));
  const departmentId = pickedDept !== undefined ? pickedDept : followsPosition ? homeOf(nextPosition) : kept;

  const body = () => {
    if (kind === 'special') return { role: special, duties: [] };
    if (!position) throw new Error('请选择部门与岗位');
    return { position, ...(manageAll && !hasAllPermissions(position) ? { permissionAdjust: adjust } : {}) };
  };
  // 组织里的账号：手机号（登录账号）、工号；改了才发（与组织架构的员工档案是同一份，带档案的版本）
  const profileBody = () => {
    const p = phone.trim();
    const e = empNo.trim();
    if (!PHONE_PATTERN.test(p)) throw new Error('手机号为 11 位数字');
    if (e && !EMP_NO_PATTERN.test(e)) throw new Error('工号为 1–20 位字母、数字、- 或 _');
    return { phone: p, empNo: e || null };
  };

  const save = () =>
    run(async () => {
      if (isNew) {
        const r = await api.post<{ temporaryPassword: string }>('/api/staff', {
          // 专用账号（平板、他店、设计师）照旧起账号名；组织里的账号登录账号就是手机号
          ...(kind === 'special' ? { username } : profileBody()),
          displayName: name,
          ...body(),
          ...(pickedDept !== undefined ? { departmentId: pickedDept } : {}),
        });
        onCreated(name, r.temporaryPassword);
      } else if (existing) {
        // 没改就不发（总裁等老账号没有手机号的，空着照常能保存别的）
        const profileChanged = editProfile && (phone.trim() !== (existing.phone ?? '') || (empNo.trim() || null) !== existing.empNo);
        const profile = profileChanged ? profileBody() : null;
        await api.put(`/api/staff/${existing.id}`, {
          displayName: name,
          ...body(),
          active,
          ...(pickedDept !== undefined ? { departmentId: pickedDept } : {}),
          ...(profileChanged ? { ...profile, profileVersion: existing.profileVersion } : {}),
        });
        if (shownStores && storeIds && storeIds.join(',') !== storesQ.data!.storeIds.join(',')) {
          await api.put(`/api/staff/${existing.id}/stores`, { storeIds });
          void qc.invalidateQueries({ queryKey: ['staff', 'stores', existing.id] });
        }
        toast({ tone: 'success', title: '已保存' });
      }
      void qc.invalidateQueries({ queryKey: qk.staff });
      // 改了所属部门：采购商城（目录里的「我的部门」、提交前路由预览）回去不用刷新（8.2.32 R7）
      void qc.invalidateQueries({ queryKey: ['shop'] });
      onClose();
    });

  const def = position ? positionOf(position) : null;
  // 自建部门的岗位：权限在库里按岗位改，按实际的权限标八列（写在代码里的岗位按岗位职权表的列）
  const columns = def ? (isCustomPosition(def.key) ? [...new Set(positionPerms.map((p) => PERMISSION_COLUMN[p]))] : def.columns) : [];
  // 员工账号里改手机号、工号：只有总裁（管全部账号的）；专用账号不是员工，没有
  const editProfile = !!existing && manageAll && !(kind === 'special');
  return (
    <Dialog
      open={!!target}
      onClose={onClose}
      title={isNew ? '添加员工' : '编辑员工'}
      description={
        isNew
          ? kind === 'special' && (special === 'tablet' || special === 'room_terminal')
            ? special === 'tablet'
              ? '保存后会生成临时密码；在平板上用它登录、设好新密码，之后这台平板一直停在点餐页。'
              : '这是全店共用的终端号（建一个就够）：保存后会生成临时密码，第一台设备用它登录、设好新密码，以后每台设备都用这个终端号与新密码登录，再在设备上选房型、房号绑定。'
            : '保存后会生成临时密码，员工首次登录时设置自己的密码。'
          : existing?.username
      }
      footer={<DialogActions busy={saving} onCancel={onClose} onConfirm={save} cancelVariant="secondary" cancelDisabled={false} />}
    >
      <div className="grid gap-4">
        {isNew && kind === 'special' && (
          <Field label="登录账号" htmlFor="s-user" hint="专用账号不是员工，没有手机号：2–32 位小写字母、数字或 _ . -，如 table01">
            <Input id="s-user" value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())} autoCapitalize="none" data-autofocus />
          </Field>
        )}
        {(isNew ? kind === 'org' : editProfile) && (
          <Field label="手机号" htmlFor="s-phone" hint={isNew ? '就是员工的登录账号：员工用手机号和密码登录' : '就是登录账号：改了以后用新手机号登录'}>
            <Input
              id="s-phone"
              value={phone}
              inputMode="numeric"
              maxLength={11}
              onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))}
              placeholder="11 位手机号"
              data-autofocus={isNew ? true : undefined}
              data-testid="staff-phone"
            />
          </Field>
        )}
        <Field label="姓名" htmlFor="s-name">
          <Input id="s-name" value={name} maxLength={32} onChange={(e) => setName(e.target.value)} />
        </Field>
        {(isNew ? kind === 'org' : editProfile) && (
          <Field label="工号" htmlFor="s-empno" hint="选填：字母、数字、- 或 _，最多 20 位，全店不重复；以后可以在这里或「组织架构」里改">
            <Input id="s-empno" value={empNo} maxLength={20} onChange={(e) => setEmpNo(e.target.value.trim())} autoCapitalize="characters" data-testid="staff-empno" />
          </Field>
        )}
        {existing && !existing.position && !isSpecial(existing.role) && (
          <Notice tone="warning" title={`旧岗位：${ROLE_LABELS[existing.role]}${existing.needsPosition ? '（本人还没选新岗位）' : ''}`}>
            选好部门与岗位后保存，就换成新岗位、按新岗位的权限；本人下次登录不再提示选岗位。
          </Notice>
        )}
        {manageAll && (
          <Field label="账号类型">
            <Segmented
              value={kind}
              onChange={setKind}
              className="w-full"
              options={[
                { value: 'org', label: '组织岗位' },
                { value: 'special', label: '专用账号（平板 / 他店 / 设计师）' },
              ]}
            />
          </Field>
        )}
        {kind === 'special' ? (
          <Field label="专用账号" aside={<span className="text-[12px] text-ink-3">不是组织里的岗位</span>}>
            <Segmented
              value={special}
              onChange={setSpecial}
              className="w-full flex-wrap"
              options={[
                { value: 'tablet', label: '点餐平板' },
                { value: 'other_store', label: '他店查询' },
                { value: 'designer', label: '设计师' },
                { value: 'room_terminal', label: '包房终端' },
              ]}
            />
            <p className="text-[12.5px] text-ink-3">{ROLE_HINTS[special]}</p>
          </Field>
        ) : (
          <>
            <Field label="部门" htmlFor="s-org-dept" hint="先选部门，再选岗位">
              <Select id="s-org-dept" value={dept} disabled={!manageAll} onChange={(e) => pickDept(e.target.value as PositionDepartment | '')} data-testid="staff-org-dept">
                <option value="">请选择部门</option>
                {/* 负责人只能选本部门（下拉锁着），名单里没有时也要显示出来 */}
                {dept && !deptOptions.some(({ dept: d }) => d.key === dept) && <option value={dept}>{positionLabel(position).replace(/(负责人|员工)$/, '') || dept}</option>}
                {optionList(deptOptions, ({ dept: d, depth }) => [
                  d.key,
                  `${'　'.repeat(depth)}${d.key === 'company' ? `${d.name}（总裁）` : d.key === 'tech' ? `${d.name}（权限等同超级管理员）` : d.name}`,
                ])}
              </Select>
            </Field>
            {dept && dept !== 'company' && dept !== 'gmo' && (
              <Field label="岗位" hint={<span data-testid="staff-position-hint">前台店员、收银员选「前厅部」→「员工」；级别见下方卡片</span>}>
                <Segmented
                  value={position ?? ''}
                  onChange={(v) => requestSwitch(dept, v as PositionKey)}
                  className="w-full"
                  options={positionsOfDepartment(dept)
                    .filter((k) => manageAll || k.endsWith('.staff'))
                    .map((k) => ({ value: k, label: k.endsWith('.lead') ? '负责人' : k.endsWith('.staff') ? '员工' : positionLabel(k) }))}
                />
              </Field>
            )}
            {askSwitch && (
              <Notice tone="warning" title="是否放弃当前修改？">
                <p>给这个人逐项微调了 {adjust.add.length + adjust.remove.length} 项；换岗位后权限改按新岗位的建议权限，这些微调会丢掉。</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setAskSwitch(null)}>
                    继续改
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => applySwitch(askSwitch.dept, askSwitch.position)} data-testid="staff-switch-discard">
                    放弃修改，换岗位
                  </Button>
                </div>
              </Notice>
            )}
            {def && (
              <div className="rounded-md border border-line bg-paper-2/60 px-3 py-2.5" data-testid="staff-position-template">
                <p className="flex flex-wrap items-center gap-2 text-[13.5px] font-bold">
                  {def.title}
                  <Badge tone="lake">{ADMIN_LEVEL_LABELS[def.level]}</Badge>
                  <span className="text-[12px] font-normal text-ink-3">{hasAllPermissions(def.key) ? '固定拥有全部权限' : `按岗位自动套用 ${positionPerms.length} 项权限`}</span>
                </p>
                <div className="mt-2 flex flex-wrap gap-1">
                  {PERMISSION_COLUMNS.map((c) => {
                    const on = columns.includes(c.key);
                    const note = def.notes?.[c.key];
                    return (
                      <Badge key={c.key} tone={on ? 'pine' : 'neutral'}>
                        {on ? '✔' : '✘'} {c.label}
                        {note ? `（${note}）` : ''}
                      </Badge>
                    );
                  })}
                </div>
              </div>
            )}
            {manageAll && def && !hasAllPermissions(position) && (
              <Field
                label="逐项微调（只对这个人）"
                aside={
                  <button type="button" className="text-[12.5px] font-semibold text-pine" onClick={() => setShowAdjust((v) => !v)} data-testid="staff-adjust-toggle">
                    {showAdjust ? '收起' : adjust.add.length + adjust.remove.length ? `已调 ${adjust.add.length + adjust.remove.length} 项，展开` : '展开'}
                  </button>
                }
              >
                {showAdjust && (
                  <div className="max-h-72 space-y-3 overflow-y-auto rounded-md border border-line px-3 py-2">
                    {PERMISSION_COLUMNS.map((c) => {
                      const items = ALL_PERMISSIONS.filter((p) => PERMISSION_COLUMN[p] === c.key && p !== 'staff.manage' && p !== 'settings.manage' && p !== 'wallet.opening');
                      return (
                        <div key={c.key}>
                          <p className="text-[12.5px] font-bold text-ink-2">{c.label}</p>
                          <div className="mt-1 grid gap-1 sm:grid-cols-2">
                            {items.map((p) => (
                              <label key={p} className="flex items-start gap-2 text-[12.5px]">
                                <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-pine)]" checked={effective.has(p)} onChange={(e) => toggle(p, e.target.checked)} />
                                <span className={cn(adjust.add.includes(p) && 'font-bold text-pine', adjust.remove.includes(p) && 'font-bold text-clay')}>{PERMISSION_LABELS[p]}</span>
                              </label>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                <p className="text-[12px] text-ink-3">一般不用调：岗位的权限在「岗位权限」里按岗位统一开关；这里只给个别人加减。</p>
              </Field>
            )}
          </>
        )}
        {departments.data && (
          <Field label="领料小仓" htmlFor="s-dept" hint="一般就是自己部门的，跟着岗位走，不用改；只能给这个小仓提采购需求单、签收领料">
            <Select id="s-dept" value={departmentId ?? ''} onChange={(e) => setPickedDept(Number(e.target.value) || null)} data-testid="staff-dept">
              <option value="">不设置</option>
              {optionList(
                departments.data.filter((d) => d.active || d.id === departmentId),
                (d) => [d.id, `${d.name}${d.active ? '' : '（已停用）'}`],
              )}
            </Select>
          </Field>
        )}
        {shownStores && (
          <Field label="门店" hint="挂了几家店的员工登录后可以换店；总裁不用挂">
            <div className="flex flex-wrap gap-2" data-testid="staff-stores">
              {shownStores.map((st) => {
                const current = storeIds ?? storesQ.data!.storeIds;
                const on = current.includes(st.id);
                return (
                  <label key={st.id} className={cn('flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-[13.5px]', on ? 'border-pine bg-pine-tint' : 'border-line-strong bg-card')}>
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={(e) => setStoreIds(e.target.checked ? [...current, st.id].sort((a, b) => a - b) : current.filter((x) => x !== st.id))}
                      className="size-4 accent-[var(--color-pine)]"
                      data-testid={`staff-store-${st.code}`}
                    />
                    <span className="num text-ink-3">{st.code}</span>
                    {st.name}
                  </label>
                );
              })}
            </div>
            {storeIds && storeIds.length === 0 && <p className="text-[12.5px] font-semibold text-clay">至少挂一家门店</p>}
          </Field>
        )}
        {!isNew && (
          <Field label="状态">
            <OnOffSwitch className="w-full" value={active} onChange={setActive} on="在职" />
          </Field>
        )}
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}
