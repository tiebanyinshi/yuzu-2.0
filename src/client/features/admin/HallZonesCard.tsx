// 后台「房间 → 房型与房价」下面的「休息大厅分区与床位」（福田店 FT-15，2026-11-26，docs/FUTIAN_1126.md）。
// 店主 2026-12-14（docs/CRM_ROOM_FLOW.md 第 50 节）：「休息大厅分区与床位这里不要分第几排了，直接按导入的 L1 排这样去分」——
// 分区按床位号自动分（字母 + 第一位数字，L101 → L1 排，`lobbyRowOf`），原来自己建分区（A 区、第一排……）、把床位勾进分区、删分区的那一套去掉了
// （hall_zones 里存着的不删、不再出在房态上）。这里按排列床位，能改编号（8.2.37 第三项：全店唯一，重复的当场拦下、写明是哪张床位）、加床位。
// 床位本身是空间台账里的空间：要加床位也可以用上面房型卡片的「设数量」（休息大厅），停用床位在空间台账里停用。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus } from 'lucide-react';
import { BED_NO_RE, bedLabel, lobbyRowName, normalizeBedNo, type HallBedSaved, type HallZonesAdmin } from '@shared/room-center';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Dialog } from '../../components/Overlay';
import { Button, Card, Field, Input, Notice, SectionTitle, Skeleton } from '../../components/ui';
import { bedGroups } from './hallBedSelect';

const KEY = ['admin', 'hall-zones'] as const;

export function HallZonesCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<HallZonesAdmin>('/api/admin/hall-zones') });
  /** 改编号的床位；'new' 为加床位 */
  const [bedEdit, setBedEdit] = useState<HallZonesAdmin['beds'][number] | 'new' | null>(null);
  if (q.isPending) return <Skeleton className="h-40" />;
  if (q.isError && !q.data) return <LoadFailed title="大厅床位没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  const d = q.data!;
  const groups = bedGroups(d.beds);
  return (
    <Card className="space-y-4 p-5" data-testid="hall-zones">
      <SectionTitle>休息大厅分区与床位</SectionTitle>
      <p className="text-[13px] text-ink-2">按床位号自动分排：L101～L109 是 L1 排（字母加第一位数字），改床位号就跟着换排。</p>
      {d.beds.length === 0 ? (
        <p className="text-[13px] text-ink-3">空间台账里还没有休息大厅的床位</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2" data-testid="hall-rows">
            {groups.map((g) => (
              <span key={g.row ?? ''} className="inline-flex items-center gap-1.5 rounded-full bg-paper-2 px-3 py-1 text-[13px] font-semibold" data-testid={`hall-row-${g.row ?? 'none'}`}>
                {g.row ? lobbyRowName(g.row) : '分不出排'} <span className="text-[12px] font-normal text-ink-3">{g.beds.length} 张</span>
              </span>
            ))}
          </div>
          <div className="space-y-3" data-testid="hall-beds">
            {groups.map((g) => (
              <section key={g.row ?? ''} aria-label={g.row ? lobbyRowName(g.row) : '分不出排的床位'}>
                <p className="mb-1.5 text-[12px] font-semibold text-ink-3">{g.row ? lobbyRowName(g.row) : '床位号分不出排（只有字母、数字不到两位）'}</p>
                <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {g.beds.map((b) => (
                    <li key={b.spaceId} className="flex items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-[13px]" data-testid={`hall-bed-${b.code}`} data-row={g.row ?? ''}>
                      <span className="num w-16 font-bold" data-testid={`hall-bed-no-${b.code}`}>
                        {bedLabel(b)}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-ink-3">
                        {b.name}
                        {b.bedNo && <span className="ml-1 text-[12px]">· 台账 {b.code}</span>}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Pencil className="size-3.5" />}
                        onClick={() => setBedEdit(b)}
                        aria-label={`改 ${bedLabel(b)} 的编号`}
                        data-testid={`hall-bed-edit-${b.code}`}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" icon={<Plus className="size-4" />} disabled={d.beds.length === 0} onClick={() => setBedEdit('new')} data-testid="hall-bed-add">
          加床位
        </Button>
      </div>
      {bedEdit && (
        <BedNoDialog
          bed={bedEdit === 'new' ? null : bedEdit}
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
    </Card>
  );
}

/**
 * 改床位编号 / 加床位（8.2.37 第三项）：2～10 位字母或数字，自动去首尾空格、转大写；全店唯一，重复的服务端拦下并写明是哪张床位。
 * 改的是有进行中手牌的床位：先提醒「编号修改仅影响新开牌显示」，历史单据不回写。加床位时不填编号按原规则自动编号
 */
function BedNoDialog({ bed, onClose, onSaved }: { bed: HallZonesAdmin['beds'][number] | null; onClose: () => void; onSaved: (r: HallBedSaved) => void }) {
  const [value, setValue] = useState(bed ? bedLabel(bed) : '');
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
            // 店主 2026-12-14：分区按床位号的排自动分，加床位不再选分区
            body: { bedNo: no || null, zoneId: null, clientKey: key },
            summary: `加床位${no ? ` · 编号 ${no}` : '（自动编号）'}`,
            staffName: session.staff.displayName,
          }),
        );
      }
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '加床位结果待确认', body: '已记在本机：请在页面上方查回、按原内容重新提交或作废，确认前不要再加一次。' });
        onClose();
      } else setError(errorMessage(e));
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
        <Field label="编号" hint="2～10 位字母或数字，全店不能重复；字母加第一位数字就是它在哪一排（L101 在 L1 排）" error={bad ? '编号是 2～10 位字母或数字' : undefined}>
          <Input value={value} maxLength={12} onChange={(e) => setValue(e.target.value)} placeholder={bed ? bed.code : '不填自动编号'} data-autofocus data-testid="hall-bed-no-input" />
        </Field>
        {error && <Notice tone="error" title={error} data-testid="hall-bed-no-error" />}
      </div>
    </Dialog>
  );
}
