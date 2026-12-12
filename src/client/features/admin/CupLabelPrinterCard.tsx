// 后台「餐饮 → 餐饮设置」：水吧杯贴（店主 2026-12-12，docs/HARDWARE.md 第 11.4 节）。这家店的水吧下单以后，杯贴自动打到哪台标签机；
// 不选就不自动出（吧台照旧选中一单按 F7 打）。换了只影响之后交给打印机的杯贴。
// 保存带操作编号与看到的版本（同传菜单 KitchenPassCard）：发以前把原请求存进本机（lib/localOps.ts），没收到结果的在卡片里列出来，
// 只能按原内容重提（存上了的按存好了算）；核对完以前不能另外再存。版本对不上（别人先存了）服务端拒绝，页面换成最新的再改。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { DiningAdmin } from '@shared/dining';
import { ApiError, errorMessage, UncertainError } from '../../lib/api';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { useSession } from '../../lib/session';
import { formatDateTime, uuid } from '../../lib/utils';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Notice, SectionTitle, Select } from '../../components/ui';
import { printerOptionText, printerStateText } from './KitchenPassCard';

const CUP_URL = '/api/admin/dining/cup-printer';
type CupBody = { clientKey: string; expectedVersion: number; deviceId: number | null };
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isCupBody = (b: unknown): b is CupBody =>
  isObj(b) &&
  Object.keys(b).sort().join(',') === 'clientKey,deviceId,expectedVersion' &&
  Number.isInteger(b.expectedVersion) &&
  (b.expectedVersion as number) >= 0 &&
  (b.deviceId === null || (Number.isInteger(b.deviceId) && (b.deviceId as number) > 0));

/** 只认存杯贴标签机这一种请求（本机存储谁都能改，见 lib/localOps.ts）；卡片上的说明按内容与服务端取回的打印机名重新写 */
const cupOps = createLocalOps('yuzu.cupPrinter.v1', {
  accept: (op) => op.method === 'PUT' && op.url === CUP_URL && isCupBody(op.body) && op.body.clientKey === op.key,
});

export function CupLabelPrinterCard({ data, queryKey, editable }: { data: DiningAdmin; queryKey: readonly unknown[]; editable: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const me = useSession().staff.id;
  const pending = cupOps.useOps().filter((op) => op.staffId === me);
  const [draft, setDraft] = useState<number | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cfg = data.cupLabels;
  if (!cfg) return null;
  const printers = data.labelPrinters ?? [];
  const byId = new Map(printers.map((p) => [p.id, p]));
  const cur = draft === undefined ? cfg.deviceId : draft;
  const dirty = draft !== undefined && draft !== cfg.deviceId;
  const chosen = cur === null ? undefined : byId.get(cur);
  const st = chosen ? printerStateText(chosen) : null;
  const nameOf = (id: number | null) => (id === null ? '不自动出' : (byId.get(id)?.name ?? `标签机 #${id}`));
  const describe = (b: unknown) => (isCupBody(b) ? `水吧杯贴改成「${nameOf(b.deviceId)}」` : '存水吧杯贴');

  /** 存上了：clearDraft 只在这次存的就是框里选的那份时清（原样重提的是以前那一份，框里新选的留着） */
  const applySaved = (next: DiningAdmin, deviceId: number | null, clearDraft: boolean) => {
    qc.setQueryData(queryKey, next);
    if (clearDraft) setDraft(undefined);
    toast({ tone: 'success', title: deviceId === null ? '水吧杯贴：不自动出' : `水吧杯贴自动打到「${nameOf(deviceId)}」`, body: '之后下的水吧单照新的出；已经交给打印机的照旧。' });
  };
  const refresh = (e: unknown) => {
    if (e instanceof ApiError && e.code === 'VERSION_CONFLICT') setDraft(undefined);
    void qc.invalidateQueries({ queryKey });
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    const clientKey = uuid();
    const body: CupBody = { clientKey, expectedVersion: cfg.version, deviceId: cur };
    try {
      applySaved(await cupOps.send<DiningAdmin>({ key: clientKey, method: 'PUT', url: CUP_URL, body, summary: describe(body), staffId: me }), body.deviceId, true);
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '这次保存还不确定存上没有', body: '已记在这台电脑上：在「水吧杯贴」里按原内容重提核对。' });
        return;
      }
      setError(errorMessage(e));
      refresh(e);
    } finally {
      setBusy(false);
    }
  };

  const resend = async (op: LocalOp) => {
    setResending(op.key);
    setError(null);
    try {
      applySaved(await cupOps.send<DiningAdmin>(op), isCupBody(op.body) ? op.body.deviceId : cur, false);
    } catch (e) {
      const unsure = e instanceof UncertainError;
      toast({ tone: unsure ? 'info' : 'error', title: unsure ? '还是没收到结果，稍后再重提' : '这次没存上', body: errorMessage(e) });
      if (!unsure) refresh(e);
    } finally {
      setResending(null);
    }
  };

  return (
    <Card className="p-5" data-testid="dining-cup-printer">
      <SectionTitle>水吧杯贴</SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        水吧的单下好以后，杯贴自动打到这台标签机（一杯一张，写取餐号、第几杯、品名、做法；打包的写「打包」）。不选就不自动出，吧台照旧选中一单按 F7 打。各店各选。
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Select
          fullWidth={false}
          value={cur === null ? '' : String(cur)}
          disabled={!editable || busy || resending !== null}
          onChange={(e) => setDraft(e.target.value ? Number(e.target.value) : null)}
          className="h-9 w-64 text-[13px]"
          aria-label="水吧杯贴打到哪台标签机"
          data-testid="dining-cup-printer-select"
        >
          <option value="">不自动出</option>
          {printers.map((p) => (
            <option key={p.id} value={p.id}>
              {printerOptionText(p)}
            </option>
          ))}
        </Select>
        {st && !st.ok && <Badge tone="clay">{st.text}</Badge>}
      </div>
      {printers.length === 0 && (
        <Notice tone="warning" title="还没有标签打印机" className="mt-3">
          先在「设备」里添加网口（或打印服务器接的）标签打印机，填好标签语言和标签尺寸，再回来选。
        </Notice>
      )}
      {cur !== null && data.printMode === 'local' && (
        <Notice tone="warning" title="打印方式是「本机打印」，杯贴不会自动出" className="mt-3">
          要服务器直接打到标签机，在「门店基本规则」里把打印方式改成服务器直连。
        </Notice>
      )}
      {pending.length > 0 && (
        <Notice tone="warning" title="上次保存没收到结果" className="mt-3" data-testid="dining-cup-printer-pending">
          <p>网络断了或超时，不知道存上没有：点「按原内容重提」核对，存上了的按存好了算；核对完以前不能另外再存。</p>
          <ul className="mt-1.5 space-y-1.5">
            {pending.map((op) => (
              <li key={op.key} className="flex flex-wrap items-center gap-2 text-[13px]">
                <span className="min-w-0 flex-1">{describe(op.body)}</span>
                <Button size="sm" variant="secondary" loading={resending === op.key} disabled={resending !== null} onClick={() => void resend(op)} data-testid="dining-cup-printer-resend">
                  按原内容重提
                </Button>
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {error && <Notice tone="error" title={error} className="mt-3" />}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-3">
        {cfg.updatedAt && (
          <span className="mr-auto text-[12px] text-ink-4">
            {cfg.updatedBy} 改于 {formatDateTime(cfg.updatedAt)}
          </span>
        )}
        {editable && (
          <Button variant="primary" loading={busy} disabled={!dirty || pending.length > 0 || resending !== null} onClick={save} data-testid="dining-cup-printer-save">
            保存水吧杯贴
          </Button>
        )}
      </div>
    </Card>
  );
}
