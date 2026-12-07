// 后台「餐饮 → 档口与出品」：传菜单（餐厅第 2 批，ZB3、ZB15、ZB16，docs/DINING_BUFFET_ROOM.md 第 5 节）。
// 这家店三选一：不出传菜单 / 传菜口（每个总档口在传菜口配一台，出一样的总单）/ 区域（一单全部的菜合成一张，打到桌所在区域的那台；
// 手牌、送房、没分区的桌和没配打印机的区域打到「其他」）。换方案只影响之后下的单；另一个方案配的打印机留着，切回来不用重配。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { DEVICE_ERROR_LABELS, DEVICE_STATUS_LABELS, type DeviceErrorCode, type DeviceStatus } from '@shared/devices';
import type { DiningAdmin, KitchenPassConfig } from '@shared/dining';
import { KITCHEN_AREA_OTHER, KITCHEN_AREA_OTHER_LABEL, KITCHEN_PASS_MODE_LABELS, KITCHEN_PASS_MODES, type KitchenPassMode, type KitchenPrinterOption } from '@shared/kitchen-print';
import { api, errorMessage } from '../../lib/api';
import { formatDateTime } from '../../lib/utils';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Notice, SectionTitle, Segmented, Select } from '../../components/ui';

/** 出单打印机现在怎样：已停用 / 缺纸 / 离线 / 在线 */
export function printerStateText(p: { enabled: boolean; status: DeviceStatus | null | undefined; statusCode: DeviceErrorCode | null | undefined }): { text: string; ok: boolean } {
  if (!p.enabled) return { text: '已停用', ok: false };
  if (p.status === 'error') return { text: (p.statusCode && DEVICE_ERROR_LABELS[p.statusCode]) || DEVICE_STATUS_LABELS.error, ok: false };
  if (!p.status) return { text: DEVICE_STATUS_LABELS.unknown, ok: false };
  return { text: DEVICE_STATUS_LABELS[p.status], ok: p.status === 'online' };
}

/** 选打印机的下拉里的一项：名称、位置，不在线的标出来 */
export function printerOptionText(p: KitchenPrinterOption): string {
  const st = printerStateText(p);
  return `${p.name}${p.area ? ` · ${p.area}` : ''}${st.ok ? '' : `（${st.text}）`}`;
}

const MODE_TEXT: Record<KitchenPassMode, string> = {
  none: '只出档口的单（总档口的总单、分档口的分单、独立档口的单），不另出传菜单。',
  pass: '每个总档口在传菜口配一台打印机，出一张和总单一样的单，传菜的人照着核对菜齐没齐。',
  area: '按桌台的区域出：这一单全部的菜合成一张，打到这张桌所在区域的那台；手牌、送房、没分区的桌和没配打印机的区域打到「其他」，「其他」也没配就不出。',
};

interface Draft {
  mode: KitchenPassMode;
  pass: Record<string, number>;
  area: Record<string, number>;
}

const draftOf = (p: KitchenPassConfig): Draft => ({
  mode: p.mode,
  pass: Object.fromEntries(p.passPrinters.map((x) => [String(x.stationId), x.deviceId])),
  area: Object.fromEntries(p.areaPrinters.map((x) => [x.area, x.deviceId])),
});

export function KitchenPassCard({ data, queryKey, editable }: { data: DiningAdmin; queryKey: readonly unknown[]; editable: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pass = data.pass;
  if (!pass) return null;
  const saved = draftOf(pass);
  const cur = draft ?? saved;
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved);
  const printers = data.printers ?? [];
  const printerById = new Map(printers.map((p) => [p.id, p]));
  // 传菜口只配总档口（没有上级的）；停用的不列，但已配的照旧留着
  const tops = data.stations.filter((s) => !s.parentId);
  const topIds = new Set(tops.map((s) => String(s.id)));
  const areas = [...pass.areas, KITCHEN_AREA_OTHER];
  const configured = cur.mode === 'pass' ? tops.some((s) => s.active && cur.pass[String(s.id)]) : cur.mode === 'area' ? areas.some((a) => cur.area[a]) : true;

  const set = (patch: Partial<Draft>) => setDraft({ ...cur, ...patch });
  const pick = (map: 'pass' | 'area', key: string, value: string) => {
    const next = { ...cur[map] };
    if (value) next[key] = Number(value);
    else delete next[key];
    set({ [map]: next });
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = {
        mode: cur.mode,
        // 后来挂到别的档口下面的（已经不是总档口），它的传菜口打印机不再用，不带回去
        passPrinters: Object.entries(cur.pass)
          .filter(([id]) => topIds.has(id))
          .map(([id, deviceId]) => ({ stationId: Number(id), deviceId })),
        areaPrinters: Object.entries(cur.area).map(([area, deviceId]) => ({ area, deviceId })),
      };
      const next = await api.put<DiningAdmin>('/api/admin/dining/pass', body);
      qc.setQueryData(queryKey, next);
      setDraft(null);
      toast({ tone: 'success', title: `传菜方案已保存：${KITCHEN_PASS_MODE_LABELS[body.mode]}`, body: '之后下的单照新方案出；已经下的单照旧。' });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const printerSelect = (map: 'pass' | 'area', key: string, label: string) => {
    const value = cur[map][key];
    const chosen = value ? printerById.get(value) : undefined;
    const st = chosen ? printerStateText(chosen) : null;
    return (
      <li key={`${map}:${key}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
        <span className="min-w-[96px] flex-1 text-[13.5px] font-semibold">{label}</span>
        {st && !st.ok && <Badge tone="clay">{st.text}</Badge>}
        <Select
          fullWidth={false}
          value={value ? String(value) : ''}
          disabled={!editable || busy}
          onChange={(e) => pick(map, key, e.target.value)}
          className="h-9 w-56 text-[13px]"
          aria-label={`${label}的打印机`}
          data-testid={`dining-pass-${map}-${key || 'other'}`}
        >
          <option value="">不出</option>
          {printers.map((p) => (
            <option key={p.id} value={p.id}>
              {printerOptionText(p)}
            </option>
          ))}
        </Select>
      </li>
    );
  };

  return (
    <Card className="p-5" data-testid="dining-pass">
      <SectionTitle>传菜单</SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">档口的单子之外，要不要再给传菜的人出一张。各店各选；换了只影响之后下的单。</p>
      <div className="mt-3">
        <Segmented
          ariaLabel="传菜方案"
          value={cur.mode}
          onChange={(v) => editable && !busy && set({ mode: v })}
          options={KITCHEN_PASS_MODES.map((m) => ({ value: m, label: KITCHEN_PASS_MODE_LABELS[m], disabled: !editable || busy }))}
        />
      </div>
      <p className="mt-2 text-[12.5px] text-ink-2" data-testid="dining-pass-mode-text">
        {MODE_TEXT[cur.mode]}
      </p>
      {cur.mode === 'pass' &&
        (tops.some((s) => s.active) ? (
          <ul className="mt-3 divide-y divide-line/70 rounded-lg border border-line">{tops.filter((s) => s.active).map((s) => printerSelect('pass', String(s.id), `${s.name} 的传菜口`))}</ul>
        ) : (
          <p className="mt-3 text-[12.5px] text-ink-3">还没有档口，先在上面新建档口。</p>
        ))}
      {cur.mode === 'area' && (
        <ul className="mt-3 divide-y divide-line/70 rounded-lg border border-line">
          {areas.map((a) => printerSelect('area', a, a === KITCHEN_AREA_OTHER ? `${KITCHEN_AREA_OTHER_LABEL}（手牌、送房、没分区的桌）` : a))}
        </ul>
      )}
      {cur.mode !== 'none' && printers.length === 0 && (
        <Notice tone="warning" title="还没有小票打印机" className="mt-3">
          先在「设备」里添加网口打印机，再回来配。
        </Notice>
      )}
      {cur.mode !== 'none' && printers.length > 0 && !configured && (
        <Notice tone="warning" title="还没配打印机，这个方案不会出单" className="mt-3" data-testid="dining-pass-unconfigured">
          至少给一个{cur.mode === 'pass' ? '总档口的传菜口' : '区域'}选一台打印机。
        </Notice>
      )}
      {cur.mode !== 'none' && data.printMode === 'local' && (
        <Notice tone="warning" title="打印方式是「本机打印」，传菜单不会出纸" className="mt-3">
          要出纸单，在「门店基本规则」里把打印方式改成网口打印。
        </Notice>
      )}
      {error && <Notice tone="error" title={error} className="mt-3" />}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-3">
        {pass.updatedAt && (
          <span className="mr-auto text-[12px] text-ink-4">
            {pass.updatedBy} 改于 {formatDateTime(pass.updatedAt)}
          </span>
        )}
        {editable && (
          <Button variant="primary" loading={busy} disabled={!dirty} onClick={save} data-testid="dining-pass-save">
            保存传菜方案
          </Button>
        )}
      </div>
    </Card>
  );
}
