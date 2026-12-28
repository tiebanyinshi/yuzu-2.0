import { useState } from 'react';
import { Navigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, FileSearch, X } from 'lucide-react';
import { MATERIAL_ARCHIVE_PATH } from '@shared/erp';
import {
  MATERIAL_CODE_ROLE_LABELS,
  MATERIAL_IMPORT_MAX_IMAGES,
  MATERIAL_IMPORT_MAX_ROWS,
  MATERIAL_IMPORT_MODE_LABELS,
  MATERIAL_IMPORT_MODES,
  type MaterialCodeChoice,
  type MaterialImportDuplicatePick,
  type MaterialImportIssue,
  type MaterialImportMode,
  type MaterialImportPreview,
  type MaterialImportResult,
  type MaterialImportSamePick,
} from '@shared/inventory';
import { SKU_SHEET_REQUIRED } from '@shared/material-rules';
import { formatYuan } from '@shared/money';
import { api } from '../../lib/api';
import { useCan } from '../../lib/session';
import { cn, formatDateTime } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { ImportProblems } from '../../components/ImportProblems';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { useToast } from '../../components/Toast';
import { Badge, Button, ConfirmCheck, Notice, Segmented, Select } from '../../components/ui';
import { useInvalidateInventory } from './queries';
import { fileBody, ImportFilePicker, ImportHistory, SheetLink, useErpTableImport } from './importParts';
import { BackTitle } from './formParts';
import { FormulaErrors } from './FormulaErrors';
import { duplicateExtraCount, DuplicateRowsList, DuplicateRowsNotice } from './MaterialImportDuplicateRows';
import { RevertAction, RevertDialog, RevertResult } from './MaterialImportRevert';
import { sameLeft, SameNames } from './MaterialImportSameNames';
import { loadPictureTable, uploadPictures, type PictureTable } from './sheet-pictures';

// 物料批量导入（8.3.14 ERP V1.1 FR-04；8.3.60 认 SCM 商品分类明细等三种表、加「全部覆盖」）：下载模板 → 选方式 → 选 CSV 或 Excel → 预览（逐行校验）→ 写入。
// 追加：编码已存在的跳过；全部覆盖：编码已有的按表更新、原物品编号对上的改成新编号、表里没有的停用（要再勾一次确认）。
// 有问题的行不建、不改，其余照常；结果写明建了、更新了、停用了几样，跳过与失败的行号和原因（导入记录里留着）。
// 店主 2026-12-10（SKU 维护与物料档案合一，docs/ERP_SUPPLY_1209.md 第 14 节）：表头像编码的列（SCM 编码、商品编码、货号……）都认；
// 两列以上时预览里列出来，导入的人定哪一列当 SKU 编码、哪一列记原编码或条形码；两列以上都像 SKU 编码的必须先选。
// 店主 2026-12-11（ES28「从同一张表格导入商品和报价，即SKU物料信息导入」）：表里带供应商报价几列的，同一行一并建报价（草稿或一并提交审核）；
// 有问题的行在写入按钮上面提醒，可以「只导入没问题的」，也可以「取消导入」。
// 店主 2026-12-27（ES79）：《SKU 录入》表新建的由系统按小类接着编号，不看表里的流水号；预览列出每一行编成什么号，写完以实际编的为准。
// 店主 2026-12-26（「加上同名提醒」，ES51）：名称和规格与已有的相同、编码不同的，预览里逐行选是不是同一样，选完自动再核对一次，没选完不能写入。
// 店主 2026-12-27（「三样都做」，docs/ERP_V11.md 第 4.7 节）：多一种「按表更新」，导出来的表改完导回来，预览里逐样写明改了什么；
// 表里嵌着的商品图跟着进去：选文件时先去掉图片本体，点写入时把要加的几张压缩后传上去，有传不上去的先停下来问。
// 店主 2026-12-27（「全部覆盖太危险了，能不能加一个退回上一个版本」，ES85）：导错了在结果或导入记录里点「退回」（MaterialImportRevert.tsx）。

const TEMPLATE_URL = '/api/inventory/material-imports/template';
const SHEET_KIND_LABELS: Record<MaterialImportPreview['format'], string> = { sku: '《SKU 录入》表', scm: 'SCM 明细 / 编码总表', plain: '原来的模板' };
const useMaterialImports = (enabled: boolean) => useQuery({ queryKey: ['inv', 'material-imports'], queryFn: () => api.get<MaterialImportResult[]>('/api/inventory/material-imports'), enabled });

export function MaterialImportPage() {
  const can = useCan();
  const toast = useToast();
  const qc = useQueryClient();
  const invalidateInventory = useInvalidateInventory();
  const allowed = can('inventory.master');
  const {
    file,
    preview,
    setPreview,
    busy,
    error,
    reset,
    pending,
    choose: chooseFile,
    runPreview: previewWith,
    apply: write,
  } = useErpTableImport<MaterialImportPreview, PictureTable>({ types: ['erp_import'], load: loadPictureTable });
  const [result, setResult] = useState<MaterialImportResult | null>(null);
  const [reverting, setReverting] = useState<MaterialImportResult | null>(null);
  const [mode, setMode] = useState<MaterialImportMode>('append');
  const [confirmed, setConfirmed] = useState(false);
  // 编码列的用途：null = 按表头猜（两列以上都像 SKU 编码时预览会要求选）；换了文件清掉
  const [columns, setColumns] = useState<MaterialCodeChoice | null>(null);
  // 一并建的报价建成待审核（ES28）；不勾建成草稿，到「供应商报价」里再提交
  const [submitQuotes, setSubmitQuotes] = useState(false);
  // 同一个文件再按全部覆盖写一次（店主 2026-12-11，ES36）：多确认一次
  const [repeatConfirmed, setRepeatConfirmed] = useState(false);
  // 名称和规格相同的行选的是不是同一样（ES51）；换了文件、方式、编码列就重新选
  const [same, setSame] = useState<Record<number, MaterialImportSamePick>>({});
  // 表内名称、规格、品牌都一样的重复项：提醒后勾确认每组只导入一项，并可按组切换保留哪一行
  const [dedupeConfirmed, setDedupeConfirmed] = useState(false);
  const [keepRows, setKeepRows] = useState<Record<number, number>>({});
  // 表里的商品图：传到第几张了；没传上去的几张（先不写，问要不要不带它们）
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [lost, setLost] = useState<MaterialImportIssue[]>([]);
  const history = useMaterialImports(allowed);
  if (!allowed) return <Navigate to={MATERIAL_ARCHIVE_PATH} replace />;

  const invalidate = async () => {
    await invalidateInventory();
    await qc.invalidateQueries({ queryKey: ['inv', 'material-imports'] });
  };
  const toKeepList = (map: Record<number, number>): MaterialImportDuplicatePick[] =>
    Object.entries(map)
      .map(([firstRow, keepRow]) => ({ firstRow: Number(firstRow), keepRow }))
      .sort((a, b) => a.firstRow - b.firstRow);
  const body = (overwriteOld: boolean, cols: MaterialCodeChoice | null, sameNames: MaterialImportSamePick[], keeps: MaterialImportDuplicatePick[]) => ({
    ...fileBody(file!),
    encoding: file!.encoding,
    mediaKey: file!.media?.key,
    mode,
    overwriteOld,
    columns: cols,
    sameNames,
    keepRows: keeps,
  });
  // 换了方式，原来的预览不算数，要重新预览、重新确认
  const changeMode = (m: MaterialImportMode) => {
    setMode(m);
    setLost([]);
    setPreview(null);
    setConfirmed(false);
    setRepeatConfirmed(false);
    setDedupeConfirmed(false);
    setKeepRows({});
    setSame({});
  };

  const choose = (f: File | undefined) => {
    setResult(null);
    setLost([]);
    setConfirmed(false);
    setRepeatConfirmed(false);
    setDedupeConfirmed(false);
    setKeepRows({});
    setColumns(null);
    setSame({});
    return chooseFile(f);
  };
  // 取消导入（店主 2026-12-11）：这份预览不要了，文件也清掉，什么都不写
  const cancel = () => {
    reset();
    setResult(null);
    setLost([]);
    setConfirmed(false);
    setRepeatConfirmed(false);
    setDedupeConfirmed(false);
    setKeepRows({});
    setColumns(null);
    setSame({});
  };
  const runPreview = (overwriteOld = false, cols = columns, picks = same, keeps = keepRows, preserveDedupe = false) => {
    setConfirmed(false);
    setRepeatConfirmed(false);
    if (!preserveDedupe) setDedupeConfirmed(false);
    setLost([]);
    return previewWith(() => api.post<MaterialImportPreview>('/api/inventory/material-imports/preview', body(overwriteOld, cols, Object.values(picks), toKeepList(keeps))));
  };
  // 改了编码列的用途：照新的选择重新预览（追加时原编号覆盖的勾选跟着清掉，换了原编码列它就不算数了）
  const pickColumns = (cols: MaterialCodeChoice) => {
    setColumns(cols);
    setKeepRows({});
    setSame({});
    return runPreview(false, cols, {}, {});
  };
  // 同名的选完了就照选的再核对一次，要建、要更新几样以核对完的为准；没选完只记在页面上
  const pickSame = (next: Record<number, MaterialImportSamePick>) => {
    setSame(next);
    if (preview && sameLeft(preview.sameNames, next).length === 0) void runPreview(preview.overwriteOld, columns, next, keepRows, true);
  };
  // 表内重复项切换保留哪一行：清掉该组旧的同名选择，立即重新核对
  const pickDuplicate = (firstRow: number, keepRow: number) => {
    const nextKeep = { ...keepRows, [firstRow]: keepRow };
    setKeepRows(nextKeep);
    const groupRows = new Set(preview?.duplicateGroups.find((g) => g.firstRow === firstRow)?.rows.map((r) => r.row) ?? []);
    const nextSame = Object.fromEntries(Object.entries(same).filter(([r]) => !groupRows.has(Number(r))));
    setSame(nextSame);
    if (preview) void runPreview(preview.overwriteOld, columns, nextSame, nextKeep, true);
  };
  const replace = preview?.mode === 'replace';
  const pictures = preview?.pictures ?? [];
  const pictureCount = pictures.reduce((n, p) => n + p.paths.length, 0);
  const workCount = preview ? preview.ready.length + preview.updates.length + preview.quotes.length + pictures.length : 0;
  // 要写的行：新建的、按表更新的，加上物品资料不动、只建报价或只加图的
  const workRows = preview ? new Set([...preview.ready, ...preview.updates, ...preview.quotes, ...pictures].map((x) => x.row)).size : 0;
  // 写过的文件：按表更新、全部覆盖多确认一次可以再写（ES36），追加照旧只写一次
  const repeatable = !!preview && preview.mode !== 'append' && !!preview.duplicateOf;
  const duplicateGroups = preview?.duplicateGroups ?? [];
  const duplicateExtra = duplicateExtraCount(duplicateGroups);
  const undecided = preview ? sameLeft(preview.sameNames, same).length : 0;
  const blocked = preview ? blockedReason(preview, { workCount, confirmed, repeatConfirmed, dedupeConfirmed, pending: pending.length > 0, undecided }) : null;

  // 写入带新的操作编号：先把编号与原请求记在本机并读回核对，记不下就不发；结果不明的由页面上方查回、原样重新提交或作废
  // 带图的先把图传上去：有传不上去的停下来写明是哪几行，再点一次重传，或者不带那几张（skipLost）
  const sendPictures = async (skipLost: boolean) => {
    setLost([]);
    if (!pictureCount) return {};
    if (!file?.media) throw new Error('表里的图片取不出来，请在 WPS 里另存一份再导');
    try {
      const sent = await uploadPictures(
        file.media,
        pictures.flatMap((p) => p.paths),
        (done, total) => setProgress({ done, total }),
      );
      const why = new Map(sent.lost.map((l) => [l.path, l.reason]));
      if (!why.size || skipLost) return { images: sent.images };
      setLost(pictures.flatMap((p) => p.paths.flatMap((path) => (why.has(path) ? [{ row: p.row, code: p.code, name: p.name, message: why.get(path)! }] : []))));
      return null;
    } finally {
      setProgress(null);
    }
  };
  const apply = async (skipLost = false) => {
    if (!file || !preview) return;
    await write<{ import: MaterialImportResult; replayed: boolean }>({
      type: 'erp_import',
      url: '/api/inventory/material-imports',
      body: {
        ...body(
          preview.overwriteOld,
          preview.codeChoice,
          preview.sameNames.map((x) => ({ row: x.row, same: x.same, seen: x.matches.map((m) => m.code) })),
          preview.duplicateGroups.map((g) => ({ firstRow: g.firstRow, keepRow: g.keepRow })),
        ),
        dedupeRows: preview.duplicateGroups.length > 0 && dedupeConfirmed,
        confirmReplace: confirmed,
        submitQuotes: preview.quotes.length > 0 && submitQuotes,
        repeatOf: repeatable && repeatConfirmed ? preview.duplicateOf!.id : null,
      },
      prepare: () => sendPictures(skipLost),
      summary: `物料${preview.mode === 'append' ? '' : `（${MATERIAL_IMPORT_MODE_LABELS[preview.mode]}${repeatable ? '，同一个文件再写一次' : ''}）`} · ${file.fileName} · ${preview.rowCount} 行${preview.quotes.length ? ` · 报价 ${preview.quotes.length} 条` : ''}${pictureCount ? ` · 图 ${pictureCount} 张` : ''}`,
      ok: async (r) => {
        await invalidate();
        toast({ tone: 'success', title: r.replayed ? '这个文件之前已经这样导入过' : resultTitle(r.import), body: r.import.fileName });
        setResult(r.import);
      },
      // 预览以后物品资料变了（刚有人建了同名的、改了名）或表内重复选择过期：照现在的重新核对，列出来重新选
      recheck: {
        codes: ['CHOICE_REQUIRED', 'IMPORT_STALE'],
        run: () => {
          setKeepRows({});
          return runPreview(preview.overwriteOld, columns, same, {});
        },
      },
    });
  };

  return (
    <>
      <PageHeader
        dateMode="calendar"
        title={<BackTitle to={MATERIAL_ARCHIVE_PATH} back="返回 SKU 维护" title="SKU 物料信息导入" />}
        subtitle="一张表导入物品资料、商品图和供应商报价：先选方式再预览；有问题的行会提醒，可以只导入没问题的，或取消导入"
      />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1080px] space-y-4 px-5 py-5 md:px-7" data-testid="material-import">
          <ErpPendingPanel types={['erp_import']} className="space-y-2" onFound={() => void invalidate()} />
          <section className="space-y-3 rounded-lg border border-line bg-card p-5 shadow-card">
            <div className="flex flex-wrap items-center gap-3">
              <SheetLink href={TEMPLATE_URL} download="SKU物料信息导入模板.xlsx" testId="material-import-template" />
              <span className="text-[12.5px] text-ink-3">门店《SKU 录入》表的样式，标色的 {SKU_SHEET_REQUIRED.length} 列必填；后面几列是供应商报价（选填）</span>
            </div>
            <p className="text-[12.5px] leading-relaxed text-ink-3">
              <b className="text-ink-2">门店《SKU 录入》表</b>直接选文件就能导，逐行按必填、选填核对，缺了、对不上的写明原因，不导那一行。必填：{SKU_SHEET_REQUIRED.join('、')}
              。规格不限写「通用」；单位一样换算填 1。选好小类就行，新物品的 SKU
              编码由系统接着现有的号编，表里的流水号不用填、填了也不看。表里名称、规格、品牌都一样的重复行会先提醒，确认后每组只导入其中一行、其余跳过。系统没有单独一栏的（常用部门、默认仓库、最小采购量这些）记进备注。一份最多{' '}
              {MATERIAL_IMPORT_MAX_ROWS} 行。
            </p>
            <p className="text-[12.5px] leading-relaxed text-ink-3">
              以前的三种表也还认：SCM 商品分类明细、物资编码总表（SKU 编码清单）、原来的模板（编码、名称、库存单位……）。它们没有领用单位这些必填的列，新建的导完要到 SKU 维护补齐。表头在前 12
              行里自动找，多张工作表用第一张认得出表头的。
            </p>
            <p className="text-[12.5px] leading-relaxed text-ink-3" data-testid="material-import-image-hint">
              <b className="text-ink-2">商品图</b>
              ：表里「商品图」那几列嵌了图的，跟着一起导入，编码已有的加到原来的图后面，一样最多 6 张。图要用 WPS「插入 → 图片 →
              嵌入单元格」放进格子里，浮在格子上面的读不进来。图多、文件大不要紧，一次最多 {MATERIAL_IMPORT_MAX_IMAGES} 张。
            </p>
            <p className="text-[12.5px] leading-relaxed text-ink-3" data-testid="material-import-quote-hint">
              <b className="text-ink-2">供应商报价</b>
              ：表里带「供应商编码（或供应商名称）、未税单价（元）、价格有效期至」几列的，写了供应商和单价的那一行一并建这一家的报价（税率、起订量、交期、运费、适用门店选填），报价编码编成「物品编码-供应商编码」。物品资料里已有的照样建报价、物品资料不改——已经导过物品的表加上报价几列再导一次就行；这家供应商已有这样物品的报价的不重复建。报价审核上架以后采购商城里才看得到。
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-[13px] font-bold text-ink-2">导入方式</span>
              <Segmented
                ariaLabel="导入方式"
                value={mode}
                onChange={changeMode}
                options={MATERIAL_IMPORT_MODES.map((m) => ({ value: m, label: MATERIAL_IMPORT_MODE_LABELS[m], disabled: busy === 'preview' || busy === 'apply' }))}
              />
            </div>
            <p className="text-[12.5px] leading-relaxed text-ink-3" data-testid="material-import-mode-hint">
              {mode === 'append'
                ? '追加：只建系统里没有的，已有的资料不改（表里有商品图的，图照加）；原物品编号已有的，预览后会问你要不要覆盖（改成新编号、按表更新），不覆盖就跳过。编码不同、名称和规格与已有的相同的，会问你是不是同一样。'
                : mode === 'update'
                  ? '按表更新：在 SKU 维护导出的表，改完导回来选这个。编码已有的只改和现在不一样的几项，空着的格子不改；系统里没有的新建；表里没有的物料不动、不停用。预览里逐样写明改了什么。导错了可以在下面的导入记录里点「退回」。'
                  : '全部覆盖：只保留这次导入的物料——编码已有的按表更新，原物品编号对上的改成新编号，表里没有的物料停用（有库存流水，不能删；停用后档案里默认看不到，要用再启用）。已有出入库的物料不改库存单位。编码不同、名称和规格与已有的相同的，会问你是不是同一样。导错了可以在下面的导入记录里点「退回」。'}
            </p>
            <ImportFilePicker file={file} busy={busy} onPick={choose} label="选择导入文件" csvFirst repick testId="material-import-file" />
            {preview && (
              <FormulaErrors items={preview.formulaErrors} testId="material-import-formula-errors">
                没有原表的，把这一列直接填上内容；选填的列清空也能导，以后在 SKU 维护里补。
              </FormulaErrors>
            )}
            {preview && !preview.needsCodeChoice && (
              <ImportProblems
                title={`有 ${preview.failed.length} 行有问题，不会导入`}
                items={preview.failed.map((f) => ({ key: `${f.row}`, label: issueLabel(f), where: `第 ${f.row} 行`, reasons: f.message.split('；') }))}
                testId="material-import-problems"
              >
                {workCount > 0 ? `可以「只导入没问题的 ${workRows} 行」，有问题的这几行物品和报价都不写；也可以「取消导入」，改好表再导。` : '没问题的行里没有要写的：请「取消导入」，改好表再导。'}
              </ImportProblems>
            )}
            {preview && !preview.needsCodeChoice && <DuplicateRowsNotice groups={duplicateGroups} hasWork={workCount > 0} />}
            {preview && !preview.needsCodeChoice && duplicateGroups.length > 0 && workCount > 0 && (!preview.duplicateOf || repeatable) && (
              <ConfirmCheck checked={dedupeConfirmed} onChange={setDedupeConfirmed}>
                <span data-testid="material-import-confirm-dedupe">
                  重复项每组只导入一项（共 {duplicateGroups.length} 项：保留选中的行，跳过其余 {duplicateExtra} 行重复）
                </span>
              </ConfirmCheck>
            )}
            {preview && preview.quotes.length > 0 && (!preview.duplicateOf || repeatable) && (
              <ConfirmCheck checked={submitQuotes} onChange={setSubmitQuotes}>
                <span data-testid="material-import-submit-quotes">{preview.quotes.length} 条报价一并提交审核（不勾建成草稿，到「供应商报价」里再提交；审核上架以后商城里才看得到）</span>
              </ConfirmCheck>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                disabled={!file}
                loading={busy === 'preview'}
                icon={<FileSearch className="size-4" />}
                onClick={() => void runPreview()}
                data-testid="material-import-preview"
              >
                预览
              </Button>
              <Button
                variant="primary"
                disabled={!preview || blocked !== null}
                loading={busy === 'apply'}
                icon={<CircleCheck className="size-4" />}
                onClick={() => void apply()}
                data-testid="material-import-apply"
              >
                {progress ? `正在传图 ${progress.done} / ${progress.total}` : applyLabel(preview, workCount, workRows, pictureCount)}
              </Button>
              {preview && (
                <Button variant="ghost" disabled={busy === 'apply'} icon={<X className="size-4" />} onClick={cancel} data-testid="material-import-cancel">
                  取消导入
                </Button>
              )}
            </div>
            {blocked && !busy && (
              <p className="text-[12.5px] font-semibold text-ink-2" data-testid="material-import-blocked">
                现在还不能写入：{blocked}
              </p>
            )}
            {lost.length > 0 && !busy && (
              <div className="space-y-2" data-testid="material-import-lost">
                <IssueList title={`有 ${lost.length} 张图没传上去，还没写入。再点一次写入会重传`} tone="clay" items={lost} testId="material-import-lost-list" />
                <Button size="sm" variant="secondary" disabled={blocked !== null} onClick={() => void apply(true)} data-testid="material-import-skip-lost">
                  不带没传上去的图，继续写入
                </Button>
              </div>
            )}
            {repeatable && workCount > 0 && (
              <ConfirmCheck tone="clay" checked={repeatConfirmed} onChange={setRepeatConfirmed}>
                <span data-testid="material-import-confirm-repeat">
                  这个文件在 {formatDateTime(preview!.duplicateOf!.createdAt)} 由 {preview!.duplicateOf!.createdByName} {MATERIAL_IMPORT_MODE_LABELS[preview!.duplicateOf!.mode]}导入过
                  {preview!.duplicateOf!.repeatNo > 0 && `（已经重写过 ${preview!.duplicateOf!.repeatNo} 次）`}：我确认再按这份表写一次
                </span>
              </ConfirmCheck>
            )}
            {replace && preview && workCount > 0 && (!preview.duplicateOf || repeatable) && (
              <ConfirmCheck tone="clay" checked={confirmed} onChange={setConfirmed}>
                <span data-testid="material-import-confirm-replace">
                  我确认全部覆盖：表里没有的 {preview.deactivate.length} 样物料会停用
                  {preview.deactivate.some((d) => d.hasStock) && `（其中 ${preview.deactivate.filter((d) => d.hasStock).length} 样还有库存）`}，{preview.updates.length}{' '}
                  样按表更新；导错了可以在下面的导入记录里退回
                </span>
              </ConfirmCheck>
            )}
            {pending.length > 0 && <Notice tone="warning" title="上一次导入结果待确认：请先在页面上方处理，再写入新的一份" />}
            {error && <Notice tone="error" title={error} />}
          </section>

          {preview && (
            <section className="space-y-3" data-testid="material-import-preview-result">
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                <span className="font-bold">共 {preview.rowCount} 行</span>
                <Badge tone="neutral">{SHEET_KIND_LABELS[preview.format]}</Badge>
                <Badge tone="pine">能建 {preview.ready.length}</Badge>
                {replace && (
                  <Badge tone="lake">
                    按表更新 {preview.updates.length}
                    {preview.updates.some((u) => u.from) && `（改编码 ${preview.updates.filter((u) => u.from).length}）`}
                  </Badge>
                )}
                {replace && <Badge tone="ember">停用 {preview.deactivate.length}</Badge>}
                {!replace && preview.updates.length > 0 && <Badge tone="lake">按表更新 {preview.updates.length}</Badge>}
                {pictureCount > 0 && (
                  <Badge tone="ember">
                    商品图 {pictureCount} 张（{pictures.length} 样）
                  </Badge>
                )}
                {preview.unchanged > 0 && <Badge>和现在一样 {preview.unchanged}</Badge>}
                {duplicateGroups.length > 0 && (
                  <Badge tone="yuzu">
                    表内重复 {duplicateGroups.length} 项（跳过 {duplicateExtra} 行）
                  </Badge>
                )}
                {preview.skipped.length > 0 && <Badge tone="lake">跳过 {preview.skipped.length}</Badge>}
                {undecided > 0 && <Badge tone="yuzu">同名待选 {undecided}</Badge>}
                {preview.failed.length > 0 && <Badge tone="clay">有问题 {preview.failed.length}</Badge>}
                {preview.warnings.length > 0 && <Badge tone="yuzu">提醒 {preview.warnings.length}</Badge>}
                {preview.quoteMode && <Badge tone="ember">一并建报价 {preview.quotes.length}</Badge>}
              </div>
              {preview.codeColumns.length > 1 && !plainSkuCodes(preview) && (
                <CodeColumns preview={preview} choice={busy === 'preview' && columns ? columns : preview.codeChoice} busy={busy !== null} onPick={(c) => void pickColumns(c)} />
              )}
              {preview.duplicateOf && (
                <Notice tone="warning" title={`这个文件已经在 ${formatDateTime(preview.duplicateOf.createdAt)} 由 ${preview.duplicateOf.createdByName} 这样导入过`}>
                  {preview.mode === 'append' ? '同一个文件追加只写一次；要再导，改好表另存一份，或选「按表更新」。' : '可以再写一次：在写入按钮下面多勾一次确认。'}
                </Notice>
              )}
              {duplicateGroups.length > 0 && (!preview.duplicateOf || repeatable) && <DuplicateRowsList groups={duplicateGroups} busy={busy !== null} onPick={pickDuplicate} />}
              {preview.sameNames.length > 0 && (!preview.duplicateOf || repeatable) && <SameNames preview={preview} picks={same} busy={busy !== null} onPick={pickSame} />}
              {preview.format !== 'sku' && preview.ready.length > 0 && (
                <Notice tone="warning" title={`这份不是《SKU 录入》表：要新建的 ${preview.ready.length} 样没核对必填的几列`} data-testid="material-import-not-sku">
                  规格、小类、领用单位这些表里没有或没写的不会拦，导完请到 SKU 维护补齐；要一次填齐，请用上面下载的模板。
                </Notice>
              )}
              {preview.failed.length > 0 && <IssueList title="有问题的行（物品和报价都不写，改好后可以另存一份再导入）" tone="clay" items={preview.failed} testId="material-import-failed" />}
              {!replace && preview.oldMatches.length > 0 && (
                <div className="space-y-2 rounded-lg border border-yuzu/50 bg-yuzu-soft/40 p-4" data-testid="material-import-old-matches">
                  <p className="text-[13px] font-bold text-ink">有 {preview.oldMatches.length} 行的原物品编号在物品资料里已经有了，要不要覆盖？</p>
                  <p className="text-[12.5px] leading-relaxed text-ink-2">
                    覆盖：把原来那样物料改成表里的新编号，名称、分类、参考价等按表更新（库存与出入库记录跟着它，不另建）；不覆盖：这几行跳过，原物料不动。
                  </p>
                  <p className="max-h-40 overflow-y-auto text-[12.5px] leading-relaxed text-ink-2">
                    {preview.oldMatches
                      .slice(0, 200)
                      .map((m) => `第 ${m.row} 行 ${m.from}「${m.fromName}」→ ${m.code || '系统编新号'}「${m.name}」`)
                      .join('；')}
                    {preview.oldMatches.length > 200 && ` 等 ${preview.oldMatches.length} 行`}
                  </p>
                  <ConfirmCheck checked={preview.overwriteOld} onChange={(v) => void runPreview(v, columns, same, keepRows, true)}>
                    <span data-testid="material-import-overwrite-old">覆盖原编号的物料（{preview.oldMatches.length} 样）</span>
                  </ConfirmCheck>
                </div>
              )}
              {preview.skipped.length > 0 && <IssueList title="跳过的行（已存在或表内重复）" tone="lake" items={preview.skipped} testId="material-import-skipped" />}
              {preview.warnings.length > 0 && <IssueList title="提醒（照常导入）" tone="lake" items={preview.warnings} testId="material-import-warnings" />}
              {replace && preview.deactivate.length > 0 && (
                <NameList
                  title={`表里没有、要停用的物料（${preview.deactivate.length} 样）`}
                  items={preview.deactivate.map((d) => `${d.code} ${d.name}${d.hasStock ? '（有库存）' : ''}`)}
                  testId="material-import-deactivate"
                />
              )}
              {preview.mode === 'update' && preview.updates.length > 0 && <ChangeList updates={preview.updates} />}
              {preview.mode !== 'update' && preview.updates.length > 0 && (
                <NameList
                  title={`按表更新的物料（${preview.updates.length} 样）`}
                  items={preview.updates.map((u) => (u.from ? `${u.from} → ${u.code} ${u.name}` : `${u.code} ${u.name}`))}
                  testId="material-import-updates"
                />
              )}
              {pictures.length > 0 && (
                <NameList
                  title={`要加商品图的物料（${pictures.length} 样，${pictureCount} 张）`}
                  items={pictures.map((p) => `${p.code} ${p.name}（${p.paths.length} 张）`)}
                  testId="material-import-pictures"
                />
              )}
              {preview.quotes.length > 0 && <QuoteList quotes={preview.quotes} />}
              {preview.format === 'sku' && preview.ready.length > 0 && (
                <NameList
                  title={`系统编好号的（${preview.ready.length} 样）：接着各小类现有的号往下编，写入前别人先用了的往后顺延`}
                  items={preview.ready.map(numberedLabel)}
                  testId="material-import-numbered"
                />
              )}
              {preview.format !== 'sku' && preview.ready.length > 0 && (
                <p className="text-[12.5px] text-ink-3">
                  能建的：
                  {preview.ready
                    .slice(0, 30)
                    .map((r) => `${r.code} ${r.name}`)
                    .join('、')}
                  {preview.ready.length > 30 && ` 等 ${preview.ready.length} 样`}
                </p>
              )}
            </section>
          )}

          {result && <ResultCard r={result} onRevert={setReverting} />}

          <ImportHistory query={history} empty="还没有导入过物料" row={(h) => <HistoryRow key={h.id} h={h} onRevert={setReverting} />} />
        </div>
      </div>
      <RevertDialog target={reverting} onClose={() => setReverting(null)} onDone={(r) => setResult((now) => (now?.id === r.id ? r : now))} />
    </>
  );
}

/** 《SKU 录入》表（模板、导出的都是）只有「SKU编码」和「商品条码」两列：用途是定好的，不用每次列出来让人看 */
const plainSkuCodes = (p: MaterialImportPreview) =>
  p.format === 'sku' && !p.needsCodeChoice && p.codeColumns.length === 2 && p.codeColumns.every((c) => c.suggested === 'code' || c.suggested === 'barcode');

/**
 * 编码列（店主 2026-12-10）：表里两列以上像编码时，列出每一列与前几行的值；一列当 SKU 编码（单选），其余的选记成原编码、条形码或不导。
 * 两列以上都像 SKU 编码的还没选时，上面不逐行核对、写入按钮不能点
 */
/**
 * choice：显示的用途——重新预览的时候先显示刚选的（点了马上看得到），预览回来以后照预览的（预览没成功就退回预览的那一份，与写入带的一样）
 */
function CodeColumns({ preview, choice, busy, onPick }: { preview: MaterialImportPreview; choice: MaterialCodeChoice | null; busy: boolean; onPick: (c: MaterialCodeChoice) => void }) {
  const c = choice;
  const roleOf = (index: number) => (!c ? null : c.code === index ? 'code' : c.oldCode === index ? 'oldCode' : c.barcode === index ? 'barcode' : null);
  // 选一列当 SKU 编码：它原来是原编码、条形码的，那一项空出来；其余的保持（没选过的按表头猜的用途带上）
  const asCode = (index: number) => {
    const guess = (role: 'oldCode' | 'barcode') => preview.codeColumns.find((x) => x.suggested === role && x.index !== index)?.index ?? null;
    const base = c ?? { code: index, oldCode: guess('oldCode'), barcode: guess('barcode') };
    onPick({ code: index, oldCode: base.oldCode === index ? null : base.oldCode, barcode: base.barcode === index ? null : base.barcode });
  };
  const setOther = (index: number, role: 'oldCode' | 'barcode' | 'none') => {
    if (!c) return;
    const next = { ...c, oldCode: c.oldCode === index ? null : c.oldCode, barcode: c.barcode === index ? null : c.barcode };
    if (role !== 'none') next[role] = index;
    onPick(next);
  };
  return (
    <div className={cn('space-y-2 rounded-lg border p-4', preview.needsCodeChoice ? 'border-yuzu/60 bg-yuzu-soft/40' : 'border-line bg-card')} data-testid="material-import-code-columns">
      <p className="text-[13px] font-bold text-ink">
        {preview.needsCodeChoice ? `表里有 ${preview.codeColumns.length} 列像编码，请选哪一列当 SKU 编码` : `表里有 ${preview.codeColumns.length} 列像编码，按下面的用途导入（可以改）`}
      </p>
      <p className="text-[12.5px] leading-relaxed text-ink-2">SKU 编码就是物品资料里的编码（最多 16 位）；其余的可以记成原编码（全部覆盖时把原编码的物料改成新编码）、条形码，或者不导。</p>
      <ul className="divide-y divide-line/70">
        {preview.codeColumns.map((col) => {
          const role = roleOf(col.index);
          return (
            <li key={col.index} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2" data-testid={`material-import-code-column-${col.index}`}>
              <label className="tap relative flex min-h-9 cursor-pointer items-center gap-2 text-[13px] font-bold">
                <input
                  type="radio"
                  name="material-import-code"
                  className="size-4 accent-pine"
                  checked={role === 'code'}
                  disabled={busy}
                  onChange={() => asCode(col.index)}
                  data-testid={`material-import-code-pick-${col.index}`}
                />
                {col.header}
              </label>
              <span className="num min-w-0 flex-1 truncate text-[12.5px] text-ink-3">{col.samples.length ? `如 ${col.samples.join('、')}` : '前几行都空着'}</span>
              {role === 'code' ? (
                <Badge tone="pine">{MATERIAL_CODE_ROLE_LABELS.code}</Badge>
              ) : c ? (
                <Select
                  aria-label={`${col.header} 记成`}
                  fullWidth={false}
                  className="h-8 w-[120px] text-[12.5px]"
                  value={role ?? 'none'}
                  disabled={busy}
                  onChange={(e) => setOther(col.index, e.target.value as 'oldCode' | 'barcode' | 'none')}
                  data-testid={`material-import-code-role-${col.index}`}
                >
                  <option value="oldCode">记成{MATERIAL_CODE_ROLE_LABELS.oldCode}</option>
                  <option value="barcode">记成{MATERIAL_CODE_ROLE_LABELS.barcode}</option>
                  <option value="none">不导</option>
                </Select>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function IssueList({ title, tone, items, testId }: { title: string; tone: 'clay' | 'lake'; items: MaterialImportIssue[]; testId: string }) {
  return (
    <div className={tone === 'clay' ? 'rounded-lg border border-clay/40 bg-clay-soft/30' : 'rounded-lg border border-line bg-card'} data-testid={testId}>
      <p className="border-b border-line/70 px-4 py-2 text-[12.5px] font-bold text-ink-2">{title}</p>
      <ul className="max-h-72 divide-y divide-line/70 overflow-y-auto text-[13px]">
        {items.map((i) => (
          <li key={`${i.row}-${i.message}`} className="px-4 py-2">
            <span className="num font-bold">第 {i.row} 行</span>
            {i.code ? <span className="num ml-2 text-ink-3">{i.code}</span> : i.name && <span className="ml-2 font-semibold">{i.name}</span>}
            <span className="ml-2">{i.message}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ResultCard({ r, onRevert }: { r: MaterialImportResult; onRevert: (h: MaterialImportResult) => void }) {
  return (
    <section className="space-y-3 rounded-lg border border-pine/40 bg-card p-4 shadow-card" data-testid="material-import-result">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 text-[14px] font-bold">
          {r.fileName}：{resultTitle(r)}
          {r.skipped.length > 0 && `，跳过 ${r.skipped.length} 行`}
          {r.failed.length > 0 && `，失败 ${r.failed.length} 行`}
        </p>
        <RevertAction h={r} onRevert={onRevert} />
      </div>
      <RevertResult h={r} />
      {r.deactivated.length > 0 && (
        <NameList
          title={`${r.revert ? '退回以前停用的物料' : '停用的物料'}（${r.deactivatedCount} 样）`}
          items={r.deactivated.map((d) => `${d.code} ${d.name}`)}
          testId="material-import-result-deactivated"
        />
      )}
      {r.numbered.length > 0 && <NameList title={`系统编的 SKU 编码（${r.numberedCount} 样）`} items={r.numbered.map(numberedLabel)} testId="material-import-result-numbered" />}
      {r.quoteCount > 0 && (
        <p className="text-[13px] text-ink-2" data-testid="material-import-result-quotes">
          报价 {r.quoteCount} 条建成{r.quoteSubmitted ? '待审核：有「采购规则」权限的同事审核上架以后，采购商城里就看得到' : '草稿：到「SKU 维护 → 供应商报价」里提交审核，上架以后采购商城里才看得到'}
        </p>
      )}
      {r.quoteLost.length > 0 && <IssueList title="没建成的报价" tone="clay" items={r.quoteLost} testId="material-import-result-quote-lost" />}
      {r.warnings.length > 0 && <IssueList title="提醒" tone="lake" items={r.warnings} testId="material-import-result-warnings" />}
      {r.failed.length > 0 && <IssueList title="失败的行" tone="clay" items={r.failed} testId="material-import-result-failed" />}
      {r.skipped.length > 0 && <IssueList title="跳过的行（已存在或表内重复）" tone="lake" items={r.skipped} testId="material-import-result-skipped" />}
    </section>
  );
}

function HistoryRow({ h, onRevert }: { h: MaterialImportResult; onRevert: (h: MaterialImportResult) => void }) {
  const [open, setOpen] = useState(false);
  const details = h.skipped.length + h.failed.length + h.deactivated.length + h.numbered.length > 0 || h.revert !== null;
  return (
    <li className="px-4 py-2.5 text-[13px]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-semibold">{h.fileName}</span>
        <span className="text-ink-3">
          {h.rowCount} 行 · {resultTitle(h)}
          {h.skipped.length > 0 && ` · 跳过 ${h.skipped.length}`}
          {h.failed.length > 0 && ` · 失败 ${h.failed.length}`} · {h.createdByName} · {formatDateTime(h.createdAt)}
        </span>
        <span className="flex-1" />
        <RevertAction h={h} onRevert={onRevert} />
        {details && (
          <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)}>
            {open ? '收起' : '看明细'}
          </Button>
        )}
      </div>
      {open && (
        <div className="mt-2 space-y-2">
          <RevertResult h={h} />
          {h.numbered.length > 0 && (
            <NameList
              title={`系统编的 SKU 编码（${h.numberedCount} 样${h.numberedCount > h.numbered.length ? `，这里列前 ${h.numbered.length} 样` : ''}）`}
              items={h.numbered.map(numberedLabel)}
              testId={`material-import-history-numbered-${h.id}`}
            />
          )}
          {h.failed.length > 0 && <IssueList title="失败的行" tone="clay" items={h.failed} testId={`material-import-history-failed-${h.id}`} />}
          {h.skipped.length > 0 && <IssueList title="跳过的行（已存在或表内重复）" tone="lake" items={h.skipped} testId={`material-import-history-skipped-${h.id}`} />}
          {h.deactivated.length > 0 && (
            <NameList
              title={`${h.revert ? '退回以前停用的物料' : '停用的物料'}（${h.deactivatedCount} 样${h.deactivatedCount > h.deactivated.length ? `，这里列前 ${h.deactivated.length} 样` : ''}）`}
              items={h.deactivated.map((d) => `${d.code} ${d.name}`)}
              testId={`material-import-history-deactivated-${h.id}`}
            />
          )}
        </div>
      )}
    </li>
  );
}

/** 系统编的号：照表里的行号找得到 */
const numberedLabel = (x: { row: number; code: string; name: string }) => `第 ${x.row} 行 ${x.code} ${x.name}`;

/** 一句话：建了、更新了、停用了几样，一并建了几条报价 */
function resultTitle(r: MaterialImportResult) {
  const quotes = (r.imageCount > 0 ? `，加了 ${r.imageCount} 张商品图（${r.imageMaterials} 样）` : '') + (r.quoteCount > 0 ? `，报价 ${r.quoteCount} 条` : '');
  if (r.mode === 'append') return (r.updatedCount > 0 ? `建了 ${r.createdCount} 样，覆盖原编号的 ${r.updatedCount} 样` : `建了 ${r.createdCount} 样`) + quotes;
  const renamed = r.renamedCount > 0 ? `（其中改编码 ${r.renamedCount}）` : '';
  const again = r.repeatNo > 0 ? `（同一个文件第 ${r.repeatNo + 1} 次写）` : '';
  if (r.mode === 'update') return `按表更新${again}：建了 ${r.createdCount} 样、改了 ${r.updatedCount} 样${renamed}${quotes}`;
  return `全部覆盖${again}：建了 ${r.createdCount} 样、更新 ${r.updatedCount} 样${renamed}、停用 ${r.deactivatedCount} 样${quotes}`;
}

/** 有问题的行认哪一样：有编码写编码，编码空着（新编号还没定）的写表里的名称 */
const issueLabel = (f: MaterialImportIssue) => f.code || f.name || '（编码、名称都空着）';

/** 写入按钮为什么点不了（店主 2026-12-11 截图：按钮灰着、原因在页面下面看不到）：写在按钮下面 */
function blockedReason(p: MaterialImportPreview, s: { workCount: number; confirmed: boolean; repeatConfirmed: boolean; dedupeConfirmed: boolean; pending: boolean; undecided: number }): string | null {
  if (s.pending) return '上一次导入结果待确认，请先在页面上方查回、重新提交或作废';
  if (p.needsCodeChoice) return '表里有几列像编码，先在下面选哪一列当 SKU 编码';
  const dup = p.duplicateOf;
  if (!dup || p.mode !== 'append') {
    if (s.undecided > 0) return `有 ${s.undecided} 行和已有的同名，先在下面选是不是同一样`;
    if (p.sameNames.some((x) => !x.decided)) return '同名的选好了，还没照选的核对：点「预览」再核对一次';
  }
  if (s.workCount === 0) {
    if (p.unchanged > 0 && !p.failed.length) return `表里 ${p.unchanged} 行和现在的资料一样，没有要改的`;
    return `没有要写的行（都已存在${p.unchanged > 0 ? '、没改过' : ''}或都有问题），请看下面的明细${p.mode === 'append' && p.skipped.length > 0 ? '；要改已有的物料，导入方式选「按表更新」' : ''}；也可以「取消导入」`;
  }
  const images = p.pictures.reduce((n, x) => n + x.paths.length, 0);
  if (images > MATERIAL_IMPORT_MAX_IMAGES) return `表里有 ${images} 张图，一次最多导 ${MATERIAL_IMPORT_MAX_IMAGES} 张，请分几份导`;
  if (dup && p.mode === 'append') return `这个文件在 ${formatDateTime(dup.createdAt)} 由 ${dup.createdByName} 追加导入过，同一个文件追加只写一次（改好表另存一份可以再导，或选「按表更新」）`;
  if (dup && !s.repeatConfirmed) return `这个文件在 ${formatDateTime(dup.createdAt)} 由 ${dup.createdByName} ${MATERIAL_IMPORT_MODE_LABELS[dup.mode]}导入过：要再写一次，勾下面「再按这份表写一次」`;
  if (p.duplicateGroups.length > 0 && !s.dedupeConfirmed) return `表里有 ${p.duplicateGroups.length} 项重复：先核对上面的重复提醒并勾「重复项每组只导入一项」，或「取消导入」改好表再导`;
  if (p.mode === 'replace' && !s.confirmed) return '全部覆盖会停用表里没有的物料：先勾下面的确认';
  return null;
}

/** 写入按钮：有问题的行不写时写「只导入没问题的 N 行」（店主 2026-12-11），表内重复去重时写明「重复项只导入一项」 */
function applyLabel(p: MaterialImportPreview | null, workCount: number, workRows: number, images: number) {
  if (!p || workCount === 0) return '写入';
  const quotes = [images > 0 && `图 ${images} 张`, p.quotes.length > 0 && `报价 ${p.quotes.length} 条`].filter(Boolean).join('、');
  let what: string;
  if (p.mode === 'replace') what = `全部覆盖（建 ${p.ready.length}、更新 ${p.updates.length}、停用 ${p.deactivate.length}${quotes ? `、${quotes}` : ''}）`;
  else {
    const parts = [
      p.ready.length > 0 && `建 ${p.ready.length} 样物料`,
      p.updates.length > 0 && (p.mode === 'update' ? `改 ${p.updates.length} 样` : `覆盖原编号的 ${p.updates.length} 样`),
      quotes,
    ].filter(Boolean);
    what = parts.join('、');
  }
  const flat = what.replace(/^全部覆盖（(.*)）$/, '全部覆盖：$1');
  const hasDup = p.duplicateGroups.length > 0;
  if (p.failed.length > 0) return `只导入没问题的 ${workRows} 行（${hasDup ? `重复项只导入一项，${flat}` : flat}）`;
  return hasDup ? `重复项只导入一项（${flat}）` : what;
}

/** 一并建的报价（ES28）：哪一行、哪样物品、哪一家、未税单价与税率；物品已有的写明 */
function QuoteList({ quotes }: { quotes: MaterialImportPreview['quotes'] }) {
  return (
    <div className="rounded-lg border border-line bg-card" data-testid="material-import-quotes">
      <p className="border-b border-line/70 px-4 py-2 text-[12.5px] font-bold text-ink-2">一并建的报价（{quotes.length} 条，报价按物品的采购单位）</p>
      <ul className="max-h-72 divide-y divide-line/70 overflow-y-auto text-[13px]">
        {quotes.slice(0, 300).map((q) => (
          <li key={q.skuCode} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-4 py-2">
            <span className="num font-bold">第 {q.row} 行</span>
            <span className="num text-ink-3">{q.code}</span>
            <span className="min-w-0 font-semibold">{q.materialName}</span>
            {q.existingMaterial && <Badge tone="neutral">物品已有</Badge>}
            <span className="text-ink-3">→ {q.supplierName}</span>
            <span className="num">
              {formatYuan(q.priceCents)}（未税，税率 {q.taxRateBp / 100}%）
            </span>
          </li>
        ))}
      </ul>
      {quotes.length > 300 && <p className="px-4 py-2 text-[12.5px] text-ink-3">等 {quotes.length} 条</p>}
    </div>
  );
}

/** 按表更新：每一样改了哪几项、从什么改成什么 */
function ChangeList({ updates }: { updates: MaterialImportPreview['updates'] }) {
  return (
    <div className="rounded-lg border border-line bg-card" data-testid="material-import-changes">
      <p className="border-b border-line/70 px-4 py-2 text-[12.5px] font-bold text-ink-2">要改的物料（{updates.length} 样）</p>
      <ul className="max-h-96 divide-y divide-line/70 overflow-y-auto text-[13px]">
        {updates.slice(0, 300).map((u) => (
          <li key={u.row} className="px-4 py-2">
            <span className="num font-bold">第 {u.row} 行</span>
            <span className="num ml-2 text-ink-3">{u.from ?? u.code}</span>
            <span className="ml-2 font-semibold">{u.name}</span>
            <span className="ml-2 text-ink-2">{u.changes?.join('；')}</span>
          </li>
        ))}
      </ul>
      {updates.length > 300 && <p className="px-4 py-2 text-[12.5px] text-ink-3">等 {updates.length} 样</p>}
    </div>
  );
}

function NameList({ title, items, testId }: { title: string; items: string[]; testId: string }) {
  return (
    <div className="rounded-lg border border-line bg-card" data-testid={testId}>
      <p className="border-b border-line/70 px-4 py-2 text-[12.5px] font-bold text-ink-2">{title}</p>
      <p className="max-h-48 overflow-y-auto px-4 py-2 text-[13px] leading-relaxed text-ink-2">
        {items.slice(0, 300).join('、')}
        {items.length > 300 && ` 等 ${items.length} 样`}
      </p>
    </div>
  );
}
