// ERP 几个表格导入页（物料、供应商、出入库台账、需求表、集采清单、期初未付、商城 SKU）共用的一套：
// 选文件 → 预览 → 写入的状态与提交，加选文件的框、下载模板的链接、预览与导入两个按钮、导入记录。

import type { ReactNode } from 'react';
import { CircleCheck, Download, FileSearch, FileUp } from 'lucide-react';
import type { ErpOpType } from '@shared/erp';
import { ApiError, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpPending } from '../../lib/erpPending';
import type { LoadedTable } from '../../lib/import-file';
import { useSession } from '../../lib/session';
import { useTableImport } from '../../lib/useTableImport';
import { uuid } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { useToast } from '../../components/Toast';
import { Button, Skeleton } from '../../components/ui';

/** 选好的文件交给服务端的样子 */
export const fileBody = (f: LoadedTable) => ({ fileName: f.fileName, csv: f.csv, xlsxBase64: f.xlsxBase64 });

/**
 * 选文件、预览照 lib/useTableImport；写入带操作编号：先把编号和原请求（含文件内容）记在本机并读回核对，记不下就不发请求；
 * 结果不明的那一次由页面上方按原编号查回、原样重新提交或作废——不要改了文件再导入（内容一变，同一个文件的查重就认不出来）。
 * place：「结果待确认」在哪里处理；onReset：换文件、写完以后页面自己要清的（勾选、选项）；load：表里带图片的自己读文件。
 */
export function useErpTableImport<P, F extends LoadedTable = LoadedTable>({
  types,
  place = '页面上方',
  onReset,
  load,
}: {
  types: readonly ErpOpType[];
  place?: string;
  onReset?: () => void;
  load?: (f: File) => Promise<F>;
}) {
  const session = useSession();
  const toast = useToast();
  const { reset: resetTable, choose: chooseFile, ...table } = useTableImport<P, F>(load);
  // 查回、按原内容重新提交或作废之前，不能再写入新的一份
  const pending = useErpPending(types);
  const { setBusy, setError } = table;
  const reset = () => {
    resetTable();
    onReset?.();
  };
  const choose = (f: File | undefined) => {
    onReset?.();
    return chooseFile(f);
  };
  const apply = async <R,>(o: {
    type: ErpOpType;
    url: string;
    /** 不含操作编号，发的时候带上 */
    body: Record<string, unknown>;
    /** 写入以前先做的（把图片传上去）：返回要一起带的字段；返回 null = 先不写，页面自己写明为什么 */
    prepare?: () => Promise<Record<string, unknown> | null>;
    summary: string;
    /** 写进去了：刷新、提示；选的文件与预览随后清掉 */
    ok: (result: R) => unknown;
    onUnsure?: () => void;
    /** 预览以后情况变了（别人刚导过同一份、对上的档案又改了）的拒绝原因：写明原因、照现在的重新预览 */
    recheck?: { codes: readonly string[]; run: () => unknown };
    /** 上一次还没确认结果时怎么说 */
    stuck?: string;
  }) => {
    if (pending.length > 0) return setError(o.stuck ?? `上一次导入结果待确认：请先在${place}查回、按原内容重新提交或作废`);
    const clientKey = uuid();
    setBusy('apply');
    setError(null);
    try {
      const more = o.prepare ? await o.prepare() : {};
      if (!more) return;
      const result = await sendErpOp<R>({ key: clientKey, type: o.type, url: o.url, body: { ...o.body, ...more, clientKey }, summary: o.summary, staffName: session.staff.displayName });
      await o.ok(result);
      reset();
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '导入结果待确认', body: `已记在本机：请在${place}查回、按原内容重新提交或作废，不要改了文件再导入。` });
        reset();
        o.onUnsure?.();
      } else if (e instanceof ErpPendingStoreError) setError(`${e.message} 文件较大时也可以拆成几份分批导入。`);
      else {
        setError(errorMessage(e));
        if (e instanceof ApiError && o.recheck?.codes.includes(e.code)) void o.recheck.run();
      }
    } finally {
      setBusy(null);
    }
  };
  return { ...table, pending, reset, choose, apply };
}

type Busy = 'read' | 'preview' | 'apply' | null;

/** 选表格文件的虚线框：没选时写选什么，选了写文件名与认出来的编码；预览、写入的时候不能换 */
export function ImportFilePicker({
  file,
  busy,
  onPick,
  label,
  testId,
  csvFirst,
  nameClassName = 'font-semibold',
  repick,
}: {
  file: LoadedTable | null;
  busy: Busy;
  onPick: (f: File | undefined) => unknown;
  /** 读屏念的名字 */
  label: string;
  testId: string;
  /** 提示里 CSV 写在前面 */
  csvFirst?: boolean;
  nameClassName?: string;
  /** 取消以后再选同一个文件也要读（不清的话浏览器不报「换了文件」） */
  repick?: boolean;
}) {
  return (
    <label className="flex cursor-pointer flex-wrap items-center gap-3 rounded-md border border-dashed border-line-strong px-4 py-3 text-[13px] hover:border-ink-3">
      <FileUp className="size-5 text-ink-3" />
      <span className={nameClassName}>{file ? `${file.fileName}（${file.encoding}）` : csvFirst ? '选择 CSV 或 Excel 文件' : '选择 Excel 或 CSV 文件'}</span>
      <input
        type="file"
        accept={csvFirst ? '.csv,.xlsx,text/csv' : '.xlsx,.csv,text/csv'}
        className="sr-only"
        aria-label={label}
        disabled={busy === 'preview' || busy === 'apply'}
        onClick={(e) => {
          if (repick) e.currentTarget.value = '';
        }}
        onChange={(e) => void onPick(e.target.files?.[0])}
        data-testid={testId}
      />
    </label>
  );
}

/** 下载表格的链接（模板、导出的台账），样子是描边按钮 */
export function SheetLink({
  href,
  download,
  label = '下载模板',
  icon = <Download className="size-4" />,
  testId,
}: {
  href?: string;
  download: string;
  label?: string;
  icon?: ReactNode;
  testId: string;
}) {
  return (
    <a
      href={href}
      download={download}
      className="tap relative flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
      data-testid={testId}
    >
      {icon}
      {label}
    </a>
  );
}

/** 「预览」「导入」一对按钮：读文件、预览、写入的时候都锁着 */
export function ImportButtons({
  hasFile,
  busy,
  blocked,
  onPreview,
  onApply,
  applyLabel,
  testId,
}: {
  hasFile: boolean;
  busy: Busy;
  /** 现在还不能导入（没预览、有要改的行、导入过了） */
  blocked: boolean;
  onPreview: () => unknown;
  onApply: () => unknown;
  applyLabel: string;
  /** 两个按钮的 data-testid 是 `${testId}-preview`、`${testId}-apply` */
  testId: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="secondary"
        icon={<FileSearch className="size-4" />}
        disabled={!hasFile || busy !== null}
        loading={busy === 'preview'}
        onClick={() => void onPreview()}
        data-testid={`${testId}-preview`}
      >
        预览
      </Button>
      <Button variant="primary" icon={<CircleCheck className="size-4" />} disabled={blocked || busy !== null} loading={busy === 'apply'} onClick={() => void onApply()} data-testid={`${testId}-apply`}>
        {applyLabel}
      </Button>
    </div>
  );
}

/** 页面下方的「导入记录」 */
export function ImportHistory<T extends { id: number }>({ query, empty, row, testId }: { query: { isPending: boolean; data?: T[] }; empty: string; row: (h: T) => ReactNode; testId?: string }) {
  return (
    <section>
      <h2 className="mb-2 text-[13px] font-bold text-ink-2">导入记录</h2>
      {query.isPending ? (
        <Skeleton className="h-24" />
      ) : !query.data?.length ? (
        <EmptyState art="calm" title={empty} className="rounded-lg border border-dashed border-line-strong py-6" />
      ) : (
        <ul className="divide-y divide-line/70 rounded-lg border border-line bg-card shadow-card" data-testid={testId}>
          {query.data.map(row)}
        </ul>
      )}
    </section>
  );
}
