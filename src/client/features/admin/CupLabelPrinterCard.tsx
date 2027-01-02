// 后台「餐饮 → 餐饮设置」：水吧杯贴（店主 2026-12-12，docs/HARDWARE.md 第 11.4 节；2027-01-01 扩展按档口分机出纸）。
// 可为每个水吧、果吧档口单独选一台标签机（例如 水吧-奶茶 → 奶茶标签机、水吧-咖啡 → 咖啡标签机），未单独配的档口走默认兜底标签机；
// 同一单同时点多个档口时，各自在对应标签机出杯贴，杯号按整单总杯数连编（如 1/2、2/2）。换了只影响之后交给打印机的杯贴。
// 保存带操作编号与看到的版本（同传菜单 KitchenPassCard）：发以前把原请求存进本机（lib/localOps.ts），没收到结果的在卡片里列出来，
// 只能按原内容重提（存上了的按存好了算）；核对完以前不能另外再存。版本对不上（别人先存了）服务端拒绝，页面换成最新的再改。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { CupLabelStationPrinter } from '@shared/cup-label-print';
import { DINING_OUTLET_LABELS, stationOutletByName, type DiningAdmin } from '@shared/dining';
import { ApiError } from '../../lib/api';
import { createLocalOps } from '../../lib/localOps';
import { formatDateTime, uuid } from '../../lib/utils';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Notice, SectionTitle, Select } from '../../components/ui';
import { printerOptionText, printerStateText } from './KitchenPassCard';
import { optionList } from './formParts';
import { PendingResend, useLocalOpSave } from './localOpSave';

const CUP_URL = '/api/admin/dining/cup-printer';
type CupBody = {
  clientKey: string;
  expectedVersion: number;
  deviceId: number | null;
  stationPrinters?: CupLabelStationPrinter[];
};
type CupDraft = {
  deviceId: number | null;
  stationPrinters: CupLabelStationPrinter[];
};

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isStationPrinter = (x: unknown): x is CupLabelStationPrinter =>
  isObj(x) && Object.keys(x).sort().join(',') === 'deviceId,stationId' && Number.isInteger(x.stationId) && (x.stationId as number) > 0 && Number.isInteger(x.deviceId) && (x.deviceId as number) > 0;
const isCupBody = (b: unknown): b is CupBody => {
  if (!isObj(b)) return false;
  const keys = Object.keys(b).sort().join(',');
  if (keys !== 'clientKey,deviceId,expectedVersion' && keys !== 'clientKey,deviceId,expectedVersion,stationPrinters') return false;
  if (!Number.isInteger(b.expectedVersion) || (b.expectedVersion as number) < 0) return false;
  if (b.deviceId !== null && (!Number.isInteger(b.deviceId) || (b.deviceId as number) <= 0)) return false;
  if (b.stationPrinters !== undefined && (!Array.isArray(b.stationPrinters) || !b.stationPrinters.every(isStationPrinter))) return false;
  return true;
};

const normStationPrinters = (list: readonly CupLabelStationPrinter[]): CupLabelStationPrinter[] =>
  [...list].sort((a, b) => a.stationId - b.stationId).map((p) => ({ stationId: p.stationId, deviceId: p.deviceId }));

const sameDraft = (a: CupDraft, b: CupDraft): boolean => {
  if (a.deviceId !== b.deviceId) return false;
  const sa = normStationPrinters(a.stationPrinters);
  const sb = normStationPrinters(b.stationPrinters);
  return sa.length === sb.length && sa.every((x, i) => x.stationId === sb[i]!.stationId && x.deviceId === sb[i]!.deviceId);
};

/** 只认存杯贴标签机这一种请求（本机存储谁都能改，见 lib/localOps.ts）；卡片上的说明按内容与服务端取回的打印机名重新写 */
const cupOps = createLocalOps('yuzu.cupPrinter.v1', {
  accept: (op) => op.method === 'PUT' && op.url === CUP_URL && isCupBody(op.body) && op.body.clientKey === op.key,
});

export function CupLabelPrinterCard({ data, queryKey, editable }: { data: DiningAdmin; queryKey: readonly unknown[]; editable: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<CupDraft | null>(null);
  const cfg = data.cupLabels;
  const printers = data.labelPrinters ?? [];
  const byId = new Map(printers.map((p) => [p.id, p]));
  const stationNameById = new Map(data.stations.map((s) => [s.id, s.name]));
  const nameOf = (id: number | null) => (id === null ? '不自动出' : (byId.get(id)?.name ?? `标签机 #${id}`));
  const summaryOf = (body: CupBody) => {
    const stations = body.stationPrinters ?? [];
    if (stations.length === 0) return `水吧杯贴改成「${nameOf(body.deviceId)}」`;
    const parts = stations.map((p) => `${stationNameById.get(p.stationId) ?? `档口 #${p.stationId}`}→${nameOf(p.deviceId)}`);
    return `水吧杯贴：${parts.join('、')}${body.deviceId !== null ? `；默认→${nameOf(body.deviceId)}` : ''}`;
  };
  const saving = useLocalOpSave<DiningAdmin>(cupOps, {
    unsure: { title: '这次保存还不确定存上没有', body: '已记在这台电脑上：在「水吧杯贴」里按原内容重提核对。' },
    refused: '这次没存上',
    // 存上了：只在这次存的就是框里选的那份时清草稿（原样重提的是以前那一份，框里新选的留着）
    onSaved: (next, body, resent) => {
      const b = isCupBody(body) ? body : null;
      const stationCount = b?.stationPrinters?.length ?? 0;
      const deviceId = b?.deviceId ?? null;
      qc.setQueryData(queryKey, next);
      if (!resent) setDraft(null);
      toast({
        tone: 'success',
        title: stationCount > 0 ? `已保存水吧按档口杯贴（${stationCount} 个档口）` : deviceId === null ? '水吧杯贴：不自动出' : `水吧杯贴自动打到「${nameOf(deviceId)}」`,
        body: '之后下的水吧、果吧单照新的标签机出纸；已经交给打印机的照旧。',
      });
    },
    onRefused: (e) => {
      if (e instanceof ApiError && e.code === 'VERSION_CONFLICT') setDraft(null);
      void qc.invalidateQueries({ queryKey });
    },
  });
  const { pending, busy, resending, error } = saving;
  if (!cfg) return null;

  const saved: CupDraft = { deviceId: cfg.deviceId, stationPrinters: normStationPrinters(cfg.stationPrinters ?? []) };
  const cur = draft ?? saved;
  const dirty = draft !== null && !sameDraft(cur, saved);
  const curStationMap = new Map(cur.stationPrinters.map((p) => [p.stationId, p.deviceId]));
  const savedStationMap = new Map(saved.stationPrinters.map((p) => [p.stationId, p.deviceId]));
  const barStations = data.stations.filter((s) => {
    const o = s.outlet ?? stationOutletByName(s.name);
    return (o === 'water' || o === 'fruit') && (s.active || savedStationMap.has(s.id) || curStationMap.has(s.id));
  });
  const chosenDefault = cur.deviceId === null ? undefined : byId.get(cur.deviceId);
  const defaultState = chosenDefault ? printerStateText(chosenDefault) : null;
  const hasAnyPrinter = cur.deviceId !== null || cur.stationPrinters.length > 0;
  const describe = (b: unknown) => (isCupBody(b) ? summaryOf(b) : '存水吧杯贴');

  const setDefaultPrinter = (deviceId: number | null) => {
    setDraft({ deviceId, stationPrinters: cur.stationPrinters });
  };
  const setStationPrinter = (stationId: number, deviceId: number | null) => {
    const rest = cur.stationPrinters.filter((p) => p.stationId !== stationId);
    const next = deviceId === null ? rest : normStationPrinters([...rest, { stationId, deviceId }]);
    setDraft({ deviceId: cur.deviceId, stationPrinters: next });
  };

  const save = () => {
    const clientKey = uuid();
    const body: CupBody = {
      clientKey,
      expectedVersion: cfg.version,
      deviceId: cur.deviceId,
      stationPrinters: normStationPrinters(cur.stationPrinters),
    };
    return saving.send({ key: clientKey, method: 'PUT', url: CUP_URL, body, summary: describe(body) });
  };

  const disabled = !editable || busy || resending !== null;

  return (
    <Card className="p-5" data-testid="dining-cup-printer">
      <SectionTitle>水吧杯贴</SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        支持按水吧、果吧档口分开配标签机（例如「水吧-奶茶」配奶茶标签机、「水吧-咖啡」配咖啡标签机）；没单独配的档口走下方默认标签机。同一单同时点多个档口时，两边各自出对应杯贴，杯号按整单总杯数连编（如
        1/2、2/2），打包的写「打包」。各店各选。
      </p>

      {barStations.length > 0 && (
        <div className="mt-3 space-y-2" data-testid="dining-cup-station-list">
          <p className="text-[12.5px] font-semibold text-ink-2">按档口指定杯贴标签机</p>
          <ul className="divide-y divide-line/70 rounded-lg border border-line">
            {barStations.map((s) => {
              const assigned = curStationMap.get(s.id) ?? null;
              const chosen = assigned === null ? undefined : byId.get(assigned);
              const st = chosen ? printerStateText(chosen) : null;
              const outlet = s.outlet ?? stationOutletByName(s.name);
              return (
                <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5" data-testid={`dining-cup-station-${s.name}`}>
                  <div className="flex min-w-[110px] flex-1 items-center gap-2">
                    <span className="text-[13.5px] font-semibold">{s.name}</span>
                    <Badge tone="pine">{DINING_OUTLET_LABELS[outlet]}</Badge>
                    {!s.active && <Badge tone="clay">已停用</Badge>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      fullWidth={false}
                      value={assigned === null ? '' : String(assigned)}
                      disabled={disabled}
                      onChange={(e) => setStationPrinter(s.id, e.target.value ? Number(e.target.value) : null)}
                      className="h-9 w-60 text-[13px]"
                      aria-label={`${s.name}杯贴打到哪台标签机`}
                      data-testid={`dining-cup-station-select-${s.id}`}
                    >
                      <option value="">跟默认标签机</option>
                      {optionList(printers, (p) => [p.id, printerOptionText(p)])}
                    </Select>
                    {st && !st.ok && <Badge tone="clay">{st.text}</Badge>}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="mt-4 space-y-1.5">
        <p className="text-[12.5px] font-semibold text-ink-2">{barStations.length > 0 ? '默认杯贴标签机（兜底）' : '默认杯贴标签机'}</p>
        <p className="text-[12px] text-ink-3">未单独指定标签机的水吧、果吧档口会打到这台；都已按档口分开配好时，可留「不自动出」或选一台兜底。</p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <Select
            fullWidth={false}
            value={cur.deviceId === null ? '' : String(cur.deviceId)}
            disabled={disabled}
            onChange={(e) => setDefaultPrinter(e.target.value ? Number(e.target.value) : null)}
            className="h-9 w-64 text-[13px]"
            aria-label="水吧杯贴打到哪台标签机"
            data-testid="dining-cup-printer-select"
          >
            <option value="">不自动出</option>
            {optionList(printers, (p) => [p.id, printerOptionText(p)])}
          </Select>
          {defaultState && !defaultState.ok && <Badge tone="clay">{defaultState.text}</Badge>}
        </div>
      </div>

      {printers.length === 0 && (
        <Notice tone="warning" title="还没有标签打印机" className="mt-3">
          先在「设备」里添加网口（或打印服务器接的）标签打印机，填好标签语言和标签尺寸，再回来选。
        </Notice>
      )}
      {hasAnyPrinter && data.printMode === 'local' && (
        <Notice tone="warning" title="打印方式是「本机打印」，杯贴不会自动出" className="mt-3">
          要服务器直接打到标签机，在「门店基本规则」里把打印方式改成服务器直连。
        </Notice>
      )}
      <PendingResend save={saving} describe={(op) => describe(op.body)} testId="dining-cup-printer" />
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
