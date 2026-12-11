// 后台「空间台账」（飞书需求 RQ-004 第一段，v0.7.14，见 docs/SPACES.md）：楼层 → 区域 → 空间（编码图的编码做主键，建好后不能改，缺号不补）、
// 别名（品牌名、编码图原始标注、旧名；只追加，不用了停用）、核对状态（已核对 / 推断 / 待现场核对，改状态要写说明）、
// 空间清单与区域清单的导入、导出。客房房间在「客房 → 房间」里挂接空间（房号就是空间编码）。店主、店总可以改（与「客房」同一组权限）。
// 店主 2026-12-11：「空间」页签删了（与「房态房型」重了）：空间在房态房型的树上看、改，台账总数与导出在它上面（SpaceLedgerBar），设区域在「楼层与区域」。
// 「底图」（RQ-004 第二段，v0.7.15）：上传编码图 → 转换出每层底图与房间轮廓 → 与台账比对 → 启用（FloorplanCard）。

import { useMemo, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import {
  FLOOR_CODE_RE,
  MAX_ALIAS,
  MAX_BUSINESS_TYPE,
  MAX_CAPACITY,
  MAX_DISPLAY_NAME,
  MAX_FLOOR_NAME,
  MAX_NAME_EN,
  MAX_SOURCE_LABEL,
  MAX_SPACE_CODE,
  MAX_SPACE_NOTE,
  MAX_ZONE_NAME,
  SPACE_ALIAS_KINDS,
  SPACE_ALIAS_LABELS,
  SPACE_CODE_RE,
  SPACE_VERIFY_LABELS,
  SPACE_VERIFY_STATUSES,
  areaText,
  parseArea,
  type Floor,
  type Space,
  type SpaceAliasKind,
  type SpaceLedger,
  type SpaceVerifyStatus,
  type Zone,
} from '@shared/spaces';
import { api, errorMessage } from '../../lib/api';
import { cn, formatDateTime } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, SectionTitle, Segmented, Select, Skeleton, Textarea } from '../../components/ui';
import { useInvalidateSpaces, useSpaceLedger } from '../spaces/queries';
import { AdminPage } from './AdminShell';
import { SpaceImportCard } from './SpaceImportCard';
import { RoomTypeImportCard } from './RoomTypeImportCard';
import { FloorplanCard } from './FloorplanCard';
import { LocationsCard, useInvalidateLocations } from './LocationsCard';
import { RoomCategoriesCard } from './RoomCategoriesCard';
import { RoomCenterRulesCard } from './RoomCenterRulesCard';
import { HallZonesCard } from './HallZonesCard';
import { useActiveSubTab } from '../../components/SubNav';

type Tab = 'zones' | 'room-categories' | 'room-rules' | 'import' | 'plans' | 'locations';

const VERIFY_TONE = { confirmed: 'pine', inferred: 'yuzu', site_check: 'ember' } as const;

/**
 * 二级页签（8.0.17）：写进地址（/admin/spaces/plans）；清单在前，导入与工具在最后。
 * 店主 2026-12-11：「空间」页签与「房态房型」重了，删掉；台账总数、导出空间清单、新建空间、没核对的、停用的空间挪到「房态房型」上面（SpaceLedgerBar），
 * 给空间设区域挪到「楼层与区域」每个区域的「放空间」。旧地址 /admin/spaces/spaces 不认识，回到第一个页签「房态房型」
 */
const SPACE_TABS = [
  // 房态页按房型分页签（8.1.16，docs/ROOM_CENTER_V8115.md 第 7.4 节）；店主 2026-12-10「空间台账有点乱」：房型与规则分成两个页签
  { key: 'room-categories', label: '房态房型' },
  { key: 'room-rules', label: '房态规则' },
  { key: 'zones', label: '楼层与区域' },
  { key: 'plans', label: '底图' },
  { key: 'locations', label: '实时位置' },
  { key: 'import', label: '导入' },
];

export function SpacesSection() {
  return (
    <AdminPage section="spaces" wide tabs={SPACE_TABS} description="房态页的房型、房间、台位与规则，门店的楼层区域。客房房间在「客房」里挂接。">
      <SpacesBody />
    </AdminPage>
  );
}

function SpacesBody() {
  const tab = (useActiveSubTab() ?? 'room-categories') as Tab;
  const ledger = useSpaceLedger();
  const invalidate = useInvalidateSpaces();
  const invalidateLocations = useInvalidateLocations();
  return (
    <div className="space-y-4">
      {/* 导入与模拟刷卡的「结果待确认」：关掉对话框、刷新后在这里查回、按原内容重新提交或作废 */}
      <ErpPendingPanel types={['space_import', 'location_report']} className="space-y-2" onFound={(op) => (op.type === 'location_report' ? invalidateLocations() : void invalidate())} />
      {tab === 'room-categories' ? (
        <RoomCategoriesCard />
      ) : tab === 'room-rules' ? (
        <>
          <RoomCenterRulesCard />
          <HallZonesCard />
        </>
      ) : tab === 'locations' ? (
        <LocationsCard />
      ) : tab === 'plans' ? (
        <FloorplanCard />
      ) : tab === 'import' ? (
        <>
          {/* 新模版「房型台账」在前（店主 2026-12-07）；空间清单、区域清单的旧导入留在下面 */}
          <RoomTypeImportCard />
          <LegacySpaceImport />
        </>
      ) : !ledger.data ? (
        <Skeleton className="h-64" />
      ) : (
        <FloorsZonesCard ledger={ledger.data} />
      )}
    </div>
  );
}

interface SpaceDraft {
  code: string;
  floorId: number | null;
  zoneId: number | null;
  businessType: string;
  capacity: string;
  area: string;
  displayName: string;
  nameEn: string;
  sellable: boolean;
  sourceLabel: string;
  note: string;
  active: boolean;
  verifyStatus: SpaceVerifyStatus;
}

const draftOf = (s: Space | null, ledger: SpaceLedger): SpaceDraft => ({
  code: s?.code ?? '',
  floorId: s?.floorId ?? ledger.floors.find((f) => f.active)?.id ?? null,
  zoneId: s?.zoneId ?? null,
  businessType: s?.businessType ?? '',
  capacity: s?.capacity ? String(s.capacity) : '',
  area: s ? areaText(s.areaCentiM2) : '',
  displayName: s?.displayName ?? '',
  nameEn: s?.nameEn ?? '',
  sellable: s?.sellable ?? true,
  sourceLabel: s?.sourceLabel ?? '',
  note: s?.note ?? '',
  active: s?.active ?? true,
  verifyStatus: s?.verifyStatus ?? 'confirmed',
});

export function SpaceDialog({ target, ledger, onClose }: { target: Space | 'new' | null; ledger: SpaceLedger; onClose: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidateSpaces();
  const [draft, setDraft] = useState<SpaceDraft | null>(null);
  // 打开时读到的版本号：保存、核对时原样带回，对不上（刚被改过）服务端拒绝；本对话框自己核对成功后跟着更新
  const [baseVersion, setBaseVersion] = useState(0);
  const [opened, setOpened] = useState<typeof target>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (target !== opened) {
    setOpened(target);
    setDraft(target ? draftOf(target === 'new' ? null : target, ledger) : null);
    setBaseVersion(target && target !== 'new' ? target.version : 0);
    setError(null);
  }
  // 详情里显示最新的（核对、加别名后台账会刷新）
  const current = target && target !== 'new' ? (ledger.spaces.find((s) => s.id === target.id) ?? target) : null;
  if (!target || !draft) return null;
  const set = (patch: Partial<SpaceDraft>) => setDraft({ ...draft, ...patch });
  const isNew = target === 'new';
  const code = draft.code.trim().toUpperCase();
  const capacity = draft.capacity.trim() === '' ? null : Number(draft.capacity);
  const area = parseArea(draft.area);
  const problem =
    isNew && !SPACE_CODE_RE.test(code)
      ? '编码是大写字母开头、2 到 8 位的字母或数字，例如 S301'
      : draft.floorId === null
        ? '请选择楼层'
        : !draft.businessType.trim()
          ? '请填写业态'
          : capacity !== null && (!Number.isInteger(capacity) || capacity < 1 || capacity > MAX_CAPACITY)
            ? `容量要是 1 到 ${MAX_CAPACITY} 的整数（可以空着）`
            : area === undefined
              ? '面积要是大于 0 的数字，最多两位小数（可以空着）'
              : !draft.displayName.trim()
                ? '请填写显示名'
                : null;
  const zones = ledger.zones.filter((z) => z.floorId === draft.floorId && (z.active || z.id === draft.zoneId));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = {
        floorId: draft.floorId,
        zoneId: draft.zoneId,
        businessType: draft.businessType.trim(),
        capacity,
        areaCentiM2: area ?? null,
        displayName: draft.displayName.trim(),
        nameEn: draft.nameEn.trim(),
        sellable: draft.sellable,
        sourceLabel: draft.sourceLabel.trim(),
        note: draft.note.trim(),
      };
      const next = isNew
        ? await api.post<SpaceLedger>('/api/admin/spaces', { ...body, code, verifyStatus: draft.verifyStatus })
        : await api.put<SpaceLedger>(`/api/admin/spaces/${target.id}`, { ...body, active: draft.active, version: baseVersion });
      await invalidate(next);
      toast({ tone: 'success', title: isNew ? `已新建空间 ${code}` : `空间 ${target.code} 已保存` });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      width="max-w-2xl"
      onClose={busy ? () => {} : onClose}
      title={isNew ? '新建空间' : `空间 ${target.code} · ${current?.displayName ?? ''}`}
      description={isNew ? '编码按编码图写（如 S301），缺号不补；写错了到「房态房型」里点这一间「改房号」。' : '编码（房号）在「房态房型」里点这一间「改房号」，旧房号留作别名。'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {isNew ? '取消' : '关闭'}
          </Button>
          <Button variant="primary" loading={busy} disabled={!!problem} onClick={save} data-testid="space-save">
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-3">
          {isNew && (
            <Field label="编码" htmlFor="space-code" hint="大写字母开头，如 S301">
              <Input
                id="space-code"
                value={draft.code}
                maxLength={MAX_SPACE_CODE}
                onChange={(e) => set({ code: e.target.value.toUpperCase() })}
                className="num"
                data-autofocus
                data-testid="space-code"
              />
            </Field>
          )}
          <Field label="楼层" htmlFor="space-floor">
            <Select id="space-floor" value={draft.floorId ?? ''} onChange={(e) => set({ floorId: Number(e.target.value) || null, zoneId: null })} data-testid="space-floor">
              {ledger.floors
                .filter((f) => f.active || f.id === draft.floorId)
                .map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.code} {f.name}
                    {f.active ? '' : '（已停用）'}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="区域" htmlFor="space-zone" hint="可以不分区域">
            <Select id="space-zone" value={draft.zoneId ?? ''} onChange={(e) => set({ zoneId: Number(e.target.value) || null })} data-testid="space-zone">
              <option value="">不分区域</option>
              {zones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.name}
                  {z.active ? '' : '（已停用）'}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="业态" htmlFor="space-type" hint={`最多 ${MAX_BUSINESS_TYPE} 个字，可以写新的`}>
            <Input id="space-type" value={draft.businessType} maxLength={MAX_BUSINESS_TYPE} list="space-types" onChange={(e) => set({ businessType: e.target.value })} data-testid="space-type" />
            <datalist id="space-types">
              {ledger.businessTypes.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </Field>
          <Field label="容量（人）" htmlFor="space-capacity" hint="可以空着">
            <Input id="space-capacity" inputMode="numeric" value={draft.capacity} onChange={(e) => set({ capacity: e.target.value })} className="num" data-testid="space-capacity" />
          </Field>
          <Field label="面积（㎡）" htmlFor="space-area" hint="可以空着，最多两位小数">
            <Input id="space-area" inputMode="decimal" value={draft.area} onChange={(e) => set({ area: e.target.value })} className="num" />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="显示名" htmlFor="space-name" hint="对客显示，通常是品牌图上的名字">
            <Input id="space-name" value={draft.displayName} maxLength={MAX_DISPLAY_NAME} onChange={(e) => set({ displayName: e.target.value })} data-testid="space-name" />
          </Field>
          <Field label="英文名" htmlFor="space-name-en" hint="可以空着">
            <Input id="space-name-en" value={draft.nameEn} maxLength={MAX_NAME_EN} onChange={(e) => set({ nameEn: e.target.value })} />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="编码图原始标注" htmlFor="space-source" hint="如「足浴 C301 2人间」">
            <Input id="space-source" value={draft.sourceLabel} maxLength={MAX_SOURCE_LABEL} onChange={(e) => set({ sourceLabel: e.target.value })} />
          </Field>
          <Field label="备注" htmlFor="space-note">
            <Input id="space-note" value={draft.note} maxLength={MAX_SPACE_NOTE} onChange={(e) => set({ note: e.target.value })} />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Segmented
            ariaLabel="可售"
            value={draft.sellable ? 'on' : 'off'}
            onChange={(v) => set({ sellable: v === 'on' })}
            options={[
              { value: 'on', label: '可售' },
              { value: 'off', label: '不可售（暂停、改造）' },
            ]}
          />
          {isNew ? (
            <Select aria-label="核对状态" fullWidth={false} className="w-44" value={draft.verifyStatus} onChange={(e) => set({ verifyStatus: e.target.value as SpaceVerifyStatus })}>
              {SPACE_VERIFY_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {SPACE_VERIFY_LABELS[s]}
                </option>
              ))}
            </Select>
          ) : (
            <Segmented
              ariaLabel="在用"
              value={draft.active ? 'on' : 'off'}
              onChange={(v) => set({ active: v === 'on' })}
              options={[
                { value: 'on', label: '在用' },
                { value: 'off', label: '停用' },
              ]}
            />
          )}
        </div>
        {current?.room && <p className="text-[12.5px] text-ink-3">挂着客房房间「{current.room.roomNo}」：不能停用、不能改业态（先在「客房 → 房间」里取消挂接）。</p>}
        {problem && draft.code !== '' && <p className="text-[12.5px] text-clay">{problem}</p>}
        {error && <Notice tone="error" title={error} />}
        {current && (
          <>
            <VerifyPanel space={current} version={baseVersion} onVerified={setBaseVersion} />
            <AliasPanel space={current} />
          </>
        )}
      </div>
    </Dialog>
  );
}

function VerifyPanel({ space, version, onVerified }: { space: Space; version: number; onVerified: (version: number) => void }) {
  const toast = useToast();
  const invalidate = useInvalidateSpaces();
  const [status, setStatus] = useState<SpaceVerifyStatus>('confirmed');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await api.post<SpaceLedger>(`/api/admin/spaces/${space.id}/verify`, { status, note: note.trim(), version });
      await invalidate(next);
      const updated = next.spaces.find((s) => s.id === space.id);
      if (updated) onVerified(updated.version);
      toast({ tone: 'success', title: `${space.code} 改为${SPACE_VERIFY_LABELS[status]}` });
      setNote('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="space-y-2 rounded-lg border border-line p-3" data-testid="space-verify">
      <p className="flex flex-wrap items-center gap-2 text-[13.5px] font-bold">
        核对状态
        <Badge tone={VERIFY_TONE[space.verifyStatus]}>{SPACE_VERIFY_LABELS[space.verifyStatus]}</Badge>
        {space.verifiedAt && (
          <span className="text-[12px] font-normal text-ink-3">
            {space.verifiedByName ?? '系统'} · {formatDateTime(space.verifiedAt)}
            {space.verifyNote ? ` · ${space.verifyNote}` : ''}
          </span>
        )}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Select aria-label="改为" fullWidth={false} className="w-40" value={status} onChange={(e) => setStatus(e.target.value as SpaceVerifyStatus)} data-testid="space-verify-status">
          {SPACE_VERIFY_STATUSES.map((s) => (
            <option key={s} value={s}>
              改为{SPACE_VERIFY_LABELS[s]}
            </option>
          ))}
        </Select>
        <Input
          fullWidth={false}
          className="h-10 min-w-[200px] flex-1"
          placeholder="核对说明（如：店长现场按门牌核对）"
          aria-label="核对说明"
          maxLength={200}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          data-testid="space-verify-note"
        />
        <Button size="sm" variant="secondary" loading={busy} disabled={note.trim().length < 2} onClick={save} data-testid="space-verify-save">
          保存核对
        </Button>
      </div>
      {error && <Notice tone="error" title={error} />}
    </section>
  );
}

function AliasPanel({ space }: { space: Space }) {
  const toast = useToast();
  const invalidate = useInvalidateSpaces();
  const [alias, setAlias] = useState('');
  const [kind, setKind] = useState<SpaceAliasKind>('brand');
  const [showRetired, setShowRetired] = useState(false);
  const [busy, setBusy] = useState<number | 'add' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const active = space.aliases.filter((a) => a.active);
  const retired = space.aliases.filter((a) => !a.active);
  const run = async (key: number | 'add', fn: () => Promise<SpaceLedger>, done: string) => {
    setBusy(key);
    setError(null);
    try {
      await invalidate(await fn());
      toast({ tone: 'success', title: done });
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="space-y-2 rounded-lg border border-line p-3" data-testid="space-aliases">
      <p className="text-[13.5px] font-bold">别名</p>
      <p className="text-[12px] text-ink-3">品牌名、编码图原始标注、旧名都可以搜到；改名时加新的、旧的停用（留着可以搜），不删不改。不同空间可以有一样的别名（如 4 间「客房 C5」）。</p>
      {active.length === 0 ? (
        <p className="text-[12.5px] text-ink-3">还没有别名。</p>
      ) : (
        <ul className="divide-y divide-line/70 rounded-md border border-line/70">
          {active.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-[13px]">
              <Badge tone={a.kind === 'brand' ? 'lake' : 'neutral'}>{SPACE_ALIAS_LABELS[a.kind]}</Badge>
              <span className="min-w-0 flex-1 truncate font-semibold">{a.alias}</span>
              <span className="text-[12px] text-ink-4">
                {a.createdByName ?? '系统'} · {formatDateTime(a.createdAt)}
              </span>
              <Button
                size="sm"
                variant="ghost"
                loading={busy === a.id}
                onClick={() => void run(a.id, () => api.post<SpaceLedger>(`/api/admin/spaces/${space.id}/aliases/${a.id}/retire`, {}), `已停用别名「${a.alias}」`)}
              >
                停用
              </Button>
            </li>
          ))}
        </ul>
      )}
      {retired.length > 0 && (
        <div className="text-[12.5px] text-ink-3">
          <button type="button" className="font-semibold text-pine hover:underline" onClick={() => setShowRetired(!showRetired)}>
            {showRetired ? '收起' : `停用的别名 ${retired.length} 个`}
          </button>
          {showRetired && (
            <ul className="mt-1 space-y-0.5">
              {retired.map((a) => (
                <li key={a.id}>
                  {SPACE_ALIAS_LABELS[a.kind]}「{a.alias}」· {a.retiredByName ?? '系统'} {a.retiredAt ? formatDateTime(a.retiredAt) : ''} 停用
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <Select aria-label="别名类型" fullWidth={false} className="w-36" value={kind} onChange={(e) => setKind(e.target.value as SpaceAliasKind)} data-testid="space-alias-kind">
          {SPACE_ALIAS_KINDS.map((k) => (
            <option key={k} value={k}>
              {SPACE_ALIAS_LABELS[k]}
            </option>
          ))}
        </Select>
        <Input
          fullWidth={false}
          className="h-10 min-w-[180px] flex-1"
          placeholder="如：客房 C5"
          aria-label="新别名"
          maxLength={MAX_ALIAS}
          value={alias}
          onChange={(e) => setAlias(e.target.value)}
          data-testid="space-alias-input"
        />
        <Button
          size="sm"
          variant="secondary"
          loading={busy === 'add'}
          disabled={!alias.trim()}
          onClick={async () => {
            if (await run('add', () => api.post<SpaceLedger>(`/api/admin/spaces/${space.id}/aliases`, { alias: alias.trim(), kind }), `已加${SPACE_ALIAS_LABELS[kind]}「${alias.trim()}」`))
              setAlias('');
          }}
          data-testid="space-alias-add"
        >
          加别名
        </Button>
      </div>
      {error && <Notice tone="error" title={error} />}
    </section>
  );
}

/**
 * 给区域放空间（原「空间」页签里勾选以后「设区域」，店主 2026-12-11 删了那个页签挪到这里）：列出这一层在用、还不在这个区域的空间，
 * 勾上的一次放进来（带着每个空间的版本号，刚被别人改过的整批拒绝）。要拿出去：放进别的区域，或在空间详情里改成「不分区域」
 */
function ZoneSpacesDialog({ zone, ledger, onClose }: { zone: Zone; ledger: SpaceLedger; onClose: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidateSpaces();
  const zoneName = useMemo(() => new Map(ledger.zones.map((z) => [z.id, z.name])), [ledger.zones]);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const all = ledger.spaces.filter((s) => s.active && s.floorId === zone.floorId && s.zoneId !== zone.id).sort((a, b) => a.code.localeCompare(b.code, 'zh-CN', { numeric: true }));
  const key = q.trim().toLowerCase();
  const shown = key ? all.filter((s) => [s.code, s.displayName, s.businessType].some((w) => w.toLowerCase().includes(key))) : all;
  const allShown = shown.length > 0 && shown.every((s) => picked.has(s.id));
  const flip = (ids: number[], on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  const save = async () => {
    const spaces = all.filter((s) => picked.has(s.id));
    setBusy(true);
    setError(null);
    try {
      await invalidate(await api.post<SpaceLedger>('/api/admin/spaces/bulk-zone', { spaces: spaces.map((s) => ({ id: s.id, version: s.version })), zoneId: zone.id }));
      toast({ tone: 'success', title: `${spaces.length} 个空间放进了「${zone.name}」` });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={`给「${zone.name}」放空间`}
      description="勾上要放进这个区域的空间（这一层在用、还不在这个区域的）。"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={picked.size === 0} onClick={() => void save()} data-testid="zone-spaces-save">
            {picked.size ? `放进 ${picked.size} 个` : '放进来'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-4" />
          <Input className="h-11 pl-9" placeholder="搜编码、显示名或业态" aria-label="搜编码、显示名或业态" value={q} onChange={(e) => setQ(e.target.value)} data-testid="zone-spaces-search" />
        </div>
        {all.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line-strong px-4 py-6 text-center text-[13px] text-ink-3">这一层在用的空间都已经在这个区域里了。</p>
        ) : (
          <>
            <label className="tap relative flex items-center gap-2 text-[13px] text-ink-2">
              <input
                type="checkbox"
                className="size-4"
                checked={allShown}
                onChange={(e) =>
                  flip(
                    shown.map((s) => s.id),
                    e.target.checked,
                  )
                }
                data-testid="zone-spaces-all"
              />
              {key ? `全选筛出的 ${shown.length} 个` : `全选 ${shown.length} 个`}
            </label>
            <ul className="max-h-[50dvh] divide-y divide-line/70 overflow-y-auto rounded-lg border border-line">
              {shown.map((s) => (
                <li key={s.id}>
                  <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-1.5" data-testid={`zone-space-${s.code}`}>
                    <input type="checkbox" className="size-4" checked={picked.has(s.id)} onChange={(e) => flip([s.id], e.target.checked)} />
                    <span className="num min-w-14 text-[14px] font-bold">{s.code}</span>
                    <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">
                      {s.businessType}
                      {s.displayName !== s.code ? ` · ${s.displayName}` : ''}
                    </span>
                    <span className="shrink-0 text-[12.5px] text-ink-3">{s.zoneId ? `在「${zoneName.get(s.zoneId) ?? ''}」` : '不分区域'}</span>
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

// ───────────────────────── 楼层与区域 ─────────────────────────

function FloorsZonesCard({ ledger }: { ledger: SpaceLedger }) {
  const [floor, setFloor] = useState<Floor | 'new' | null>(null);
  const [zone, setZone] = useState<Zone | { floorId: number } | null>(null);
  const [filling, setFilling] = useState<Zone | null>(null);
  return (
    <Card className="p-5" data-testid="spaces-zones">
      <SectionTitle
        aside={
          <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setFloor('new')}>
            新建楼层
          </Button>
        }
      >
        楼层与区域
      </SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        系统基线是会所 1 至 3
        层；公区（大堂、男汤、休息大厅……）只建区域、不建空间。楼层、区域不删除，不用了停用（里面没有在用的空间、区域时才能停用）。导入的空间没分区域的，点区域后面的「放空间」整批放进来。
      </p>
      <div className="mt-3 space-y-3">
        {ledger.floors.map((f) => {
          const zones = ledger.zones.filter((z) => z.floorId === f.id);
          return (
            <section key={f.id} className={cn('rounded-lg border border-line', !f.active && 'opacity-70')} data-testid={`floor-${f.code}`}>
              <header className="flex flex-wrap items-center gap-2 border-b border-line/70 bg-paper-2/50 px-3 py-2">
                <span className="num text-[14.5px] font-bold">{f.code}</span>
                <span className="text-[13.5px] font-semibold">{f.name}</span>
                <span className="text-[12px] text-ink-3">
                  区域 {f.zoneCount} 个 · 在用的空间 {f.spaceCount} 个
                </span>
                {!f.active && <Badge tone="clay">已停用</Badge>}
                <span className="flex-1" />
                <Button size="sm" variant="ghost" onClick={() => setFloor(f)}>
                  编辑楼层
                </Button>
                {f.active && (
                  <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => setZone({ floorId: f.id })} data-testid={`zone-new-${f.code}`}>
                    区域
                  </Button>
                )}
              </header>
              {zones.length === 0 ? (
                <p className="px-3 py-2 text-[12.5px] text-ink-3">还没有区域。</p>
              ) : (
                <ul className="divide-y divide-line/70">
                  {zones.map((z) => (
                    <li key={z.id} className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2', !z.active && 'opacity-60')}>
                      <span className="text-[13.5px] font-semibold">{z.name}</span>
                      {z.nameEn && <span className="text-[12px] text-ink-3">{z.nameEn}</span>}
                      <span className="min-w-0 flex-1 truncate text-[12px] text-ink-4">{z.note}</span>
                      <span className="num text-[12px] text-ink-3">空间 {z.spaceCount}</span>
                      {!z.active && <Badge tone="clay">已停用</Badge>}
                      {z.active && f.active && (
                        <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => setFilling(z)} data-testid={`zone-fill-${z.name}`}>
                          放空间
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => setZone(z)}>
                        编辑
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
      {floor && <FloorDialog target={floor} onClose={() => setFloor(null)} />}
      {zone && <ZoneDialog target={zone} ledger={ledger} onClose={() => setZone(null)} />}
      {filling && <ZoneSpacesDialog zone={filling} ledger={ledger} onClose={() => setFilling(null)} />}
    </Card>
  );
}

function FloorDialog({ target, onClose }: { target: Floor | 'new'; onClose: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidateSpaces();
  const isNew = target === 'new';
  const [code, setCode] = useState(isNew ? '' : target.code);
  const [name, setName] = useState(isNew ? '' : target.name);
  const [sortOrder, setSortOrder] = useState(String(isNew ? 0 : target.sortOrder));
  const [active, setActive] = useState(isNew ? true : target.active);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const order = Number(sortOrder);
  const ok = (!isNew || FLOOR_CODE_RE.test(code.trim().toUpperCase())) && name.trim().length > 0 && Number.isInteger(order) && order >= 0 && order <= 9999;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = isNew
        ? await api.post<SpaceLedger>('/api/admin/spaces/floors', { code: code.trim().toUpperCase(), name: name.trim(), sortOrder: order })
        : await api.put<SpaceLedger>(`/api/admin/spaces/floors/${target.id}`, { name: name.trim(), sortOrder: order, active, version: target.version });
      await invalidate(next);
      toast({ tone: 'success', title: isNew ? `已新建楼层 ${code.trim().toUpperCase()}` : '楼层已保存' });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={isNew ? '新建楼层' : `编辑楼层 ${target.code}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={!ok} onClick={save}>
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-4">
          {isNew && (
            <Field label="编码" htmlFor="floor-code" hint="如 L4、B1，建好后不能改">
              <Input fullWidth={false} id="floor-code" className="num w-28" maxLength={4} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} data-autofocus />
            </Field>
          )}
          <Field label="名称" htmlFor="floor-name">
            <Input fullWidth={false} id="floor-name" className="w-40" maxLength={MAX_FLOOR_NAME} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="排序" htmlFor="floor-order">
            <Input fullWidth={false} id="floor-order" type="number" min={0} max={9999} className="num w-24" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} />
          </Field>
        </div>
        {!isNew && (
          <Segmented
            ariaLabel="楼层状态"
            value={active ? 'on' : 'off'}
            onChange={(v) => setActive(v === 'on')}
            options={[
              { value: 'on', label: '在用' },
              { value: 'off', label: '停用' },
            ]}
          />
        )}
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

function ZoneDialog({ target, ledger, onClose }: { target: Zone | { floorId: number }; ledger: SpaceLedger; onClose: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidateSpaces();
  const existing = 'id' in target ? target : null;
  const floor = ledger.floors.find((f) => f.id === target.floorId);
  const [name, setName] = useState(existing?.name ?? '');
  const [nameEn, setNameEn] = useState(existing?.nameEn ?? '');
  const [note, setNote] = useState(existing?.note ?? '');
  const [sortOrder, setSortOrder] = useState(String(existing?.sortOrder ?? 0));
  const [active, setActive] = useState(existing?.active ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const order = Number(sortOrder);
  const ok = name.trim().length > 0 && Number.isInteger(order) && order >= 0 && order <= 9999;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = { name: name.trim(), nameEn: nameEn.trim(), note: note.trim(), sortOrder: order };
      const next = existing
        ? await api.put<SpaceLedger>(`/api/admin/spaces/zones/${existing.id}`, { ...body, active, version: existing.version })
        : await api.post<SpaceLedger>('/api/admin/spaces/zones', { ...body, floorId: target.floorId });
      await invalidate(next);
      toast({ tone: 'success', title: existing ? '区域已保存' : `已新建区域「${body.name}」` });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={existing ? `编辑区域「${existing.name}」` : `${floor?.code ?? ''} 新建区域`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={!ok} onClick={save} data-testid="zone-save">
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="区域名" htmlFor="zone-name">
            <Input id="zone-name" maxLength={MAX_ZONE_NAME} value={name} onChange={(e) => setName(e.target.value)} data-autofocus data-testid="zone-name" />
          </Field>
          <Field label="英文名" htmlFor="zone-name-en" hint="可以空着">
            <Input id="zone-name-en" maxLength={MAX_NAME_EN} value={nameEn} onChange={(e) => setNameEn(e.target.value)} />
          </Field>
        </div>
        <Field label="备注" htmlFor="zone-note">
          <Textarea id="zone-note" maxLength={MAX_SPACE_NOTE} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <div className="flex flex-wrap items-center gap-4">
          <Field label="排序" htmlFor="zone-order">
            <Input fullWidth={false} id="zone-order" type="number" min={0} max={9999} className="num w-24" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} />
          </Field>
          {existing && (
            <Segmented
              ariaLabel="区域状态"
              value={active ? 'on' : 'off'}
              onChange={(v) => setActive(v === 'on')}
              options={[
                { value: 'on', label: '在用' },
                { value: 'off', label: '停用' },
              ]}
            />
          )}
        </div>
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

/**
 * 旧模版（空间清单、区域清单）：点开才渲染。不用 <details>：收起的 <details> 里的内容不推进动画，
 * 里面卡片的入场动画一直结束不了（量页面宽度的用例等动画结束时会卡住）
 */
function LegacySpaceImport() {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-lg border border-line bg-card px-4 py-3" data-testid="space-import-legacy">
      <button type="button" className="text-[13px] font-semibold text-ink-2 hover:text-ink" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid="space-import-legacy-toggle">
        {open ? '收起' : '展开'}旧模版：空间清单、区域清单（逐个空间，CSV）
      </button>
      {open && (
        <div className="mt-3">
          <SpaceImportCard />
        </div>
      )}
    </div>
  );
}
