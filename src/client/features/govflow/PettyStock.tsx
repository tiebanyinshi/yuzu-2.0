// 41。在原事项指定实际收货人。审批人与仓库无须再发起一张采购单。
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { GfDocDetail } from '@shared/govflow';
import type { ImageRef } from '@shared/requests';
import { ImagePicker } from '../../components/Images';
import { Money } from '../../components/Money';
import { Button, Card, Field, Input, Options, Select } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { yuanToCents } from './money';
import { usePettyWrite } from './PettyWrites';

interface Options {
  people: { id: number; name: string; department: string | null; sameDept: boolean }[];
  advances: { id: number; docNo: string; advanceDate: string }[];
}
interface Delivery {
  id: number;
  name: string;
  receiverId: number;
  capacity: 'receiver' | 'user';
  advanceNo: string;
}
interface Material {
  id: number;
  code: string;
  name: string;
  inventoryUnit: string;
  counterUse: boolean;
  expiryTracked: boolean;
}
interface Item {
  material: Material;
  qty: string;
  amount: string;
  directUse: boolean;
  expiresOn: string;
}
interface Acceptance {
  actualCents: number;
  invoiceNo: string;
  receiptNo?: string;
  warehouse?: string;
  advanceNo?: string;
  offsetOn?: string;
  lines?: { materialId: number; name: string; qty: number; unit: string; amountCents: number; directUse: boolean }[];
}
type Write = ReturnType<typeof usePettyWrite>;

function Assign({ doc, write, current }: { doc: GfDocDetail; write: Write; current?: Delivery }) {
  const { staff, store } = useSession();
  const q = useQuery({ queryKey: ['gf', 'delivery-options', doc.id, staff.id, store.id, doc.version], queryFn: () => api.get<Options>(`/api/gf/petty/${doc.id}/delivery-options`) });
  const [capacity, setCapacity] = useState('receiver');
  const [person, setPerson] = useState('');
  const [advance, setAdvance] = useState('');
  if (q.isPending) return <p role="status">正在读取收货人员与原打款…</p>;
  if (q.isError)
    return (
      <p role="alert">
        {errorMessage(q.error)} <Button onClick={() => q.refetch()}>重新读取</Button>
      </p>
    );
  return (
    <div className="space-y-3">
      <p>购买人须回避。指定实际收货人或使用人后，系统会发站内信请对方核对实物。</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="验收身份" htmlFor="petty-capacity">
          <Select
            id="petty-capacity"
            value={capacity}
            onChange={(e) => {
              setCapacity(e.target.value);
              setPerson('');
            }}
          >
            <option value="receiver">本部门实际收货人</option>
            <option value="user">实际使用人</option>
          </Select>
        </Field>
        <Field label="验收人" htmlFor="petty-person">
          <Select id="petty-person" value={person} onChange={(e) => setPerson(e.target.value)}>
            <option value="">请选择</option>
            <Options of={q.data.people.filter((x) => capacity === 'user' || x.sameDept)} label={(x) => `${x.name} · ${x.department ?? '未分部门'} #${x.id}`} />
          </Select>
        </Field>
        <Field label="原备用金打款" htmlFor="petty-advance">
          <Select id="petty-advance" value={advance} onChange={(e) => setAdvance(e.target.value)}>
            <option value="">请选择</option>
            <Options of={q.data.advances} label={(x) => `${x.advanceDate} · ${x.docNo}`} />
          </Select>
        </Field>
      </div>
      {!q.data.advances.length && <p className="text-clay">未查到本部门经办人或保管人名下的有效打款，请先找财务核对。</p>}
      <Button
        disabled={write.blocked || !person || !advance}
        loading={write.busy}
        onClick={() => write.send('delivery', { version: doc.version, receiverId: Number(person), capacity, advanceId: Number(advance) })}
      >
        {current ? '改派并通知验收' : '指定并通知验收'}
      </Button>
    </div>
  );
}

function StockForm({ doc, write, delivery }: { doc: GfDocDetail; write: Write; delivery: Delivery }) {
  const { rules, staff, store } = useSession();
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [photos, setPhotos] = useState<ImageRef[]>([]);
  const [uploading, setUploading] = useState(false);
  const [invoice, setInvoice] = useState('');
  const q = useQuery({
    queryKey: ['gf', 'receipt-materials', doc.id, delivery.id, staff.id, store.id, search],
    queryFn: () => api.get<Material[]>(`/api/gf/petty/${doc.id}/materials?q=${encodeURIComponent(search)}`),
  });
  const patch = (id: number, v: Partial<Item>) => setItems((rows) => rows.map((row) => (row.material.id === id ? { ...row, ...v } : row)));
  const lines = items.map((x) => ({
    materialId: x.material.id,
    unit: x.material.inventoryUnit,
    qty: Number(x.qty),
    amountCents: yuanToCents(x.amount),
    directUse: x.directUse,
    ...(x.expiresOn ? { expiresOn: x.expiresOn } : {}),
  }));
  const qty = lines.reduce((n, l) => n + l.qty, 0);
  const actualCents = lines.reduce((n, l) => n + (l.amountCents ?? 0), 0);
  const blocked = !lines.length
    ? '请选择实际收到的物料'
    : items.some((x) => !Number(x.qty) || !yuanToCents(x.amount) || (x.material.expiryTracked && !x.expiresOn))
      ? '请补齐数量、金额和需要的有效期'
      : qty > Number(doc.payload.qty) || actualCents > (doc.amountCents ?? 0)
        ? '实收数量或金额超过申请，请经办人核对'
        : photos.length < rules.receiptPhotosMin
          ? `请上传至少 ${rules.receiptPhotosMin} 张验收照片`
          : invoice.trim() && invoice.trim().length < 4
            ? '请填完整发票号或留空后补'
            : '';
  return (
    <div className="space-y-3" data-testid="gf-petty-accept">
      <p>只填实收数量和含税实付金额。勾选直耗后，系统会在入库后立即登记耗用。</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="查找物料" htmlFor="petty-find">
          <Input id="petty-find" placeholder="名称或编码" maxLength={80} value={search} onChange={(e) => setSearch(e.target.value)} />
        </Field>
        <Field label="添加实收物料" htmlFor="petty-material">
          <Select
            id="petty-material"
            disabled={!q.data || items.length >= 100}
            value=""
            onChange={(e) => {
              const material = q.data?.find((x) => x.id === Number(e.target.value));
              if (material) setItems((rows) => [...rows, { material, qty: '', amount: '', directUse: material.counterUse, expiresOn: '' }]);
            }}
          >
            <option value="">{q.isPending ? '读取中…' : q.data?.length ? '请选择物料' : '没有匹配的物料'}</option>
            <Options of={q.data?.filter((x) => !items.some((i) => i.material.id === x.id))} label={(x) => `${x.code} · ${x.name}（${x.inventoryUnit}）`} />
          </Select>
        </Field>
      </div>
      {q.isError && (
        <p role="alert">
          {errorMessage(q.error)} <Button onClick={() => q.refetch()}>重试</Button>
        </p>
      )}
      {items.map(({ material: m, qty, amount, directUse, expiresOn }) => (
        <div className="space-y-2 rounded-md bg-paper-2 p-3" key={m.id}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong>
              {m.code} · {m.name}
            </strong>
            <Button size="sm" variant="ghost" onClick={() => setItems((rows) => rows.filter((i) => i.material.id !== m.id))}>
              移除此行
            </Button>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <Field label={`实收数量（${m.inventoryUnit}）`} htmlFor={`pq-${m.id}`}>
              <Input id={`pq-${m.id}`} inputMode="numeric" value={qty} maxLength={6} onChange={(e) => patch(m.id, { qty: e.target.value.replace(/\D/g, '') })} />
            </Field>
            <Field label="本行实付（元）" htmlFor={`pa-${m.id}`}>
              <Input id={`pa-${m.id}`} inputMode="decimal" value={amount} onChange={(e) => patch(m.id, { amount: e.target.value })} />
            </Field>
            {m.expiryTracked && (
              <Field label="到期日" htmlFor={`pe-${m.id}`}>
                <Input id={`pe-${m.id}`} type="date" value={expiresOn} onChange={(e) => patch(m.id, { expiresOn: e.target.value })} />
              </Field>
            )}
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={directUse} disabled={m.counterUse} onChange={(e) => patch(m.id, { directUse: e.target.checked })} />
              {m.counterUse ? '台面日耗品，自动直耗' : '入库后直耗'}
            </label>
          </div>
        </div>
      ))}
      <Field label="验收照片">
        <ImagePicker
          value={photos}
          onChange={setPhotos}
          max={rules.receiptAttachmentsMax}
          uploadUrl={`/api/gf/petty/${doc.id}/photos`}
          onBusyChange={setUploading}
          disabled={write.blocked}
          addLabel="上传验收照片"
        />
      </Field>
      <Field label="发票号（可后补）" htmlFor="petty-invoice">
        <Input id="petty-invoice" maxLength={40} value={invoice} onChange={(e) => setInvoice(e.target.value)} />
      </Field>
      <p>
        实收 {qty} 件 · 实付 <Money className="text-[16px]" cents={actualCents} /> · {invoice.trim() ? '冲抵原备用金' : '待补票，先占用原打款'}
      </p>
      <Button
        disabled={!!blocked || uploading || write.blocked}
        loading={write.busy}
        onClick={() => write.send('accept', { deliveryId: delivery.id, stockIn: true, actualCents, lines, invoiceNo: invoice.trim(), photoImageIds: photos.map((p) => p.id) })}
      >
        验收并入部门小仓
      </Button>
      {blocked && <p className="text-ink-2">{blocked}</p>}
    </div>
  );
}

export function PettyActions({ doc, onDone }: { doc: GfDocDetail; onDone: () => void }) {
  const write = usePettyWrite(doc.id, onDone);
  const { staff } = useSession();
  const [actual, setActual] = useState(doc.amountCents ? (doc.amountCents / 100).toFixed(2) : '');
  const [invoice, setInvoice] = useState('');
  const a = doc.payload.acceptance as Acceptance | undefined;
  const delivery = doc.payload.delivery as Delivery | undefined;
  if (a)
    return (
      <Card className="space-y-2 p-4 text-[14px] [overflow-wrap:anywhere]">
        <p>
          已验收 · 实付 <Money cents={a.actualCents} className="text-[16px]" /> · {a.invoiceNo ? `发票 ${a.invoiceNo}` : '待补票'}
        </p>
        {a.receiptNo ? (
          <>
            <p>
              {a.warehouse} · 收货单 {a.receiptNo} · {delivery?.name} 验收
            </p>
            {a.lines?.map((l) => (
              <p key={l.materialId}>
                {l.name} · {l.qty} {l.unit} · <Money cents={l.amountCents} /> · {l.directUse ? '已直耗' : '已入库'}
              </p>
            ))}
            <p>
              原打款 {a.advanceNo} · {a.offsetOn ? `${a.offsetOn} 已冲抵，不再报销` : '待发票冲抵'}
            </p>
          </>
        ) : (
          <p>原单仅有验收记录，未关联 ERP 收货单。</p>
        )}
        {!a.invoiceNo && doc.payload.canInvoice === true && (
          <div className="flex flex-wrap gap-2">
            <Input aria-label="发票号" placeholder="发票号" maxLength={40} value={invoice} onChange={(e) => setInvoice(e.target.value)} />
            <Button disabled={write.blocked || invoice.trim().length < 4} loading={write.busy} onClick={() => write.send('invoice', { invoiceNo: invoice.trim() })}>
              补发票
            </Button>
          </div>
        )}
        {write.feedback}
      </Card>
    );
  if (doc.status !== 'to_execute' && doc.status !== 'executing') return null;
  if (doc.payload.selfPurchase)
    return (
      <Card className="space-y-3 p-4 text-[14px]" data-testid="gf-petty-delivery">
        <h2 className="font-semibold">自购验收</h2>
        {delivery && (
          <p>
            {delivery.capacity === 'user' ? '实际使用人' : '实际收货人'} · {delivery.name} · 原打款 {delivery.advanceNo}
          </p>
        )}
        {doc.canExecute ? (
          <Assign doc={doc} write={write} current={delivery} key={doc.version} />
        ) : delivery?.receiverId === staff.id ? (
          <StockForm doc={doc} write={write} delivery={delivery} key={delivery.id} />
        ) : (
          <p>{delivery ? '等待指定人员验收' : '等待经办人指定验收人'}</p>
        )}
        {write.feedback}
      </Card>
    );
  return (
    <Card className="space-y-2 p-4" data-testid="gf-petty-accept">
      <h2 className="text-[15px] font-bold text-ink">零采验收（购买人回避）</h2>
      <div className="grid gap-2 sm:grid-cols-3">
        <Input aria-label="实际金额（元）" inputMode="decimal" value={actual} onChange={(e) => setActual(e.target.value)} placeholder="实际金额（元）" />
        <Input aria-label="发票号" value={invoice} maxLength={40} onChange={(e) => setInvoice(e.target.value)} placeholder="发票号（没有的后补）" />
        <Button
          loading={write.busy}
          disabled={write.blocked || !yuanToCents(actual)}
          onClick={() => write.send('accept', { actualCents: yuanToCents(actual), invoiceNo: invoice.trim(), stockIn: true })}
        >
          确认验收并登记入库记录
        </Button>
      </div>
      {write.feedback}
    </Card>
  );
}
