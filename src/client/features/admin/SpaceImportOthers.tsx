// 空间台账「导入」认出是《台位与价格》时的预览与导入（2g，店主 2026-12-15 FJ25、FJ49；原来《娱乐设备》那一套，TZ11、TZ13，docs/SPACES.md 第 14 节）：
//   一台一个徽章建休闲娱乐的台位，区域照认出来的或导入的人选的，可以跳过有问题的行；另列每种台位的收费改成什么，收费以表为准（不再提价目表）；
//   带操作编号，结果不明时在页面上方查回。《娱乐设备》第 4 批起不收（FJ25）。
// 《桌台列表》店主 2026-12-13（第三次，TZ16）起不在空间台账导，挪到「餐饮 → 桌台」的批量导入（TableImportDialog.tsx）。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CircleCheck } from 'lucide-react';
import type { DeviceImportResult, DevicePreview } from '@shared/space-import';
import type { TableFeePreview } from '@shared/table-price-sheet';
import { errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp, useErpPending } from '../../lib/erpPending';
import type { LoadedTable } from '../../lib/import-file';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, ConfirmCheck, Notice, SectionTitle } from '../../components/ui';
import { useInvalidateSpaces } from '../spaces/queries';
import { SpaceImportZones, missingZones, zoneChoicesOf, type ZonePicks } from './SpaceImportZones';

function IssueList({ issues, testId }: { issues: { row: number; message: string }[]; testId: string }) {
  if (issues.length === 0) return null;
  return (
    <ul className="scroll-thin max-h-56 divide-y divide-line/70 overflow-y-auto rounded-lg border border-clay/40 bg-clay-soft/30 text-[13px]" data-testid={testId}>
      {issues.map((i) => (
        <li key={`${i.row}${i.message}`} className="px-4 py-2">
          <span className="num font-bold">第 {i.row} 行</span>
          <span className="ml-2">{i.message}</span>
        </li>
      ))}
    </ul>
  );
}

function Notices({ notices, testId }: { notices: string[]; testId: string }) {
  if (notices.length === 0) return null;
  return (
    <Notice tone="warning" title="导入前请看一眼" data-testid={testId}>
      <ul className="space-y-1">
        {notices.map((n) => (
          <li key={n}>· {n}</li>
        ))}
      </ul>
    </Notice>
  );
}

const fileBody = (file: LoadedTable) => ({ fileName: file.fileName, csv: file.csv, xlsxBase64: file.xlsxBase64 });

const STATE_LABEL = { new: '新建', updated: '更新', same: '不变' } as const;
const STATE_TONE = { new: 'pine', updated: 'yuzu', same: 'neutral' } as const;

/** 《台位与价格》每种台位的收费：原来 → 照表（没变的灰着） */
function FeeList({ fees }: { fees: TableFeePreview[] }) {
  if (fees.length === 0) return null;
  return (
    <ul className="divide-y divide-line/70 rounded-lg border border-line bg-card text-[13px]" data-testid="space-import-table-fees">
      {fees.map((f) => (
        <li key={f.type} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-2" data-testid={`space-import-table-fee-${f.type}`}>
          <span className="font-semibold text-ink">{f.type}</span>
          {f.changed ? (
            <>
              <span className="text-ink-3 line-through">{f.before}</span>
              <span aria-hidden>→</span>
              <span className="font-semibold text-ink">{f.after}</span>
              <Badge tone="yuzu">改收费</Badge>
            </>
          ) : (
            <span className="text-ink-3">{f.after}（不变）</span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** 《台位与价格》→ 休闲娱乐台位与收费（一起导） */
export function DeviceListPreview({ file, preview, fees, onDone }: { file: LoadedTable; preview: DevicePreview; fees: TableFeePreview[]; onDone: () => void }) {
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const invalidateSpaces = useInvalidateSpaces();
  const pending = useErpPending(['space_import']);
  const [picks, setPicks] = useState<ZonePicks>({});
  const [skipInvalid, setSkipInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const missing = missingZones(preview.zones, picks);
  const hasIssues = preview.issues.length > 0;
  const s = preview.summary;
  const label = '台位与价格';
  const feeChanges = fees.filter((f) => f.changed).length;
  const whyNot =
    s.total === 0
      ? '没有能导入的行'
      : hasIssues && !skipInvalid
        ? '有问题的行：改好文件再预览，或者勾上面「跳过有问题的行」先导其余的'
        : missing.length > 0
          ? `还有 ${missing.length} 组没选区域：选一个、新建一个，或选「先不分」`
          : pending.length > 0
            ? '上一次导入结果待确认：先在页面上方处理'
            : '';
  const apply = async () => {
    const clientKey = uuid();
    setBusy(true);
    setError(null);
    try {
      const r = await sendErpOp<DeviceImportResult>({
        key: clientKey,
        type: 'space_import',
        url: '/api/admin/spaces/devices/imports',
        body: { ...fileBody(file), skipInvalid: hasIssues && skipInvalid, zones: zoneChoicesOf(preview.zones, picks), clientKey, storeId: session.store.id },
        summary: `${label} · ${file.fileName} · ${s.total} 台${feeChanges ? `、改收费 ${feeChanges} 种` : ''}`,
        staffName: session.staff.displayName,
      });
      await Promise.all([
        invalidateSpaces(),
        qc.invalidateQueries({ queryKey: ['admin', 'usage-rules'] }),
        qc.invalidateQueries({ queryKey: ['room-center'] }),
        qc.invalidateQueries({ queryKey: ['usages'] }),
      ]);
      const blocked = r.pricing?.blocked ?? [];
      toast({
        tone: blocked.length ? 'info' : 'success',
        title: r.replayed ? '这次导入之前已经写过了' : `台位新建 ${r.created.length} / 更新 ${r.updated.length}`,
        body:
          [
            r.newTypes.length ? `设成台位：${r.newTypes.join('、')}` : '',
            r.fees?.length ? `改收费：${r.fees.join('、')}` : '',
            r.pricing?.types.length ? `计费跟着价目表：${r.pricing.types.join('、')}` : '',
            ...blocked.map((b) => `${b.name}：${b.reason}`),
          ]
            .filter(Boolean)
            .join('；') || undefined,
      });
      onDone();
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '导入结果待确认', body: '已记在本机：请在页面上方查回、按原内容重新提交或作废，不要改了文件再导入。' });
        onDone();
      } else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const badRows = new Set(preview.issues.map((i) => i.row));
  return (
    <section className="space-y-3" data-testid="space-import-devices">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
        <span className="font-bold">
          《{label}》 · {s.total} 台
        </span>
        <span>
          新建 <b className="num">{s.created}</b> · 更新 <b className="num">{s.updated}</b> · 不变 <b className="num">{s.unchanged}</b>
        </span>
        {hasIssues ? <Badge tone="clay">{badRows.size} 行有问题</Badge> : <Badge tone="pine">校验通过</Badge>}
      </div>
      <div className="flex flex-wrap gap-2 text-[12.5px]" data-testid="space-import-device-types">
        {preview.types.map((t) => (
          <span key={t.name} className="flex items-center gap-1.5 rounded-md border border-line bg-card px-2.5 py-1">
            <span className="font-semibold">{t.name}</span>
            <span className="num text-ink-3">{t.count} 台</span>
            {t.isTable ? <Badge>已是台位</Badge> : <Badge tone="yuzu">导入时设成台位</Badge>}
          </span>
        ))}
      </div>
      <FeeList fees={fees} />
      <Notices notices={preview.notices} testId="space-import-devices-notices" />
      <IssueList issues={preview.issues} testId="space-import-devices-issues" />
      <Card className="space-y-3 p-5">
        <SectionTitle>导入</SectionTitle>
        {hasIssues && s.total > 0 && (
          <div className="max-w-xl" data-testid="space-import-devices-skip">
            <ConfirmCheck checked={skipInvalid} onChange={setSkipInvalid} tone="clay">
              跳过有问题的 {badRows.size} 行，先导其余的 {s.total} 台
            </ConfirmCheck>
          </div>
        )}
        <SpaceImportZones groups={preview.zones} picks={picks} onChange={setPicks} disabled={busy} />
        <Button variant="primary" disabled={!!whyNot} loading={busy} icon={<CircleCheck className="size-4" />} onClick={() => void apply()} data-testid="space-import-devices-apply">
          导入 {s.created + s.updated} 台（新建 {s.created}、更新 {s.updated}）{feeChanges > 0 && `，改收费 ${feeChanges} 种`}
        </Button>
        {whyNot && (
          <p className="text-[12.5px] text-clay" data-testid="space-import-devices-why-not">
            {whyNot}
          </p>
        )}
        {error && <Notice tone="error" title={error} />}
      </Card>
      <ul className="flex flex-wrap gap-1.5 rounded-lg border border-line bg-card p-3" data-testid="space-import-device-rows">
        {preview.rows.map((r) => (
          <li key={r.code} title={`${r.name} · ${r.type} · ${r.floor}${r.changes.length ? ` · 改：${r.changes.join('、')}` : ''}`}>
            <Badge tone={STATE_TONE[r.state]}>
              <span className="num">{r.code}</span>
              {r.state !== 'same' && <span className="text-[12px]">{STATE_LABEL[r.state]}</span>}
            </Badge>
          </li>
        ))}
      </ul>
    </section>
  );
}
