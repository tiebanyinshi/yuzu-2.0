// 部门登记入库（docs/DEPT_ASSETS.md 第 6.2 节）：供应商直接送到部门的、自己买的。选东西、点数、拍照，交给库管签字。

import { useMemo, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { ArrowLeft, Trash2 } from 'lucide-react';
import { DEPT_INBOUND_KINDS, DEPT_INBOUND_MAX_LINES, DEPT_INBOUND_MAX_PHOTOS, type DeptInboundKind, type DeptInboundPo } from '@shared/dept-inbound';
import { parseYuan } from '@shared/money';
import { formatQty, parseQty } from '@shared/quantity';
import type { ImageRef } from '@shared/requests';
import { errorMessage } from '../../lib/api';
import { useErpPending } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { ImagePicker } from '../../components/Images';
import { SupplierSelect } from '../../components/ItemPicker';
import { Button, Card, Field, IconButton, Input, MoneyInput, Notice, Select, Skeleton } from '../../components/ui';
import { useDeptMeta } from '../dept-stock/queries';
import { useDeptSubmit } from '../dept-items/useDeptSubmit';
import { ErpPage } from '../erp/ErpHome';
import { deptMaterial } from '../inventory/DocFormPage';
import { MaterialPicker } from '../inventory/inputs';
import { URL, useInboundPos } from './queries';

interface Line {
  key: string;
  materialId: number | null;
  poLineId: number | null;
  name: string;
  unit: string;
  decimals: number;
  /** 接着采购单收的：还差多少 */
  dueMilli: number | null;
  qty: string;
  amount: string;
}

const TITLE: Record<DeptInboundKind, string> = { direct: '直接送到部门的', self: '自己买的' };
const plain = (milli: number) => formatQty(milli).replaceAll(',', '');
const poLines = (po: DeptInboundPo): Line[] =>
  po.lines.map((l) => ({
    key: uuid(),
    materialId: l.materialId,
    poLineId: l.id,
    name: l.materialName,
    unit: l.inventoryUnit,
    decimals: l.decimals,
    dueMilli: l.dueMilli,
    qty: plain(l.dueMilli),
    amount: '',
  }));

export function InboundFormPage() {
  const params = useParams();
  const [search] = useSearchParams();
  const meta = useDeptMeta();
  const kind = DEPT_INBOUND_KINDS.find((k) => k === params.kind);
  const deptId = Number(search.get('dept')) || meta.data?.myDepartmentId || null;
  const dept = meta.data?.departments.find((d) => d.id === deptId);
  if (!kind) return <Navigate to="/erp/dept-inbound" replace />;
  return (
    <ErpPage
      title={dept ? `${dept.name} · ${TITLE[kind]}` : TITLE[kind]}
      description={
        <Link to={`/erp/dept-inbound${deptId ? `?dept=${deptId}` : ''}`} className="tap relative inline-flex items-center gap-1 font-semibold text-pine hover:underline">
          <ArrowLeft className="size-4" />
          看登记过的
        </Link>
      }
    >
      {meta.isPending ? (
        <Skeleton className="h-64" />
      ) : meta.error ? (
        <Notice tone="error" title={errorMessage(meta.error)} />
      ) : !dept || !meta.data.canOperate ? (
        <Notice tone="warning" title="只有本部门的人可以登记入库" />
      ) : (
        <Form key={`${kind}:${dept.id}`} kind={kind} dept={dept} />
      )}
    </ErpPage>
  );
}

function Form({ kind, dept }: { kind: DeptInboundKind; dept: { id: number; name: string } }) {
  const session = useSession();
  const navigate = useNavigate();
  const meta = useDeptMeta().data!;
  const pos = useInboundPos(kind === 'direct' ? dept.id : null);
  const { submit, busy, error } = useDeptSubmit('dept_inbound');
  const stuck = useErpPending(['dept_inbound']).length > 0;
  const [po, setPo] = useState<DeptInboundPo | null>(null);
  const [supplierId, setSupplierId] = useState<number | null>(null);
  const [shop, setShop] = useState('');
  const [gotOn, setGotOn] = useState(session.calendarToday);
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState<ImageRef[]>([]);
  const [uploading, setUploading] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const self = kind === 'self';
  const materials = useMemo(() => meta.materials.map((m) => deptMaterial(m, undefined)), [meta.materials]);
  const patch = (key: string, p: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const add = (l: Partial<Line>) => setLines((ls) => [...ls, { key: uuid(), materialId: null, poLineId: null, name: '', unit: '', decimals: 3, dueMilli: null, qty: '', amount: '', ...l }]);
  const choosePo = (next: DeptInboundPo | null) => {
    setPo(next);
    setSupplierId(next?.supplier.id ?? null);
    setLines(next ? poLines(next) : []);
  };

  const rows = lines.map((l) => ({ l, milli: parseQty(l.qty, l.decimals), cents: self ? parseYuan(l.amount) : null }));
  const photosMin = Math.max(1, session.rules.receiptPhotosMin);
  let problem: string | null = stuck
    ? '上一次的结果待确认，请先处理'
    : !self && !supplierId
      ? '请选是哪家供应商送的'
      : rows.length === 0
        ? '请选收到的东西'
        : rows.length > DEPT_INBOUND_MAX_LINES
          ? `一次最多 ${DEPT_INBOUND_MAX_LINES} 样`
          : null;
  for (const [i, r] of rows.entries()) {
    if (problem) break;
    const name = r.l.name.trim() || `第 ${i + 1} 样`;
    if (!r.l.name.trim()) problem = `请写${name}叫什么`;
    else if (!r.l.unit.trim()) problem = `请写「${name}」的单位`;
    else if (!r.milli || r.milli <= 0) problem = `请填「${name}」的数量`;
    else if (r.l.dueMilli !== null && r.milli > r.l.dueMilli) problem = `「${name}」采购单上只差 ${formatQty(r.l.dueMilli)} ${r.l.unit}`;
    else if (self && !r.cents) problem = `请填「${name}」一共花了多少钱`;
  }
  problem ??= uploading ? '照片还在上传' : photos.length < photosMin ? `请拍至少 ${photosMin} 张照片` : gotOn > session.calendarToday ? '日期不能晚于今天' : null;

  const save = async () => {
    if (problem) return;
    const ok = await submit({
      url: URL,
      body: {
        departmentId: dept.id,
        kind,
        supplierId: self ? null : supplierId,
        purchaseOrderId: po?.id ?? null,
        shop: self ? shop.trim() : '',
        gotOn,
        note: note.trim(),
        photoImageIds: photos.map((p) => p.id),
        lines: rows.map((r) => ({
          materialId: r.l.materialId,
          poLineId: r.l.poLineId,
          ...(r.l.materialId === null ? { itemName: r.l.name.trim(), itemUnit: r.l.unit.trim() } : {}),
          qtyMilli: r.milli,
          ...(self ? { amountCents: r.cents } : {}),
        })),
      },
      summary: `${TITLE[kind]} ${rows.length} 样：${rows
        .slice(0, 3)
        .map((r) => r.l.name)
        .join('、')}`,
      done: rows.some((r) => r.l.materialId === null) ? '已交给采购建物料' : '已交给库管签字',
    });
    if (ok) void navigate(`/erp/dept-inbound?dept=${dept.id}`, { replace: true });
  };

  return (
    <div className="max-w-3xl space-y-4" data-testid="inbound-form">
      <ErpPendingPanel types={['dept_inbound']} />
      <Card className="grid gap-4 p-4 sm:grid-cols-2">
        {!self && (
          <>
            {(pos.data ?? []).length > 0 && (
              <Field label="是哪张采购单的" htmlFor="in-po">
                <Select id="in-po" value={po?.id ?? ''} onChange={(e) => choosePo(pos.data!.find((p) => p.id === Number(e.target.value)) ?? null)} data-testid="inbound-po">
                  <option value="">没有采购单 / 不清楚</option>
                  {pos.data!.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.supplier.name} · {p.lines.map((l) => l.materialName).join('、')}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="供应商" htmlFor="in-supplier">
              <SupplierSelect
                id="in-supplier"
                value={supplierId}
                items={meta.suppliers}
                disabled={!!po}
                onChange={(id) => setSupplierId(id || null)}
                placeholder="选择供应商"
                missingText={po?.supplier.name}
                testId="inbound-supplier"
              />
            </Field>
          </>
        )}
        {self && (
          <Field label="在哪买的（选填）" htmlFor="in-shop">
            <Input id="in-shop" value={shop} maxLength={60} onChange={(e) => setShop(e.target.value)} placeholder="店名或平台" />
          </Field>
        )}
        <Field label={self ? '哪天买的' : '哪天送到'} htmlFor="in-date">
          <Input id="in-date" type="date" value={gotOn} max={session.calendarToday} onChange={(e) => setGotOn(e.target.value)} />
        </Field>
      </Card>

      <Card>
        <ul className="divide-y divide-line/70">
          {rows.map(({ l }) => (
            <li key={l.key} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 text-[13px]" data-testid="inbound-row">
              {l.materialId !== null ? (
                <span className="min-w-0 flex-1 basis-44 text-[14px] font-bold">
                  {l.name}
                  {l.dueMilli !== null && (
                    <span className="block text-[12px] font-normal text-ink-3">
                      采购单上还差 {formatQty(l.dueMilli)} {l.unit}
                    </span>
                  )}
                </span>
              ) : (
                <span className="flex min-w-0 flex-1 basis-60 gap-2">
                  <Input value={l.name} maxLength={60} onChange={(e) => patch(l.key, { name: e.target.value })} placeholder="叫什么，写清规格" aria-label="名称" data-testid="inbound-name" />
                  <Input
                    value={l.unit}
                    maxLength={8}
                    onChange={(e) => patch(l.key, { unit: e.target.value })}
                    placeholder="单位"
                    aria-label="单位"
                    fullWidth={false}
                    className="w-20"
                    data-testid="inbound-unit"
                  />
                </span>
              )}
              <span className="flex items-center gap-1.5">
                <Input
                  value={l.qty}
                  inputMode="decimal"
                  fullWidth={false}
                  className="num h-10 w-24 text-right"
                  placeholder="数量"
                  aria-label={`${l.name || '这一样'}的数量`}
                  onChange={(e) => patch(l.key, { qty: e.target.value })}
                  data-testid="inbound-qty"
                />
                {l.materialId !== null && l.unit}
              </span>
              {self && (
                <span className="w-32 shrink-0">
                  <MoneyInput
                    value={l.amount}
                    onChange={(e) => patch(l.key, { amount: e.target.value })}
                    placeholder="一共花了"
                    aria-label={`${l.name || '这一样'}一共花了多少钱`}
                    className="h-10 text-right"
                    data-testid="inbound-amount"
                  />
                </span>
              )}
              <IconButton label={`去掉${l.name || '这一样'}`} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="ml-auto text-ink-3 hover:text-clay">
                <Trash2 className="size-4" />
              </IconButton>
            </li>
          ))}
        </ul>
        {!po && (
          <div className="space-y-2 border-t border-line/70 p-4">
            <MaterialPicker
              materials={materials}
              taken={new Set(lines.flatMap((l) => (l.materialId === null ? [] : [l.materialId])))}
              onPick={(m) => add({ materialId: m.id, name: m.name, unit: m.inventoryUnit, decimals: m.decimals })}
              placeholder="搜收到的东西：名称、编码"
            />
            <Button size="sm" variant="ghost" onClick={() => add({})} data-testid="inbound-unknown">
              搜不到？写名称先交上去
            </Button>
          </div>
        )}
      </Card>

      <Card className="space-y-4 p-4">
        <Field label={self ? '照片（东西和小票）' : '照片（东西和送货单）'}>
          <ImagePicker value={photos} onChange={setPhotos} max={DEPT_INBOUND_MAX_PHOTOS} uploadUrl={`${URL}/photos`} onBusyChange={setUploading} testId="inbound-photos" />
        </Field>
        <Field label="说明（选填）" htmlFor="in-remark">
          <Input id="in-remark" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {self && <p className="text-[12.5px] text-ink-3">这里只登记东西，钱照旧走报销。备用金自购已经验收入库的，不要再登记一次。</p>}
      </Card>
      {error && <Notice tone="error" title={error} />}
      <div className="flex flex-wrap items-center justify-end gap-3">
        {problem && <p className="text-[12.5px] text-ink-2">{problem}</p>}
        <Button variant="primary" size="lg" loading={busy} disabled={!!problem} onClick={() => void save()} data-testid="inbound-submit">
          交给库管签字
        </Button>
      </div>
    </div>
  );
}
