import { useRef, useState, type ReactNode } from 'react';
import { FileSpreadsheet, FileCheck2 } from 'lucide-react';
import { BOARD_FILE_LIMIT, type BoardPreview, type BoardTicket } from '@shared/board-preview';
import { shiftDate } from '@shared/labels';
import { formatYuan } from '@shared/money';
import { Button, Card, Input, Notice } from '../../components/ui';
import { Money } from '../../components/Money';
import { api } from '../../lib/api';
import { useSubmit } from '../../lib/useSubmit';
import { bytesToBase64 } from '../../lib/import-file';
import { useBusinessToday } from '../../lib/revenue';
import { useSession } from '../../lib/session';
import { Kpi } from './charts';

export function BoardPreviewTab({ submit }: { submit?: (data: BoardTicket, reset: () => void) => ReactNode }) {
  const { store } = useSession();
  const today = useBusinessToday();
  const [day, setDay] = useState(() => shiftDate(today, -1));
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [result, setResult] = useState<BoardTicket>();
  const { busy, error, setError, submit: run } = useSubmit();
  function choose(next?: File) {
    setResult(undefined);
    setError('');
    setFile(undefined);
    if (next && (!/\.xlsx$/i.test(next.name) || !next.size || next.size > BOARD_FILE_LIMIT)) {
      setError('请选择非空的 Excel 工作簿（.xlsx），最大 4 MB。');
      return;
    }
    setFile(next);
  }
  async function check() {
    if (!file || !day || busy) return;
    setResult(undefined);
    await run(async () => {
      const snapshot = await api.post<BoardPreview>('/api/erp/revenue/board-preview', { businessDate: day, storeId: store.id, xlsxBase64: bytesToBase64(await file.arrayBuffer()) });
      if (snapshot.storeId !== store.id || snapshot.businessDate !== day) throw new Error('门店或营业日已变更，请重新选择。');
      setResult(snapshot);
    });
  }
  return (
    <div className="space-y-5">
      <Card className="space-y-4 p-4 sm:p-6">
        <div>
          <div className="mb-1 text-xs font-semibold text-pine">{store.name} · 董事会经营看板</div>
          <h2 className="text-lg font-bold">核对项目收入明细</h2>
          <p className="mt-1 text-sm text-ink-3">选择已日结的一个营业日。点击预检后，文件交由本系统计算，仅在本页显示汇总。</p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="block w-full min-w-0 text-sm font-medium sm:w-48">
            营业日期
            <Input
              className="mt-1"
              type="date"
              max={today}
              value={day}
              disabled={busy}
              onChange={(e) => {
                setDay(e.target.value);
                choose();
              }}
            />
          </label>
          <input
            hidden
            ref={input}
            type="file"
            aria-label="项目收入明细表"
            accept=".xlsx"
            disabled={busy}
            onChange={(e) => {
              choose(e.currentTarget.files?.[0]);
              e.currentTarget.value = '';
            }}
          />
          <Button icon={<FileSpreadsheet className="size-4" />} disabled={busy} onClick={() => input.current?.click()}>
            {file ? '换一份表' : '选择 Excel'}
          </Button>
          <Button icon={<FileCheck2 className="size-4" />} variant="primary" disabled={!file || !day || day > today} loading={busy} onClick={() => void check()}>
            开始预检
          </Button>
          {file && (
            <Button variant="ghost" disabled={busy} onClick={() => choose()}>
              清除
            </Button>
          )}
        </div>
        {file && <p className="break-all text-sm font-semibold text-pine">{file.name}</p>}
        <p className="text-xs leading-5 text-ink-3">单张工作表，最多 4 MB。首行需要营业日期、订单号、手牌号、项目名称、销售金额、优惠金额、销售收入。保留零元和退项，编号请按文本导出。</p>
      </Card>
      <div aria-live="polite" className="space-y-4">
        {error && <Notice tone="error" title={error} />}
        {result && <BoardSummary data={result} />}
        {result?.ticket && submit?.(result, () => choose())}
      </div>
    </div>
  );
}

export function BoardSummary({ data: d, historical }: { data: BoardPreview; historical?: boolean }) {
  const issues = [
    !d.storeMatched && '原表缺少门店信息，需对照导出来源确认门店。',
    d.repeatedLines > 0 && `${d.repeatedLines} 行关键字段重复，已保留，需区分重复导出与多次消费。`,
    d.differenceLines > 0 && `${d.differenceLines} 行销售金额减优惠与销售收入不符，保留原项目金额。`,
  ].filter(Boolean);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold">
          {d.businessDate} · {historical ? '明细汇总' : '待核对'}
        </h3>
        <span className="text-sm text-ink-3">
          {d.lines} 行明细 · {d.negativeLines} 行负收入
        </span>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi tone="pine" label="项目营业收入" testId="board-revenue">
          <Money cents={d.revenue} />
        </Kpi>
        <Kpi label="消费人次" testId="board-visits">
          {d.visits}
        </Kpi>
        <Kpi label="订单数" testId="board-orders">
          {d.orders}
        </Kpi>
        <Kpi label="项目人均">
          <Money cents={d.perVisit} />
        </Kpi>
      </div>
      <Card className="grid gap-4 p-4 text-sm sm:grid-cols-3">
        {(
          [
            ['销售金额', d.sales],
            ['优惠金额', d.discount],
            ['销售减优惠与收入差额', d.sales - d.discount - d.revenue],
          ] as const
        ).map(([label, amount]) => (
          <div key={label}>
            <div className="text-ink-3">{label}</div>
            <div className="mt-1 font-semibold tabular-nums">{formatYuan(amount)}</div>
          </div>
        ))}
      </Card>
      <Notice tone={issues.length ? 'warning' : 'info'} title={issues.length ? '请核对原表' : '请与日结表核对'}>
        {issues.map((issue, i) => (
          <p key={i}>{issue}</p>
        ))}
        消费人次按订单号与手牌号组合去重，含零元。{historical ? '本记录不改动门店账务。' : '日结状态需另行确认，预检不写入账务或发布给董事。'}
      </Notice>
    </>
  );
}
