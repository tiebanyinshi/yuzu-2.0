// 后台「房间 → 房型与房价」树上选中一项后右边的详情（店主 2026-12-10，docs/CRM_ROOM_FLOW.md 第 22 节），逐级看、就地改：
//   板块：几个房型几间、下一级；在这个板块新建房型。大类：改名、解散（房型、房间不动）、在这个大类新建房型。
//   房型：类别、板块、大类、排序、开头字母、点单、管的业态；修改、批量建房间、房间名字与人数（勾几间一次设几人间，店主 2026-12-11）、点单开关、停用 / 启用。
//   台位：哪些业态算台位（PS5、台球、乒乓球……不归房型，休闲娱乐页「台位」里开台）。台位的一种业态：批量建台位、不再算台位。
//   房间（台位）：房号、空间编码、床位号、业态、楼层区域、容量、别名；改房号（大厅床位改床位号）、归哪个房型、修改详情、停用。
// 「删」先是停用：房型、房间停用以后历史单据照旧，能再启用（房型在「停用的房型」里，房间在上面台账一栏的「停用的空间」里）；
// 停用的不要了，在那两处「多选删除」（店主 2026-12-12，docs/CRM_ROOM_FLOW.md 第 46 节：从台账拿掉，历史单据照旧）。

import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Plus } from 'lucide-react';
import { Link } from 'react-router';
import { ADMIN_SECTIONS } from '@shared/admin';
import { BED_NO_RE, isLobbyBusinessType, MAX_CATEGORY_GROUP, normalizeBedNo, ROOM_SOURCE_LABELS, type RoomCategoriesAdmin, type RoomCategory } from '@shared/room-center';
import { DEPARTMENT_NAMES, type RoomCenterRules } from '@shared/room-center-rules';
import { categoriesFor, tableTypeChoices, tableTypeProblem, type RoomTreeNode, type TreeSpace } from '@shared/room-tree';
import { MAX_BUSINESS_TYPE, MAX_SPACE_CODE, ROOM_BUSINESS_TYPE, SPACE_ALIAS_LABELS, SPACE_CODE_RE, type Space, type SpaceLedger } from '@shared/spaces';
import { api, errorMessage, isRejected } from '../../lib/api';
import { composing } from '../../lib/keymap';
import { useCan } from '../../lib/session';
import { cn } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Field, InfoItem, Input, Notice, Select } from '../../components/ui';
import { useInvalidateSpaces } from '../spaces/queries';
import { DeletePicker } from './DeletePicker';
import type { CategoryPreset } from './RoomCategoryDialog';
import { switchText } from './RoomOrderSwitchDialog';
import { feeCell } from './roomFeePlanDraft';
import { HotelLinkText, HotelRoomsBlock } from './RoomHotelBlock';
import { hostsItems, itemCategoriesText } from './roomItemCategories';
import { DialogActions, optionList } from './formParts';
import { useSaving } from './useSaving';

/** 树上点出来的对话框（页面统一放一份） */
export type TreeDialog =
  | { kind: 'category'; category: RoomCategory | null; preset?: CategoryPreset }
  | { kind: 'count'; target: Pick<RoomCategory, 'name' | 'businessTypes' | 'codePrefix'>; noun: '房间' | '台位' | '客房'; hotelCategoryId?: number }
  /** 客房这一类的房型挂哪个客房房型（第 2 批 2e） */
  | { kind: 'hotel-type'; categoryId: number }
  | { kind: 'names'; name: string; spaceIds: number[] }
  | { kind: 'switch'; categoryId: number }
  /** 房型的收费（店主 2026-12-15 第 2 批） */
  | { kind: 'fee'; categoryId: number }
  /** 房型能做的项目分类（店主 2026-12-15 需求 4） */
  | { kind: 'space'; spaceId: number }
  /** 新建空间（店主 2026-12-11 从删掉的「空间」页签挪到房态房型的标题栏） */
  | { kind: 'space-new' }
  | { kind: 'recode'; space: TreeSpace };

/** 写完以后：房型接口的结果（树跟着变）；spaces 是空间的版本号也变了（台账要重取），tables 是台位的业态变了 */
export type TreeSaved = (d: RoomCategoriesAdmin, also?: 'spaces' | 'tables') => void;

export interface PanelProps {
  d: RoomCategoriesAdmin;
  node: RoomTreeNode;
  ledger: SpaceLedger | undefined;
  onSelect: (id: string) => void;
  open: (dlg: TreeDialog) => void;
  onSaved: TreeSaved;
  onLedger: (l?: SpaceLedger) => Promise<void>;
}

type NodeOf<K extends RoomTreeNode['kind']> = Extract<RoomTreeNode, { kind: K }>;

/** 树上、下一级清单上写的「几间」 */
export function countText(n: RoomTreeNode): string {
  switch (n.kind) {
    case 'group':
      return `${n.categories.length} 个房型 · ${n.count} 间`;
    case 'tables':
      return `${n.types.length} 种 · ${n.count} 台`;
    case 'tableType':
      return `${n.count} 台`;
    case 'space':
      return '';
    case 'inactive':
      return `${n.count} 个`;
    default:
      return `${n.count} 间`;
  }
}

/** 名字后面那一小行：房间写显示名与业态，房型写停用 */
export function secondaryText(n: RoomTreeNode): string {
  if (n.kind === 'space') return n.space.table ? n.space.name : `${n.space.name} · ${n.space.businessType}`;
  if (n.kind === 'category' && !n.category.active) return '停用';
  if (n.kind === 'group') return '大类';
  return '';
}

/** 一个写操作：忙着的是哪一个、出错写在面板上，成功弹一句 */
function useRun() {
  const toast = useToast();
  const refresh = useInvalidateSpaces();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** fn 可以回一句补充（有客人在用、底图对不上……），写在成功提示下面 */
  const run = async (key: string, fn: () => Promise<string | void>, ok: string, body?: string) => {
    setBusy(key);
    setError(null);
    try {
      const more = (await fn()) || body;
      toast({ tone: 'success', title: ok, ...(more ? { body: more } : {}) });
      return true;
    } catch (e) {
      if (isRejected(e)) setError(errorMessage(e));
      else {
        // 超时、断网、服务器出错：可能已经改好了。这几处都带版本号，原样再点一次不会改两遍（版本对不上会被拒），
        // 先把树和台账重新读一遍，看清楚再决定要不要重做
        setError(`结果待确认：${errorMessage(e)}。已重新读取，请看一眼现在的样子，没改上再重做`);
        void refresh();
      }
      return false;
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, run };
}

function Panel({ title, sub, badges, actions, error, children }: { title: string; sub?: ReactNode; badges?: ReactNode; actions?: ReactNode; error: string | null; children?: ReactNode }) {
  return (
    <section className="space-y-4" data-testid="room-tree-detail">
      <header className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="num text-[18px] font-bold text-ink">{title}</h3>
          {badges}
        </div>
        {sub && <p className="text-[13px] text-ink-2">{sub}</p>}
      </header>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      {error && <Notice tone="error" title={error} />}
      {children}
    </section>
  );
}

/** 下一级：点一行到树上那一项 */
export function ChildList({ title, nodes, onSelect, empty }: { title: string; nodes: readonly RoomTreeNode[]; onSelect: (id: string) => void; empty: string }) {
  return (
    <div className="space-y-2">
      <h4 className="text-[13px] font-bold text-ink-2">{title}</h4>
      {nodes.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-4 py-3 text-[13px] text-ink-3">{empty}</p>
      ) : (
        <ul className="divide-y divide-line/70 overflow-hidden rounded-lg border border-line">
          {nodes.map((n) => (
            <li key={n.id}>
              <button
                type="button"
                onClick={() => onSelect(n.id)}
                className="tap relative flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left text-[14px] hover:bg-paper-2"
                data-testid={`room-tree-child-${n.label}`}
              >
                <span className="num shrink-0 font-semibold text-ink">{n.label}</span>
                <span className="min-w-0 flex-1 truncate text-[13px] text-ink-3">{secondaryText(n)}</span>
                <span className="num shrink-0 text-[13px] text-ink-2">{countText(n)}</span>
                <ChevronRight className="size-4 shrink-0 text-ink-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 停用、解散这类：说清楚会怎样再点确认 */
function ConfirmDialog({
  title,
  confirm,
  busy,
  onClose,
  onConfirm,
  testId,
  children,
}: {
  title: string;
  confirm: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
  testId: string;
  children: ReactNode;
}) {
  return (
    <Dialog open onClose={busy ? () => {} : onClose} title={title} footer={<DialogActions busy={busy} onCancel={onClose} onConfirm={onConfirm} label={confirm} danger testId={`${testId}-confirm`} />}>
      <div className="text-[14px] leading-relaxed text-ink-2">{children}</div>
    </Dialog>
  );
}

export function NodeDetail(p: PanelProps) {
  switch (p.node.kind) {
    case 'dept':
      return <DeptPanel {...p} node={p.node} />;
    case 'group':
      return <GroupPanel {...p} node={p.node} />;
    case 'category':
      return <CategoryPanel {...p} node={p.node} />;
    case 'tables':
      return <TablesPanel {...p} node={p.node} />;
    case 'tableType':
      return <TableTypePanel {...p} node={p.node} />;
    case 'space':
      return <SpacePanel {...p} node={p.node} />;
    case 'unplaced':
      return (
        <Panel title={p.node.label} sub={`${p.node.count} 间：业态没在哪个在用的房型里，房态页上只在「全部」里`} error={null}>
          <p className="text-[13px] text-ink-2">点一间，在「房型归属」里按房号归到一个房型；或在上面按业态整批归、用它新建房型。</p>
          <ChildList title="房间" nodes={p.node.children} onSelect={p.onSelect} empty="都归好了" />
        </Panel>
      );
    case 'inactive':
      return <InactivePanel {...p} node={p.node} />;
  }
}

/** 停用的房型：点一个看详情、再启用；不要了的多选删除（店主 2026-12-12） */
function InactivePanel({ node, onSelect, onSaved }: PanelProps & { node: NodeOf<'inactive'> }) {
  const qc = useQueryClient();
  const items = node.children.flatMap((n) => (n.kind === 'category' ? [{ id: n.category.id, version: n.category.version, label: n.category.name, sub: ROOM_SOURCE_LABELS[n.category.source] }] : []));
  return (
    <Panel title={node.label} sub={`${node.count} 个，不出页签；点一个看详情、再启用，不要了的点「多选删除」`} error={null}>
      <DeletePicker
        items={items}
        onDelete={async (categories) => onSaved(await api.post<RoomCategoriesAdmin>('/api/admin/room-categories/delete', { categories }))}
        onUncertain={() => void qc.invalidateQueries({ queryKey: ['admin', 'room-categories'] })}
      >
        <ChildList title="房型" nodes={node.children} onSelect={onSelect} empty="没有" />
      </DeletePicker>
    </Panel>
  );
}

function DeptPanel({ node, open, onSelect }: PanelProps & { node: NodeOf<'dept'> }) {
  const tables = node.children.find((c) => c.kind === 'tables');
  return (
    <Panel
      title={node.label}
      sub={`${node.categories.length} 个房型 · ${node.count} 间${tables ? ` · 台位 ${tables.count} 台` : ''}`}
      error={null}
      actions={
        <Button
          variant="secondary"
          icon={<Plus className="size-4" />}
          onClick={() => open({ kind: 'category', category: null, preset: { department: node.dept, source: node.dept === 'leisure' ? 'party' : 'service' } })}
          data-testid={`room-tree-new-in-${node.dept}`}
        >
          在{node.label}新建房型
        </Button>
      }
    >
      <p className="text-[13px] text-ink-2">
        侧栏「{node.label}」的房态页：同一个大类的房型合成一个页签，页签里再按房型分。
        {tables && '「台位」是 PS5、台球、乒乓球这些按台开的，在休闲娱乐页的「台位」里开台，不归房型。'}
      </p>
      <ChildList title="下一级" nodes={node.children} onSelect={onSelect} empty={`这一页还没有房型：新建一个，或修改一个房型，「板块」选${node.label}。`} />
    </Panel>
  );
}

function GroupPanel({ d, node, open, onSelect, onSaved }: PanelProps & { node: NodeOf<'group'> }) {
  const { busy, error, run } = useRun();
  const [name, setName] = useState(node.label);
  const [dissolving, setDissolving] = useState(false);
  // 同一个大类可能跨两个板块：整个大类一起改（服务端核对的也是整个大类）
  const cats = d.categories.filter((c) => c.active && (c.groupName || c.name) === node.label);
  const to = name.trim();
  const problem = !to ? '请填写大类名称' : [...to].length > MAX_CATEGORY_GROUP ? `大类最多 ${MAX_CATEGORY_GROUP} 字` : null;
  const save = async (next: string) => {
    const ok = await run(
      next ? 'rename' : 'dissolve',
      async () => onSaved(await api.put<RoomCategoriesAdmin>('/api/admin/room-categories/groups', { from: node.label, to: next, categories: cats.map((c) => ({ id: c.id, version: c.version })) })),
      next ? `大类「${node.label}」改名「${next}」` : `已解散大类「${node.label}」`,
    );
    if (ok) {
      setDissolving(false);
      onSelect(next ? `group:${node.dept}:${next}` : `dept:${node.dept}`);
    }
  };
  return (
    <Panel
      title={node.label}
      badges={<Badge tone="lake">大类</Badge>}
      sub={`${node.categories.length} 个房型 · ${node.count} 间：房态页上合成一个页签「${node.label}」`}
      error={error}
      actions={
        <>
          <Button
            variant="secondary"
            icon={<Plus className="size-4" />}
            onClick={() => open({ kind: 'category', category: null, preset: { groupName: node.label, department: node.dept, source: node.categories[0]?.source } })}
            data-testid="room-tree-new-in-group"
          >
            在这个大类新建房型
          </Button>
          <Button variant="ghost" onClick={() => setDissolving(true)} disabled={busy !== null} data-testid="room-tree-group-dissolve">
            解散大类
          </Button>
        </>
      }
    >
      <Field label="大类名称" htmlFor="room-tree-group-name" hint={problem ?? '改名以后这几个房型一起改，房态页页签跟着变'}>
        <div className="flex flex-wrap gap-2">
          <Input
            id="room-tree-group-name"
            fullWidth={false}
            className="w-56"
            value={name}
            maxLength={MAX_CATEGORY_GROUP}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !composing(e) && !problem && to !== node.label) void save(to);
            }}
            data-testid="room-tree-group-name"
          />
          <Button variant="secondary" loading={busy === 'rename'} disabled={!!problem || to === node.label || busy !== null} onClick={() => void save(to)} data-testid="room-tree-group-save">
            改名
          </Button>
        </div>
      </Field>
      <ChildList title="房型" nodes={node.children} onSelect={onSelect} empty="没有" />
      {dissolving && (
        <ConfirmDialog
          title={`解散大类「${node.label}」？`}
          confirm="解散"
          busy={busy === 'dissolve'}
          onClose={() => setDissolving(false)}
          onConfirm={() => void save('')}
          testId="room-tree-group-dissolve"
        >
          里面的 {node.categories.length} 个房型在房态页上各自一个页签；房型、房间、单据都不动，以后可以在房型的「修改」里再写回同一个大类。
        </ConfirmDialog>
      )}
    </Panel>
  );
}

/** 改房型的一两样（照改房型：带版本号，没带的几样服务端保留原来的） */
const putCategory = (c: RoomCategory, patch: Partial<Pick<RoomCategory, 'active'>>) =>
  api.put<RoomCategoriesAdmin>(`/api/admin/room-categories/${c.id}`, {
    name: c.name,
    source: c.source,
    businessTypes: c.businessTypes,
    sortOrder: c.sortOrder,
    active: c.active,
    version: c.version,
    ...patch,
  });

function CategoryPanel({ d, node, open, onSelect, onSaved }: PanelProps & { node: NodeOf<'category'> }) {
  const { busy, error, run } = useRun();
  const [stopping, setStopping] = useState(false);
  const c = node.category;
  const spaceIds = node.children.flatMap((n) => (n.kind === 'space' ? [n.space.spaceId] : []));
  const setActive = async (active: boolean) => {
    if (await run(active ? 'activate' : 'deactivate', async () => onSaved(await putCategory(c, { active })), active ? `房型「${c.name}」已启用` : `房型「${c.name}」已停用`)) setStopping(false);
  };
  return (
    <Panel
      title={c.name}
      badges={
        <>
          {!c.active && <Badge>停用</Badge>}
          <Badge tone="lake">{ROOM_SOURCE_LABELS[c.source]}</Badge>
          {node.split && <Badge tone="ember">房间按业态分在两个板块</Badge>}
        </>
      }
      sub={`${node.count} 间`}
      error={error}
      actions={
        <>
          <Button variant="secondary" onClick={() => open({ kind: 'category', category: c })} data-testid={`room-category-edit-${c.name}`}>
            修改
          </Button>
          {c.source === 'hotel' && (
            <>
              <Button variant="ghost" onClick={() => open({ kind: 'hotel-type', categoryId: c.id })} data-testid={`room-category-hotel-type-edit-${c.name}`}>
                选客房房型
              </Button>
              <Button
                variant="ghost"
                disabled={c.hotelRoomTypeId === null || !d.hotel.enabled || !c.active}
                title={c.hotelRoomTypeId === null ? '先选客房房型' : !d.hotel.enabled ? '客房功能没有开启' : undefined}
                onClick={() => open({ kind: 'count', target: { ...c, businessTypes: [ROOM_BUSINESS_TYPE] }, noun: '客房', hotelCategoryId: c.id })}
                data-testid={`room-category-count-${c.name}`}
              >
                批量建客房
              </Button>
            </>
          )}
          {c.source !== 'hotel' && (
            <>
              <Button variant="ghost" onClick={() => open({ kind: 'count', target: c, noun: '房间' })} data-testid={`room-category-count-${c.name}`}>
                批量建房间
              </Button>
              <Button variant="ghost" disabled={spaceIds.length === 0} onClick={() => open({ kind: 'names', name: c.name, spaceIds })} data-testid={`room-category-rooms-${c.name}`}>
                房间名字与人数
              </Button>
            </>
          )}
          <Button variant="ghost" onClick={() => open({ kind: 'fee', categoryId: c.id })} data-testid={`room-category-fee-${c.name}`}>
            改收费
          </Button>
          <Button variant="ghost" onClick={() => open({ kind: 'switch', categoryId: c.id })} data-testid={`room-category-order-${c.name}`}>
            点单开关
          </Button>
          {hostsItems(c) && (
            <Link
              to={`${ADMIN_SECTIONS.rooms.path}/items`}
              className="tap relative inline-flex h-10 items-center rounded-lg px-3 text-[14px] font-semibold text-pine hover:bg-pine-soft"
              data-testid={`room-category-items-${c.name}`}
            >
              能做的项目（项目与房间）
            </Link>
          )}
          {c.active ? (
            <Button variant="ghost" onClick={() => setStopping(true)} disabled={busy !== null} data-testid={`room-category-deactivate-${c.name}`}>
              停用
            </Button>
          ) : (
            <Button variant="secondary" loading={busy === 'activate'} onClick={() => void setActive(true)} data-testid={`room-category-activate-${c.name}`}>
              启用
            </Button>
          )}
        </>
      }
    >
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-[14px] sm:grid-cols-3">
        <InfoItem label="板块">{c.source === 'hotel' ? '康美养生（客房一律）' : c.department ? DEPARTMENT_NAMES[c.department] : '没单独设（按业态分），改房型时定下来'}</InfoItem>
        <InfoItem label="大类">{c.groupName || '自己就是一个大类'}</InfoItem>
        <InfoItem label="排序">{c.sortOrder}</InfoItem>
        <InfoItem label="房间编号开头字母">
          <span data-testid={`room-category-prefix-${c.name}`}>{c.codePrefix ?? '未设'}</span>
        </InfoItem>
        {c.source === 'hotel' && (
          <InfoItem label="客房房型" wide>
            <HotelLinkText d={d} category={c} />
          </InfoItem>
        )}
        <InfoItem label="收费" wide>
          <FeeText d={d} category={c} />
        </InfoItem>
        <InfoItem label="点单" wide>
          <span data-testid={`room-category-switches-${c.name}`}>{switchText(c)}</span>
        </InfoItem>
        {hostsItems(c) && (
          <InfoItem label="能做的项目" wide>
            <span data-testid={`room-category-item-text-${c.name}`}>{itemCategoriesText(d, c)}</span>
          </InfoItem>
        )}
      </dl>
      <div className="space-y-1.5">
        <h4 className="text-[13px] font-bold text-ink-2">管的业态</h4>
        <div className="flex flex-wrap gap-1.5">
          {c.businessTypes.length === 0 ? (
            <span className="text-[13px] text-ink-3">{c.source === 'hotel' ? '按选的客房房型管客房房间（下面「客房房间」）' : '按房号直接管房间（房型台账导入、或在房间详情里归进来）'}</span>
          ) : (
            c.businessTypes.map((t) => (
              <Badge key={t} tone="lake">
                {t}
                <span className="num text-ink-3">{d.businessTypes.find((x) => x.type === t)?.spaces ?? 0}</span>
              </Badge>
            ))
          )}
        </div>
      </div>
      {c.source === 'hotel' ? (
        <HotelRoomsBlock d={d} category={c} onSaved={onSaved} />
      ) : (
        <ChildList title="房间" nodes={node.children} onSelect={onSelect} empty="还没有房间：点「批量建房间」建几间，或在「还没归到房型」里点一间归进来。" />
      )}
      {stopping && (
        <ConfirmDialog
          title={`停用房型「${c.name}」？`}
          confirm="停用"
          busy={busy === 'deactivate'}
          onClose={() => setStopping(false)}
          onConfirm={() => void setActive(false)}
          testId="room-category-deactivate"
        >
          房态页不再出这个页签，里面的 {node.count} 间房回到「还没归到房型」（业态在别的房型里的按业态归过去）。房间、历史单据都不动，以后在「停用的房型」里可以再启用。
        </ConfirmDialog>
      )}
    </Panel>
  );
}

/** 房型详情里的「收费」：设了的照价格总览写；没设的红字「未定价」 */
function FeeText({ d, category }: { d: RoomCategoriesAdmin; category: RoomCategory }) {
  const cell = feeCell(
    d.feePlans.find((p) => p.categoryId === category.id),
    category.source,
  );
  return (
    <span className={cell.warn ? 'font-semibold text-clay' : undefined} data-testid={`room-category-fee-text-${category.name}`}>
      {cell.text}
    </span>
  );
}

function TablesPanel({ d, node, onSelect, onSaved }: PanelProps & { node: NodeOf<'tables'> }) {
  const { busy, error, run } = useRun();
  // 哪些业态算台位改的是「开单即占用」规则：与「客房规则」那张卡一样只给能改经营规则的岗位（接口同一条权限）
  const editable = useCan()('settings.manage');
  const [picked, setPicked] = useState<string[]>(d.tableTypes);
  const [extra, setExtra] = useState('');
  const choices = tableTypeChoices(d);
  const list = [...choices, ...picked.filter((t) => !choices.some((c) => c.type === t)).map((type) => ({ type, spaces: 0, blocked: null }))];
  const typed = extra.trim();
  const typedProblem = !typed ? null : [...typed].length > MAX_BUSINESS_TYPE ? `业态最多 ${MAX_BUSINESS_TYPE} 字` : picked.includes(typed) ? '已经在里面了' : tableTypeProblem(d, typed);
  const changed = picked.length !== d.tableTypes.length || picked.some((t) => !d.tableTypes.includes(t));
  const add = () => {
    if (!typed || typedProblem) return;
    setPicked([...picked, typed]);
    setExtra('');
  };
  return (
    <Panel title="台位" badges={<Badge tone="lake">休闲娱乐</Badge>} sub={`${node.types.length} 种业态 · ${node.count} 台`} error={error}>
      <p className="text-[13px] text-ink-2">
        PS5、台球、乒乓球、足球这些按台开的选进来：在休闲娱乐页「台位」里开台、按时计费，不是房间、不归房型（一种业态只能是房间或台位）。不在「开单即占用」里的保存时顺手加进去，计费在「客房 →
        派对房等」里设。
      </p>
      <ul className="grid gap-2 sm:grid-cols-2" aria-label="哪些业态算台位">
        {list.map((c) => {
          const on = picked.includes(c.type);
          return (
            <li key={c.type}>
              <button
                type="button"
                aria-pressed={on}
                disabled={!editable || busy !== null || (!on && c.blocked !== null)}
                onClick={() => setPicked(on ? picked.filter((t) => t !== c.type) : [...picked, c.type])}
                className={cn(
                  'tap relative flex min-h-11 w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-[14px] disabled:opacity-60',
                  on ? 'border-pine bg-pine-soft text-pine' : 'border-line-strong text-ink',
                )}
                data-testid={`room-tree-table-type-${c.type}`}
              >
                <span className="font-semibold">{c.type}</span>
                <span className="num text-[13px] text-ink-3">{c.spaces} 个空间</span>
                <span className="min-w-0 flex-1 truncate text-right text-[12.5px] text-ink-3">{on ? '台位' : (c.blocked ?? '')}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {editable ? (
        <>
          <Field label="加一种（空间台账里还没有的）" htmlFor="room-tree-tables-extra" hint={typedProblem ?? `最多 ${MAX_BUSINESS_TYPE} 个字；加上以后在它下面「批量建台位」`}>
            <div className="flex flex-wrap gap-2">
              <Input
                id="room-tree-tables-extra"
                fullWidth={false}
                className="w-48"
                value={extra}
                maxLength={MAX_BUSINESS_TYPE}
                onChange={(e) => setExtra(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !composing(e)) add();
                }}
                data-testid="room-tree-tables-extra"
              />
              <Button variant="ghost" disabled={!typed || !!typedProblem} onClick={add} data-testid="room-tree-tables-add">
                加上
              </Button>
            </div>
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              loading={busy === 'tables'}
              disabled={!changed}
              onClick={() => void run('tables', async () => onSaved(await api.put<RoomCategoriesAdmin>('/api/admin/room-categories/table-types', { types: picked }), 'tables'), '台位的业态已保存')}
              data-testid="room-tree-tables-save"
            >
              保存
            </Button>
            {changed && (
              <Button variant="ghost" disabled={busy !== null} onClick={() => setPicked(d.tableTypes)}>
                不改了
              </Button>
            )}
          </div>
        </>
      ) : (
        <p className="text-[13px] text-ink-3">哪些业态算台位改的是经营规则，只有能改经营规则的岗位能改；批量建台位、改显示名可以在下面每种业态里做。</p>
      )}
      <ChildList title="业态" nodes={node.children} onSelect={onSelect} empty="还没有业态算台位：在上面点选，保存。" />
    </Panel>
  );
}

function TableTypePanel({ d, node, open, onSelect, onSaved }: PanelProps & { node: NodeOf<'tableType'> }) {
  const { busy, error, run } = useRun();
  const editable = useCan()('settings.manage');
  const [removing, setRemoving] = useState(false);
  const spaceIds = node.children.flatMap((n) => (n.kind === 'space' ? [n.space.spaceId] : []));
  const remove = async () => {
    const ok = await run(
      'remove',
      async () => onSaved(await api.put<RoomCategoriesAdmin>('/api/admin/room-categories/table-types', { types: d.tableTypes.filter((t) => t !== node.type) }), 'tables'),
      `「${node.type}」不再算台位`,
    );
    if (ok) onSelect('tables');
  };
  return (
    <Panel
      title={node.type}
      badges={<Badge tone="lake">台位</Badge>}
      sub={`${node.count} 台`}
      error={error}
      actions={
        <>
          <Button
            variant="secondary"
            onClick={() => open({ kind: 'count', target: { name: node.type, businessTypes: [node.type], codePrefix: null }, noun: '台位' })}
            data-testid={`room-tree-table-count-${node.type}`}
          >
            批量建台位
          </Button>
          <Button variant="ghost" disabled={spaceIds.length === 0} onClick={() => open({ kind: 'names', name: node.type, spaceIds })}>
            台位显示名
          </Button>
          {editable && (
            <Button variant="ghost" disabled={busy !== null} onClick={() => setRemoving(true)} data-testid={`room-tree-table-remove-${node.type}`}>
              不再算台位
            </Button>
          )}
        </>
      }
    >
      <ChildList title="台位" nodes={node.children} onSelect={onSelect} empty={`还没有「${node.type}」的台位：点「批量建台位」建几台。`} />
      {removing && (
        <ConfirmDialog
          title={`「${node.type}」不再算台位？`}
          confirm="不再算台位"
          busy={busy === 'remove'}
          onClose={() => setRemoving(false)}
          onConfirm={() => void remove()}
          testId="room-tree-table-remove"
        >
          休闲娱乐页「台位」里不再列这 {node.count} 台；空间与历史单据都不动。要当房间用，再到一个房型的「修改」里选上「{node.type}」。
        </ConfirmDialog>
      )}
    </Panel>
  );
}

/** 停用一间：其余几样原样带回 */
const spaceBody = (s: Space) => ({
  floorId: s.floorId,
  zoneId: s.zoneId,
  businessType: s.businessType,
  capacity: s.capacity,
  areaCentiM2: s.areaCentiM2,
  displayName: s.displayName,
  nameEn: s.nameEn,
  sellable: s.sellable,
  sourceLabel: s.sourceLabel,
  note: s.note,
});

function SpacePanel({ d, node, ledger, open, onSaved, onLedger }: PanelProps & { node: NodeOf<'space'> }) {
  const { busy, error, run } = useRun();
  const [stopping, setStopping] = useState(false);
  const s = node.space;
  const sp = ledger?.spaces.find((x) => x.id === s.spaceId);
  const lobby = isLobbyBusinessType(s.businessType);
  const byType = d.categories.find((c) => c.active && c.source !== 'hotel' && c.businessTypes.includes(s.businessType));
  const now = d.categories.find((c) => c.id === s.categoryId);
  const assigned = s.roomCategoryId === null ? '' : String(s.roomCategoryId);
  const [cat, setCat] = useState(assigned);
  const fits = categoriesFor(d, s);
  const options = s.roomCategoryId === null || fits.some((c) => c.id === s.roomCategoryId) ? fits : [...fits, ...d.categories.filter((c) => c.id === s.roomCategoryId)];
  const floor = ledger?.floors.find((f) => f.id === sp?.floorId);
  const zone = ledger?.zones.find((z) => z.id === sp?.zoneId);
  const aliases = (sp?.aliases ?? []).filter((a) => a.active && a.kind !== 'source');
  const assign = () =>
    run(
      'assign',
      async () => onSaved(await api.put<RoomCategoriesAdmin>(`/api/admin/room-categories/spaces/${s.spaceId}/category`, { categoryId: cat ? Number(cat) : null, version: sp!.version }), 'spaces'),
      cat ? `${s.code} 归到了房型「${d.categories.find((c) => String(c.id) === cat)?.name ?? ''}」` : `${s.code} 改回按业态归`,
    );
  const stop = async () => {
    const ok = await run(
      'stop',
      async () => onLedger(await api.put<SpaceLedger>(`/api/admin/spaces/${s.spaceId}`, { ...spaceBody(sp!), active: false, version: sp!.version })),
      `${s.code} 已停用`,
      '要再用：在上面「停用的空间」里点它，改回在用',
    );
    if (ok) setStopping(false);
  };
  return (
    <Panel
      title={s.code}
      badges={
        <>
          {s.table ? <Badge tone="lake">台位</Badge> : now ? <Badge tone="pine">{now.name}</Badge> : <Badge tone="ember">没归到房型</Badge>}
          {sp && !sp.sellable && <Badge tone="clay">不可售</Badge>}
        </>
      }
      sub={s.name}
      error={error}
      actions={
        <>
          <Button variant="secondary" disabled={!sp} onClick={() => open({ kind: 'recode', space: s })} data-testid="room-tree-recode">
            {lobby ? '改床位号' : '改房号'}
          </Button>
          <Button variant="ghost" disabled={!sp} onClick={() => open({ kind: 'space', spaceId: s.spaceId })} data-testid="room-tree-space-edit">
            修改详情
          </Button>
          <Button variant="ghost" disabled={!sp || busy !== null} onClick={() => setStopping(true)} data-testid="room-tree-space-stop">
            停用
          </Button>
        </>
      }
    >
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-[14px] sm:grid-cols-3">
        <InfoItem label="空间编码">
          <span className="num" data-testid="room-tree-space-code">
            {s.spaceCode}
          </span>
        </InfoItem>
        {lobby && <InfoItem label="床位号">{s.bedNo ?? '没单独设（用空间编码）'}</InfoItem>}
        <InfoItem label="业态">{s.businessType}</InfoItem>
        <InfoItem label="楼层 · 区域">{floor ? `${floor.code} ${floor.name}${zone ? ` · ${zone.name}` : ''}` : '—'}</InfoItem>
        <InfoItem label="容量">{sp?.capacity ? `${sp.capacity} 人` : '没填'}</InfoItem>
        {/* 别名只在有的时候写（改房号留下的旧房号、早先加的品牌名；店主 2026-12-14 起页面上不再加别名，KT3） */}
        {aliases.length > 0 && (
          <InfoItem label="别名" wide>
            {aliases.map((a) => `${a.alias}（${SPACE_ALIAS_LABELS[a.kind]}）`).join('、')}
          </InfoItem>
        )}
      </dl>
      {s.table ? (
        <p className="rounded-lg border border-dashed border-line px-4 py-3 text-[13px] text-ink-3">台位不归房型；要当房间用，先在「台位」里把「{s.businessType}」去掉。</p>
      ) : (
        <section className="space-y-2 rounded-lg border border-line p-3">
          <h4 className="text-[13px] font-bold text-ink-2">房型归属</h4>
          <p className="text-[12.5px] text-ink-3">
            按业态归：「{s.businessType}」{byType ? `在房型「${byType.name}」里` : '还没在哪个房型里'}。也可以按房号直接归到一个房型（细分房型，比如这一间单独算一个房型）。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Select fullWidth={false} className="w-64" value={cat} onChange={(e) => setCat(e.target.value)} aria-label="归哪个房型" data-testid="room-tree-assign">
              <option value="">按业态归{byType ? `（${byType.name}）` : '（没有对得上的房型）'}</option>
              {optionList(options, (c) => [c.id, `${c.name}${c.active ? '' : '（已停用）'}`])}
            </Select>
            <Button variant="secondary" loading={busy === 'assign'} disabled={!sp || cat === assigned || busy !== null} onClick={() => void assign()} data-testid="room-tree-assign-save">
              保存归属
            </Button>
          </div>
        </section>
      )}
      {!s.table && <AutoArrangeSwitch spaceId={s.spaceId} code={s.code} />}
      {stopping && (
        <ConfirmDialog title={`停用 ${s.code}？`} confirm="停用" busy={busy === 'stop'} onClose={() => setStopping(false)} onConfirm={() => void stop()} testId="room-tree-space-stop">
          房态页、登记、排钟里不再出这一间；历史单据照旧。有客人在用的停不了（服务端核对）。要再用，在上面「停用的空间」里点它改回在用。
        </ConfirmDialog>
      )}
    </Panel>
  );
}

const RULES_KEY = ['admin', 'room-center-rules'] as const;

/**
 * 这一间参不参加自动排房（店主 2026-12-15 FJ22：原来在房态规则里敲房号的清单，改成每间房自己的开关）。
 * 开单不选房间时系统按房型挑一间空闲的、排队等房按先后留房：关掉的这间都跳过（VIP 专用房、维修备用房之类），前台手动选这间照样能开。
 * 存在房态中心规则里（服务端在锁里只加减这一间）；改规则要「系统设置」权限，没有的只看
 */
function AutoArrangeSwitch({ spaceId, code }: { spaceId: number; code: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const can = useCan();
  const rules = useQuery({ queryKey: RULES_KEY, queryFn: () => api.get<RoomCenterRules>('/api/admin/room-center-rules') });
  const { busy, error, run } = useSaving();
  if (!rules.data) return null;
  const excluded = rules.data.autoExcluded.includes(spaceId);
  const editable = can('settings.manage');
  const toggle = (next: boolean) =>
    run(async () => {
      const saved = await api.put<RoomCenterRules>(`/api/admin/room-center-rules/auto-excluded/${spaceId}`, { excluded: next });
      qc.setQueryData(RULES_KEY, saved);
      void qc.invalidateQueries({ queryKey: ['room-center'] });
      toast({ tone: 'success', title: next ? `${code} 不再参加自动排房` : `${code} 参加自动排房` });
    });
  return (
    <section className="space-y-2 rounded-lg border border-line p-3" data-testid="room-tree-auto-arrange">
      <h4 className="text-[13px] font-bold text-ink-2">自动排房</h4>
      <label className="flex items-start gap-2 text-[13.5px]">
        <input
          type="checkbox"
          className="mt-0.5 size-4 accent-pine"
          checked={excluded}
          disabled={!editable || busy}
          onChange={(e) => void toggle(e.target.checked)}
          data-testid="room-tree-auto-excluded"
        />
        <span>
          这间不参加自动排房：开单不选房间、排队等房时跳过它（VIP 专用房、维修备用房之类）；前台手动选这间照样能开
          {!editable && <span className="text-ink-3">（改要「系统设置」权限）</span>}
        </span>
      </label>
      {error && <Notice tone="error" title={error} />}
    </section>
  );
}

/**
 * 改房号：空间编码（983 起放行，旧房号记成别名，单据不回写）；休息大厅一类的床位改的是床位号（房态卡片、手牌上显示的，773）。
 * 都带着打开时的版本号（床位号接口没有版本号，按原样）；有客人在用照样能改，回一句提醒
 */
export function RecodeDialog({ space, version, onClose, onDone }: { space: TreeSpace; version: number | null; onClose: () => void; onDone: (l?: SpaceLedger) => Promise<void> }) {
  const lobby = isLobbyBusinessType(space.businessType);
  const was = lobby ? (space.bedNo ?? space.spaceCode) : space.spaceCode;
  const { busy, error, run } = useRun();
  const [code, setCode] = useState(was);
  const next = normalizeBedNo(code);
  const problem = lobby ? (BED_NO_RE.test(next) ? null : '床位号是 2～10 位字母或数字') : SPACE_CODE_RE.test(next) ? null : '房号是大写字母开头、2～8 位的字母或数字，例如 S301';
  const save = async () => {
    const ok = await run(
      'save',
      async () => {
        if (lobby) {
          const r = await api.put<{ notice: string | null }>(`/api/admin/hall-zones/beds/${space.spaceId}/no`, { bedNo: next });
          await onDone();
          return r.notice ?? undefined;
        }
        const r = await api.post<{ ledger: SpaceLedger; notes: string[] }>(`/api/admin/spaces/${space.spaceId}/recode`, { code: next, version });
        await onDone(r.ledger);
        // 有客人在用、底图上还是旧房号：写在成功提示下面
        return [`旧房号 ${space.spaceCode} 留作别名，搜得到`, ...r.notes].join('；');
      },
      `${was} 改成了 ${next}`,
    );
    if (ok) onClose();
  };
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={`${lobby ? '改床位号' : '改房号'} · ${space.code}`}
      description={
        lobby
          ? `床位号是房态卡片、手牌上显示的编号（2～10 位字母或数字）；填空间编码 ${space.spaceCode} 等于不单独设。`
          : '房号就是空间编码（大写字母开头、2～8 位）。改了以后房态卡片、搜索马上用新房号，旧房号记成这一间的「旧名」别名；之前的单据照旧写旧房号，不回写。有客人在用也能改。'
      }
      footer={
        <DialogActions
          busy={busy === 'save'}
          onCancel={onClose}
          onConfirm={save}
          cancelDisabled={busy !== null}
          disabled={!!problem || next === was || (!lobby && version === null)}
          testId="room-tree-recode-save"
        />
      }
    >
      <div className="space-y-3">
        <Field label={lobby ? '新床位号' : '新房号'} htmlFor="room-tree-recode-code" hint={code.trim() && problem ? problem : `现在是 ${was}`}>
          <Input
            id="room-tree-recode-code"
            className="num"
            value={code}
            maxLength={lobby ? 10 : MAX_SPACE_CODE}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !composing(e) && !problem && next !== was && (lobby || version !== null)) void save();
            }}
            data-autofocus
            data-testid="room-tree-recode-code"
          />
        </Field>
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}
