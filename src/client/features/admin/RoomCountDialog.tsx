// 房态中心房型的「批量建房间」（店主 2026-11-24 设数量；2026-12-02 改成填新建几间、默认用房型的「房间编号开头字母」）：
// 选这个房型里的一种业态，填一次新建几间（几个床位），按「编码前缀 + 补零序号」一次建进空间台账（显示名 = 名称前缀 + 序号），
// 房态中心马上多出这些卡片；单间的显示名建好后在「房间」里改（RoomNamesDialog）。服务端照旧收「设成几间」= 现有 + 新建。
// 先预览（现有几间、要新建几间、编码从哪到哪、有没有编码已被占）再保存；保存带着预览时看到的「现有几间」，期间有变化服务端拒绝。
// 保存带操作编号（与空间台账导入同一个类型 space_import）：没收到结果时记在本机，在空间台账页面上方查回、原样重提或作废，
// 确认前不能改了设置再保存（免得原来那次晚到，用旧的设置建了）。客房（第 2 批 2e）只在客房这一类的房型下建：带 hotelCategoryId，
// 同一个事务里建好客房房间、挂上房型选的客房房型，建好就能入住。
// 比现有的少不在这里减：停用到空间台账里一间间停（停用前会检查有没有客人、有没有挂客房）。

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { RoomCategory } from '@shared/room-center';
import { MAX_CAPACITY, SPACE_BATCH_MAX, type SpaceBatchResult } from '@shared/spaces';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpRecorded } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Button, Field, Input, Notice, Select, Skeleton } from '../../components/ui';
import { useSpaceLedger, useInvalidateSpaces } from '../spaces/queries';
import { QtyInput } from '../../components/QtyInput';
import { optionList } from './formParts';

/** 默认的编码前缀与名称前缀：房型设了开头字母用它，否则大厅类 BED、其余 R；名称前缀大厅类按床位算 */
function defaults(businessType: string, codePrefix: string | null) {
  const lobby = /大厅|大堂|休息区|休息厅/.test(businessType);
  return { prefix: codePrefix ?? (lobby ? 'BED' : 'R'), namePrefix: lobby ? '床位 ' : `${businessType} ` };
}

const intOrNull = (v: string) => (v.trim() === '' ? null : Number.isInteger(Number(v)) ? Number(v) : NaN);

/** category：房型（树上的「台位 → 业态」传这一种业态，noun 写「台位」，店主 2026-12-10） */
export function RoomCountDialog({
  category,
  counts,
  noun = '房间',
  hotelCategoryId,
  onClose,
}: {
  category: Pick<RoomCategory, 'name' | 'businessTypes' | 'codePrefix'>;
  counts: Map<string, number>;
  noun?: '房间' | '台位' | '客房';
  /** 客房：在这个客房房型下建（同时建客房房间） */
  hotelCategoryId?: number;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const session = useSession();
  // 上一次「设数量 / 导入」结果待确认（含还在路上的）：先在页面上方查回、重提或作废
  const blocked = useErpRecorded(['space_import']).length > 0;
  const invalidate = useInvalidateSpaces();
  const ledger = useSpaceLedger();
  const [businessType, setBusinessType] = useState(category.businessTypes[0] ?? '');
  // 现有几间只用来显示：交给服务端的是「新建几间」（add），设成几间由服务端按它读到的现有数算（Codex 审查 582c463、1fd308e）
  const opened = counts.get(businessType) ?? 0;
  const [add, setAdd] = useState(1);
  const [floorId, setFloorId] = useState<number | null>(null);
  const [zoneId, setZoneId] = useState<number | null>(null);
  const [prefix, setPrefix] = useState(defaults(businessType, category.codePrefix).prefix);
  const [namePrefix, setNamePrefix] = useState(defaults(businessType, category.codePrefix).namePrefix);
  const [start, setStart] = useState('');
  const [capacity, setCapacity] = useState(1);
  const [hint, setHint] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 换业态：现有数量、前缀跟着换
  useEffect(() => {
    const d = defaults(businessType, category.codePrefix);
    setPrefix(d.prefix);
    setNamePrefix(d.namePrefix);
    setAdd(1);
    setStart('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessType]);
  // 楼层默认：这种业态已有空间所在的那一层，没有就第一层
  const floors = (ledger.data?.floors ?? []).filter((f) => f.active);
  useEffect(() => {
    if (!ledger.data || floorId !== null) return;
    const sample = ledger.data.spaces.find((s) => s.active && s.businessType === businessType);
    setFloorId(sample?.floorId ?? floors[0]?.id ?? null);
    setZoneId(sample?.zoneId ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ledger.data, businessType]);
  const zones = (ledger.data?.zones ?? []).filter((z) => z.active && z.floorId === floorId);

  const st = intOrNull(start);
  const cap = capacity;
  const valid = businessType && floorId !== null && /^[A-Za-z]{1,4}$/.test(prefix.trim()) && !Number.isNaN(st);
  const body = {
    businessType,
    add,
    floorId,
    zoneId,
    prefix: prefix.trim().toUpperCase(),
    start: st,
    width: 3,
    namePrefix,
    capacity: cap,
    ...(hotelCategoryId === undefined ? {} : { categoryId: hotelCategoryId }),
  };
  const bodyKey = JSON.stringify(body);
  const [debounced, setDebounced] = useState(bodyKey);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(bodyKey), 300);
    return () => clearTimeout(t);
  }, [bodyKey]);
  const preview = useQuery({
    queryKey: ['admin', 'spaces', 'batch-preview', debounced],
    queryFn: () => api.post<SpaceBatchResult>('/api/admin/spaces/batch', { ...(JSON.parse(debounced) as object), preview: true }),
    enabled: !!valid && debounced === bodyKey,
    retry: false,
  });
  const p = valid && debounced === bodyKey ? preview.data : undefined;
  const current = p?.current ?? opened;

  const save = async () => {
    if (!p || !p.create || p.taken.length) return;
    if (blocked) return setError('上一次设数量或导入的结果待确认：请先在页面上方查回、按原内容重新提交或作废，再保存');
    setSaving(true);
    setError(null);
    const key = uuid();
    try {
      const r = await sendErpOp<SpaceBatchResult>({
        key,
        type: 'space_import',
        url: '/api/admin/spaces/batch',
        body: { ...body, start: p.start, current: p.current, clientKey: key },
        summary: `批量建${noun} · ${hotelCategoryId === undefined ? businessType : category.name} 新建 ${p.create} 间（${p.current} → ${p.target}，${p.codesFirst[0]} 起）`,
        staffName: session.staff.displayName,
      });
      toast({
        tone: 'success',
        title: hotelCategoryId === undefined ? `已新建 ${r.created ?? 0} 间「${businessType}」，现在共 ${r.target} 间` : `已在「${category.name}」新建 ${r.created ?? 0} 间客房，能入住了`,
      });
      await invalidate();
      await qc.invalidateQueries({ queryKey: ['admin', 'room-categories'] });
      await qc.invalidateQueries({ queryKey: ['room-center'] });
      // 客房：「房间 → 客房」的房间清单与客房房态
      if (hotelCategoryId !== undefined) await qc.invalidateQueries({ queryKey: ['rooms'] });
      onClose();
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '批量建房间结果待确认', body: '已记在本机：请在页面上方查回、按原内容重新提交或作废；确认前不要改了设置再保存。' });
        onClose();
      } else if (e instanceof ErpPendingStoreError) setError(e.message);
      else {
        setError(errorMessage(e));
        void preview.refetch();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onClose={saving ? () => {} : onClose}
      title={`批量建${noun} · ${category.name}`}
      description={
        hotelCategoryId === undefined
          ? '填这种业态一次新建几间（大厅填几个床位），按开头字母 + 序号编号，建进空间台账，房态中心马上就有。单间的名字建好后在「房间」里改；要减少请到空间台账里停用。'
          : '填一次新建几间客房，按开头字母 + 序号编号，建进空间台账，同时建好客房房间、挂上这个房型选的客房房型，房态「客房」马上能入住。'
      }
      width="max-w-xl"
      footer={
        <>
          {error && (
            <span className="mr-auto self-center text-[13px] text-clay" data-testid="room-count-error">
              {error}
            </span>
          )}
          <Button variant="secondary" size="lg" onClick={onClose} disabled={saving}>
            取消
          </Button>
          <Button variant="primary" size="lg" loading={saving} disabled={!p || !p.create || p.taken.length > 0 || blocked} onClick={() => void save()} data-testid="room-count-save">
            {p && p.create ? `新建 ${p.create} 间` : '保存'}
          </Button>
        </>
      }
    >
      {ledger.isPending ? (
        <Skeleton className="h-48" />
      ) : ledger.isError && !ledger.data ? (
        <LoadFailed title="空间台账没取回来" onRetry={() => void ledger.refetch()} retrying={ledger.isFetching} />
      ) : category.businessTypes.length === 0 ? (
        <Notice tone="warning" title="这个房型还没有业态">
          先点「修改」给它加一种业态（比如「休息大厅」），再批量建房间。
        </Notice>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="业态">
              <Select value={businessType} onChange={(e) => setBusinessType(e.target.value)} data-testid="room-count-type">
                {optionList(category.businessTypes, (t) => [t, `${t}（现有 ${counts.get(t) ?? 0} 间）`])}
              </Select>
            </Field>
            <Field label={`新建几间（现有 ${current} 间）`}>
              <QtyInput
                value={add}
                min={1}
                max={SPACE_BATCH_MAX}
                onChange={setAdd}
                onHint={setHint}
                label="新建几间"
                className="rounded-md border border-line-strong bg-card h-11 w-full text-[15px]"
                testId="room-count-target"
              />
            </Field>
            <Field label="放在哪一层">
              <Select
                value={floorId ?? ''}
                onChange={(e) => {
                  setFloorId(e.target.value ? Number(e.target.value) : null);
                  setZoneId(null);
                }}
                data-testid="room-count-floor"
              >
                {floors.length === 0 && <option value="">先在空间台账里建楼层</option>}
                {optionList(floors, (f) => [f.id, `${f.code} ${f.name}`])}
              </Select>
            </Field>
            <Field label="区域（可不选）">
              <Select value={zoneId ?? ''} onChange={(e) => setZoneId(e.target.value ? Number(e.target.value) : null)} data-testid="room-count-zone">
                <option value="">不选</option>
                {optionList(zones, (z) => [z.id, z.name])}
              </Select>
            </Field>
            <Field
              label="开头字母（1–4 个字母）"
              hint={`编码 = 开头字母 + 三位序号，例如 ${prefix.trim() || 'U'}001${category.codePrefix ? `；房型设的是 ${category.codePrefix}` : '；可在「修改」里给房型设默认的开头字母'}`}
            >
              <Input value={prefix} maxLength={4} onChange={(e) => setPrefix(e.target.value.toUpperCase())} data-testid="room-count-prefix" />
            </Field>
            <Field label="起始序号" hint="不填：接着这个前缀已有的最大序号">
              <Input type="number" inputMode="numeric" min={0} value={start} onChange={(e) => setStart(e.target.value)} placeholder="自动" data-testid="room-count-start" />
            </Field>
            <Field label="名称前缀" hint="卡片上显示：名称前缀 + 序号，例如「床位 001」">
              <Input value={namePrefix} maxLength={20} onChange={(e) => setNamePrefix(e.target.value)} data-testid="room-count-name" />
            </Field>
            <Field label="每间容量（人）">
              <QtyInput
                value={capacity}
                max={MAX_CAPACITY}
                onChange={setCapacity}
                onHint={setHint}
                label="每间容量"
                className="rounded-md border border-line-strong bg-card h-11 w-full text-[15px]"
                testId="room-count-capacity"
              />
            </Field>
          </div>
          {hint && (
            <p className="text-[13px] text-clay" role="status" data-testid="room-count-hint">
              {hint}
            </p>
          )}
          <div className="rounded-lg border border-line bg-paper-2 px-4 py-3 text-[13.5px] text-ink-2" data-testid="room-count-preview">
            {!valid ? (
              <span>填好数量、楼层、开头字母后自动预览</span>
            ) : preview.isError ? (
              <span className="text-clay">{errorMessage(preview.error)}</span>
            ) : !p ? (
              <span>正在预览…</span>
            ) : p.create === 0 ? (
              <span>
                「{p.businessType}」已经是 <b className="num">{p.current}</b> 间，不用新建
              </span>
            ) : (
              <div className="space-y-1">
                <p>
                  现有 <b className="num">{p.current}</b> 间 → 设成 <b className="num">{p.target}</b> 间：新建 <b className="num text-pine">{p.create}</b> 间
                  {p.create > SPACE_BATCH_MAX && `（一次最多 ${SPACE_BATCH_MAX}）`}
                </p>
                <p className="num text-ink-3">
                  编码 {p.codesFirst.join('、')}
                  {p.codesLast.length > 0 && ` … ${p.codesLast.join('、')}`}
                </p>
                {p.taken.length > 0 && (
                  <p className="text-clay" data-testid="room-count-taken">
                    编码 {p.taken.slice(0, 5).join('、')}
                    {p.taken.length > 5 && ` 等 ${p.taken.length} 个`} 已在台账里：换开头字母或起始序号
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
