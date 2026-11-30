// 后台「空间台账 → 房态中心房型」下面的「休息大厅分区与床位」（福田店 FT-15，2026-11-26，docs/FUTIAN_1126.md）：
// 自定义分区名称（A 区、B 区，或第一排、第二排……），把休息大厅一类的床位归到分区里；开单选床位时按分区列。
// 床位本身是空间台账里的空间：要加床位用上面房型卡片的「设数量」（休息大厅），停用床位在空间台账里停用。
// 8.2.37（店主 2026-11-30《房态中心改造》第二项 2.1）：删分区先弹确认，写明分区里还有几张床位；有床位时选「转为未分区」（默认）或「取消删除」。
// 删掉的分区只是停用（hall_zones.active = false），床位挪出来不在任何分区；历史单据不记分区，删了不影响历史。
// 8.2.37 第三项：床位自定义编号（床位号）——每张床位旁「改编号」，下面「加床位」可填编号（不填按原规则自动编号）；全店唯一，重复的当场拦下、写明是哪张床位。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus } from 'lucide-react';
import { BED_NO_RE, bedLabel, normalizeBedNo, type HallBedSaved, type HallZonesAdmin } from '@shared/room-center';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Dialog } from '../../components/Overlay';
import { Button, Card, Field, Input, Notice, SectionTitle, Select, Skeleton } from '../../components/ui';

const KEY = ['admin', 'hall-zones'] as const;

export function HallZonesCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<HallZonesAdmin>('/api/admin/hall-zones') });
  const [name, setName] = useState('');
  const [edits, setEdits] = useState<Record<number, number | null>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 正在确认删除的分区（2.1） */
  const [removing, setRemoving] = useState<HallZonesAdmin['zones'][number] | null>(null);
  /** 改编号的床位；'new' 为加床位 */
  const [bedEdit, setBedEdit] = useState<HallZonesAdmin['beds'][number] | 'new' | null>(null);
  const run = async (fn: () => Promise<HallZonesAdmin>, ok: string) => {
    setBusy(true);
    setError(null);
    try {
      qc.setQueryData(KEY, await fn());
      void qc.invalidateQueries({ queryKey: ['room-center'] });
      toast({ tone: 'success', title: ok });
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  if (q.isPending) return <Skeleton className="h-40" />;
  if (q.isError && !q.data) return <LoadFailed title="大厅分区没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  const d = q.data!;
  const zones = d.zones.filter((z) => z.active);
  const changed = Object.entries(edits).filter(([id, z]) => d.beds.find((b) => b.spaceId === Number(id))?.zoneId !== z);
  return (
    <Card className="space-y-4 p-5" data-testid="hall-zones">
      <SectionTitle>休息大厅分区与床位</SectionTitle>
      <p className="text-[13px] text-ink-2">分区名称自己定（A 区、第一排……），把床位归进去；大厅开单选床位时按分区列。要加床位用上面房型的「设数量」（休息大厅）。</p>
      <div className="flex flex-wrap items-center gap-2">
        {zones.map((z) => (
          <span key={z.id} className="inline-flex items-center gap-1.5 rounded-full bg-paper-2 py-1 pr-1 pl-3 text-[13px] font-semibold" data-testid={`hall-zone-${z.name}`}>
            {z.name} <span className="text-[12px] font-normal text-ink-3">{z.beds} 张</span>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setRemoving(z)} aria-label={`删掉分区${z.name}`} data-testid={`hall-zone-remove-${z.name}`}>
              删
            </Button>
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <Input
            fullWidth={false}
            className="w-32"
            value={name}
            maxLength={12}
            onChange={(e) => setName(e.target.value)}
            placeholder="新分区名称"
            aria-label="新分区名称"
            data-testid="hall-zone-name"
          />
          <Button
            variant="secondary"
            icon={<Plus className="size-4" />}
            disabled={busy || !name.trim()}
            onClick={async () => {
              if (await run(() => api.post<HallZonesAdmin>('/api/admin/hall-zones', { name: name.trim(), sortOrder: zones.length + 1 }), `已加分区「${name.trim()}」`)) setName('');
            }}
            data-testid="hall-zone-add"
          >
            加分区
          </Button>
        </span>
      </div>
      {d.beds.length === 0 ? (
        <p className="text-[13px] text-ink-3">空间台账里还没有休息大厅的床位</p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" data-testid="hall-beds">
          {d.beds.map((b) => (
            <li key={b.spaceId} className="flex items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-[13px]">
              <span className="num w-16 font-bold" data-testid={`hall-bed-no-${b.code}`}>
                {bedLabel(b)}
              </span>
              <span className="min-w-0 flex-1 truncate text-ink-3">
                {b.name}
                {b.bedNo && <span className="ml-1 text-[12px]">· 台账 {b.code}</span>}
              </span>
              <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setBedEdit(b)} aria-label={`改 ${bedLabel(b)} 的编号`} data-testid={`hall-bed-edit-${b.code}`} />
              <Select
                fullWidth={false}
                className="w-28"
                value={(b.spaceId in edits ? edits[b.spaceId] : b.zoneId) ?? ''}
                onChange={(e) => setEdits((m) => ({ ...m, [b.spaceId]: e.target.value ? Number(e.target.value) : null }))}
                aria-label={`${b.code} 的分区`}
                data-testid={`hall-bed-${b.code}`}
              >
                <option value="">不分区</option>
                {zones.map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.name}
                  </option>
                ))}
              </Select>
            </li>
          ))}
        </ul>
      )}
      {error && <Notice tone="error" title={error} />}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" icon={<Plus className="size-4" />} disabled={busy || d.beds.length === 0} onClick={() => setBedEdit('new')} data-testid="hall-bed-add">
          加床位
        </Button>
        <Button
          variant="primary"
          disabled={busy || changed.length === 0}
          onClick={async () => {
            if (
              await run(
                () => api.put<HallZonesAdmin>('/api/admin/hall-zones/beds', { beds: changed.map(([id, zoneId]) => ({ spaceId: Number(id), zoneId })) }),
                `已保存 ${changed.length} 张床位的分区`,
              )
            )
              setEdits({});
          }}
          data-testid="hall-beds-save"
        >
          保存床位分区{changed.length ? `（${changed.length}）` : ''}
        </Button>
      </div>
      {bedEdit && (
        <BedNoDialog
          bed={bedEdit === 'new' ? null : bedEdit}
          zones={zones}
          onClose={() => setBedEdit(null)}
          onSaved={(r) => {
            qc.setQueryData(KEY, r.admin);
            void qc.invalidateQueries({ queryKey: ['room-center'] });
            void qc.invalidateQueries({ queryKey: ['admin', 'spaces'] });
            toast(r.notice ? { tone: 'info', title: '编号已改', body: r.notice } : { tone: 'success', title: bedEdit === 'new' ? '已加床位' : '编号已改' });
            setBedEdit(null);
          }}
        />
      )}
      {removing && (
        <RemoveZoneDialog
          zone={removing}
          busy={busy}
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            const z = removing;
            const ok = await run(
              () => api.put<HallZonesAdmin>(`/api/admin/hall-zones/${z.id}`, { name: z.name, sortOrder: z.sortOrder, active: false }),
              z.beds ? `已删掉「${z.name}」，${z.beds} 张床位转为未分区` : `已删掉「${z.name}」`,
            );
            if (ok) {
              setRemoving(null);
              // 没保存的床位分区里选了这个分区的，去掉（不然保存时报「分区刚被停用」）
              setEdits((m) => Object.fromEntries(Object.entries(m).filter(([, zoneId]) => zoneId !== z.id)));
            }
          }}
        />
      )}
    </Card>
  );
}

/** 删分区的确认（2.1）：没有床位直接确认；有床位时二选一——床位转为未分区（推荐）或取消删除 */
function RemoveZoneDialog({ zone, busy, onClose, onConfirm }: { zone: HallZonesAdmin['zones'][number]; busy: boolean; onClose: () => void; onConfirm: () => void }) {
  const [how, setHow] = useState<'unzone' | 'cancel'>('unzone');
  const cancel = zone.beds > 0 && how === 'cancel';
  return (
    <Dialog
      open
      onClose={onClose}
      title={`确认删除分区【${zone.name}】？`}
      description={zone.beds > 0 ? `该分区还有 ${zone.beds} 个床位` : '该分区没有床位'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {cancel ? '关闭' : '取消'}
          </Button>
          <Button variant="danger" onClick={cancel ? onClose : onConfirm} disabled={busy || cancel} data-testid="hall-zone-remove-confirm">
            确认删除
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[14px]" data-testid="hall-zone-remove-dialog">
        {zone.beds > 0 ? (
          <div role="radiogroup" aria-label="床位怎么处理" className="space-y-2">
            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-line px-3 py-2.5 has-[:checked]:border-pine has-[:checked]:bg-pine-soft">
              <input type="radio" name="zone-remove" className="mt-1" checked={how === 'unzone'} onChange={() => setHow('unzone')} data-testid="hall-zone-remove-unzone" />
              <span>
                <b>床位转为「未分区」</b>（推荐）
                <span className="block text-[13px] text-ink-3">{zone.beds} 个床位保留，开单时列在「未分区」里，以后可以再归到别的分区</span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-line px-3 py-2.5 has-[:checked]:border-pine has-[:checked]:bg-pine-soft">
              <input type="radio" name="zone-remove" className="mt-1" checked={how === 'cancel'} onChange={() => setHow('cancel')} data-testid="hall-zone-remove-cancel" />
              <span>
                <b>取消删除</b>
                <span className="block text-[13px] text-ink-3">分区和床位都不变</span>
              </span>
            </label>
          </div>
        ) : (
          <p className="text-ink-2">删掉以后开单选床位时不再列这个分区。</p>
        )}
        <p className="text-[13px] text-ink-3">历史单据不记分区，删除不影响历史数据。</p>
      </div>
    </Dialog>
  );
}

/**
 * 改床位编号 / 加床位（8.2.37 第三项）：2～10 位字母或数字，自动去首尾空格、转大写；全店唯一，重复的服务端拦下并写明是哪张床位。
 * 改的是有进行中手牌的床位：先提醒「编号修改仅影响新开牌显示」，历史单据不回写。加床位时不填编号按原规则自动编号
 */
function BedNoDialog({ bed, zones, onClose, onSaved }: { bed: HallZonesAdmin['beds'][number] | null; zones: HallZonesAdmin['zones']; onClose: () => void; onSaved: (r: HallBedSaved) => void }) {
  const [value, setValue] = useState(bed ? bedLabel(bed) : '');
  const [zoneId, setZoneId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const no = normalizeBedNo(value);
  const bad = no !== '' && !BED_NO_RE.test(no);
  const session = useSession();
  const toast = useToast();
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      if (bed) onSaved(await api.put<HallBedSaved>(`/api/admin/hall-zones/beds/${bed.spaceId}/no`, { bedNo: no || null }));
      else {
        // 加床位带操作编号（与设数量同一类）：没收到结果时记在本机，页面上方查回、原样重提或作废，不会多建
        const key = uuid();
        onSaved(
          await sendErpOp<HallBedSaved>({
            key,
            type: 'space_import',
            url: '/api/admin/hall-zones/beds/new',
            body: { bedNo: no || null, zoneId, clientKey: key },
            summary: `加床位${no ? ` · 编号 ${no}` : '（自动编号）'}`,
            staffName: session.staff.displayName,
          }),
        );
      }
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '加床位结果待确认', body: '已记在本机：请在页面上方查回、按原内容重新提交或作废，确认前不要再加一次。' });
        onClose();
      } else if (e instanceof ErpPendingStoreError) setError(e.message);
      else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={bed ? `改床位 ${bedLabel(bed)} 的编号` : '加床位'}
      description={bed ? `台账编码 ${bed.code}（不变）；清空就用台账编码` : '编号不填按原规则自动编号；楼层、区域、业态照最近建的那张床位'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={busy || bad || (!!bed && no === bedLabel(bed))} data-testid="hall-bed-no-save">
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-3" data-testid="hall-bed-no-dialog">
        {bed?.inUse && <Notice tone="warning" title="该床位有进行中的手牌，编号修改仅影响新开牌显示" data-testid="hall-bed-in-use" />}
        <Field label="编号" hint="2～10 位字母或数字，全店不能重复" error={bad ? '编号是 2～10 位字母或数字' : undefined}>
          <Input value={value} maxLength={12} onChange={(e) => setValue(e.target.value)} placeholder={bed ? bed.code : '不填自动编号'} data-autofocus data-testid="hall-bed-no-input" />
        </Field>
        {!bed && (
          <Field label="分区">
            <Select value={zoneId ?? ''} onChange={(e) => setZoneId(e.target.value ? Number(e.target.value) : null)} data-testid="hall-bed-new-zone">
              <option value="">未分区</option>
              {zones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {error && <Notice tone="error" title={error} data-testid="hall-bed-no-error" />}
      </div>
    </Dialog>
  );
}
