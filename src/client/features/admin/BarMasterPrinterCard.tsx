// 后台「餐饮 → 餐饮设置」：水吧果吧送房/平板总单（店主 2026-12-30 A1）。
// 只在包房（足浴房、按摩房、客房、轰趴包房）或平板、桌台下单且含水吧/果吧商品时，把这一单的水吧饮品与果吧水果合成一张「水吧果吧 · 总单」
// 打到这台小票机（例如「水吧-奶茶出单机」），方便服务员照单端齐送房；吧台现场手牌自取的单不出总单。果吧现场免费自取无需配出单机。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { DiningAdmin } from '@shared/dining';
import { ApiError } from '../../lib/api';
import { createLocalOps } from '../../lib/localOps';
import { formatDateTime, uuid } from '../../lib/utils';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Notice, SectionTitle, Select } from '../../components/ui';
import { printerOptionText, printerStateText } from './KitchenPassCard';
import { optionList } from './formParts';
import { PendingResend, useLocalOpSave } from './localOpSave';

const BAR_MASTER_URL = '/api/admin/dining/bar-master-printer';
type BarMasterBody = { clientKey: string; expectedVersion: number; deviceId: number | null };
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isBarMasterBody = (b: unknown): b is BarMasterBody =>
  isObj(b) &&
  Object.keys(b).sort().join(',') === 'clientKey,deviceId,expectedVersion' &&
  Number.isInteger(b.expectedVersion) &&
  (b.expectedVersion as number) >= 0 &&
  (b.deviceId === null || (Number.isInteger(b.deviceId) && (b.deviceId as number) > 0));

const barMasterOps = createLocalOps('yuzu.barMasterPrinter.v1', {
  accept: (op) => op.method === 'PUT' && op.url === BAR_MASTER_URL && isBarMasterBody(op.body) && op.body.clientKey === op.key,
});

export function BarMasterPrinterCard({ data, queryKey, editable }: { data: DiningAdmin; queryKey: readonly unknown[]; editable: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<number | null | undefined>(undefined);
  const cfg = data.barMaster;
  const printers = data.printers ?? [];
  const byId = new Map(printers.map((p) => [p.id, p]));
  const nameOf = (id: number | null) => (id === null ? '不自动出' : (byId.get(id)?.name ?? `出单机 #${id}`));
  const saving = useLocalOpSave<DiningAdmin>(barMasterOps, {
    unsure: { title: '这次保存还不确定存上没有', body: '已记在这台电脑上：在「水吧果吧送房/平板总单」里按原内容重提核对。' },
    refused: '这次没存上',
    onSaved: (next, body, resent) => {
      const deviceId = isBarMasterBody(body) ? body.deviceId : null;
      qc.setQueryData(queryKey, next);
      if (!resent) setDraft(undefined);
      toast({
        tone: 'success',
        title: deviceId === null ? '水吧果吧送房/平板总单：不自动出' : `水吧果吧送房/平板总单打到「${nameOf(deviceId)}」`,
        body: '之后包房或平板下的水吧、果吧单照新的出总单；吧台现场当面自取单不出总单。',
      });
    },
    onRefused: (e) => {
      if (e instanceof ApiError && e.code === 'VERSION_CONFLICT') setDraft(undefined);
      void qc.invalidateQueries({ queryKey });
    },
  });
  const { pending, busy, resending, error } = saving;
  if (!cfg) return null;
  const cur = draft === undefined ? cfg.deviceId : draft;
  const dirty = draft !== undefined && draft !== cfg.deviceId;
  const chosen = cur === null ? undefined : byId.get(cur);
  const st = chosen ? printerStateText(chosen) : null;
  const describe = (b: unknown) => (isBarMasterBody(b) ? `水吧果吧送房总单改成「${nameOf(b.deviceId)}」` : '存水吧果吧送房总单机');

  const save = () => {
    const clientKey = uuid();
    const body: BarMasterBody = { clientKey, expectedVersion: cfg.version, deviceId: cur };
    return saving.send({ key: clientKey, method: 'PUT', url: BAR_MASTER_URL, body, summary: describe(body) });
  };

  return (
    <Card className="p-5" data-testid="dining-bar-master-printer">
      <SectionTitle>水吧果吧送房/平板总单</SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        只在包房（足浴房、按摩房、客房、轰趴包房）或平板、桌台下单且含水吧/果吧商品时，把这一单的水吧饮品与果吧水果合成一张「水吧果吧 ·
        总单」打到这台小票机（推荐选「水吧-奶茶出单机」），方便服务员照单端齐一起送房。吧台现场手牌当面自取的单不出总单；果吧现场免费自取无需配出单机。
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Select
          fullWidth={false}
          value={cur === null ? '' : String(cur)}
          disabled={!editable || busy || resending !== null}
          onChange={(e) => setDraft(e.target.value ? Number(e.target.value) : null)}
          className="h-9 w-64 text-[13px]"
          aria-label="水吧果吧送房/平板总单打到哪台出单机"
          data-testid="dining-bar-master-printer-select"
        >
          <option value="">不自动出</option>
          {optionList(printers, (p) => [p.id, printerOptionText(p)])}
        </Select>
        {st && !st.ok && <Badge tone="clay">{st.text}</Badge>}
      </div>
      {printers.length === 0 && (
        <Notice tone="warning" title="还没有小票出单机" className="mt-3">
          先在「设备」里添加网口（或商米 D3 打印中继接的）小票打印机，再回来选。
        </Notice>
      )}
      {cur !== null && !chosen?.webusb && data.printMode === 'local' && (
        <Notice tone="warning" title="打印方式是「本机打印」，总单不会自动出" className="mt-3">
          要服务器直接打到出单机，请在「门店基本规则」里把打印方式改成服务器直连（网口打印）。
        </Notice>
      )}
      <PendingResend save={saving} describe={(op) => describe(op.body)} testId="dining-bar-master-printer" />
      {error && <Notice tone="error" title={error} className="mt-3" />}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-3">
        {cfg.updatedAt && (
          <span className="mr-auto text-[12px] text-ink-4">
            {cfg.updatedBy} 改于 {formatDateTime(cfg.updatedAt)}
          </span>
        )}
        {editable && (
          <Button variant="primary" loading={busy} disabled={!dirty || pending.length > 0 || resending !== null} onClick={save} data-testid="dining-bar-master-printer-save">
            保存送房总单机
          </Button>
        )}
      </div>
    </Card>
  );
}
