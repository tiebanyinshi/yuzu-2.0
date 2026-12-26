// 旧货入库、旧货出库（店主 2026-12-24、2026-12-26「进货领用都录」，docs/OLD_STOCK.md）：给库管的临时入口，正式营业那天在「ERP 设置」里一起关掉。
// 导入表格或逐样录。入库：系统里有的加数量，没有的自动新建；出库：从总仓减、进领用部门的小仓。
// 有问题的行留着改，不挡别的先录。确认就生效，不记货款。
// 提交带操作编号（old_stock / old_stock_out）：没收到回答时记在本机，页面上方查回、按原内容重新提交或作废（AGENTS.md）。
import { useCallback, useMemo, useRef, useState } from 'react';
import { Link, Navigate } from 'react-router';
import { ArrowRight, CircleCheck, Plus } from 'lucide-react';
import {
  OLD_STOCK_COL_LABELS,
  OLD_STOCK_COLS,
  OLD_STOCK_MAX_ROWS,
  OLD_STOCK_MUST,
  OLD_STOCK_TEMPLATE_FILES,
  type OldStockContext,
  type OldStockResult,
  type OldStockTable,
  type OldStockWay,
} from '@shared/old-stock';
import { formatQty } from '@shared/quantity';
import { api, ApiError, errorMessage, UncertainError } from '../../../lib/api';
import { sendErpOp, useErpPending } from '../../../lib/erpPending';
import { loadTableFile, type LoadedTable } from '../../../lib/import-file';
import { useCan, useSession } from '../../../lib/session';
import { storeToday } from '../../../lib/storeTime';
import { uuid } from '../../../lib/utils';
import { PageHeader } from '../../../components/AppShell';
import { ErpPendingPanel } from '../../../components/ErpPendingPanel';
import { Dialog } from '../../../components/Overlay';
import { useToast } from '../../../components/Toast';
import { Badge, Button, Field, Input, Notice, Segmented, Select, Skeleton } from '../../../components/ui';
import { useMaterialCategories } from '../categories/useCategories';
import { BackTitle, DialogActions } from '../formParts';
import { fileBody, ImportFilePicker, SheetLink } from '../importParts';
import { useDepartments, useInvalidateInventory, useMaterials } from '../queries';
import { FormulaErrors } from '../FormulaErrors';
import { sumBroken, unlessBroken } from './formulas';
import { Columns, Made } from './OldStockParts';
import { OldStockRow, ROW_GRID, type RowActions, type RowShared } from './OldStockRow';
import { blankRow, isBlankRow, judgeAll, makeJudge, makeMatcher, rowsFromSheet, sameWriting, toInput, toOutInput, type ColumnMap, type JudgedRow, type OldRow } from './rows';
import { OLD_STOCK_API, useOldStockContext } from './useOldStock';

type Entry = 'sheet' | 'hand';
type View = 'all' | 'stuck' | 'ready';
/** 一次画出来的行数：几百行一起画，打字会卡 */
const PAGE = 100;
const UNITS = ['个', '条', '双', '包', '瓶', '盒', '套', '只', '片', '卷', '桶', '袋', '支', '把', '斤', '公斤'];
const NO_CONTEXT: OldStockContext = { on: true, recorded: [], issued: [], aliases: [] };

/** 入库、出库说法不一样的地方 */
const WORDS = {
  in: {
    op: 'old_stock',
    url: OLD_STOCK_API,
    path: '/inventory/old-stock',
    title: '旧货入库',
    verb: '入库',
    subtitle: '以前进的货录进系统，不用先建档；已经领走的，再到「旧货出库」录',
    file: '选择进货登记表',
    sheet: '用现在的进货登记表就行，要有名称、单位、数量三列；日期、单价、规格、小类、存放位置有就带上。',
    hand: '名称、单位、数量必填。系统里已有的，输入名称会自动对上；没有的自动新建。',
    list: '同一样写了几行的都录，数量加在一起',
    cols: ['名称', '规格（选填）', '单位', '数量', '单价（选填）', '存放位置（选填）'],
    confirm: '确认后马上变成系统库存，不会记成欠供应商的钱。单价只带给系统里还没有参考价的。',
    done: '系统库存已经更新，部门可以领用',
  },
  out: {
    op: 'old_stock_out',
    url: `${OLD_STOCK_API}/out`,
    path: '/inventory/old-stock/out',
    title: '旧货出库',
    verb: '出库',
    subtitle: '以前各部门领走的，从总仓减掉、记到那个部门的小仓；先录完进货再录这个',
    file: '选择出库单',
    sheet: '用现在的出库单就行，要有名称、单位、实发数量三列；一张表有几个部门、几天的，加上「部门」「日期」两列。',
    hand: '名称、单位、数量必填，只能出系统里有的。',
    list: '按实发数量从总仓减；蔬菜、肉这类食材领走就算用掉',
    cols: ['名称', '规格（选填）', '单位', '实发数量', '领用部门'],
    confirm: '确认后马上从总仓减掉、记到部门小仓，部门不用再签收。',
    done: '总仓和部门小仓都已经更新',
  },
} as const satisfies Record<OldStockWay, unknown>;

export function OldStockPage({ way: dir }: { way: OldStockWay }) {
  const w = WORDS[dir];
  const can = useCan();
  const allowed = can('inventory.operate');
  const session = useSession();
  const toast = useToast();
  const invalidate = useInvalidateInventory();
  const context = useOldStockContext(allowed);
  const materials = useMaterials(true, allowed);
  const categories = useMaterialCategories(allowed);
  const departments = useDepartments(false, allowed);
  const pending = useErpPending([w.op]);
  const today = storeToday();

  const [way, setWay] = useState<Entry>('sheet');
  /** 整张的：没写日期、没写部门的行按这个 */
  const [date, setDate] = useState(today);
  const [deptId, setDeptId] = useState<number | null>(null);
  const [file, setFile] = useState<LoadedTable | null>(null);
  const [table, setTable] = useState<OldStockTable | null>(null);
  const [sheetAt, setSheetAt] = useState(0);
  const [map, setMap] = useState<ColumnMap | null>(null);
  const [mapping, setMapping] = useState(false);
  const [rows, setRows] = useState<OldRow[]>([]);
  const [view, setView] = useState<View>('all');
  const [limit, setLimit] = useState(PAGE);
  const [tried, setTried] = useState(false);
  const [reading, setReading] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<OldStockResult | null>(null);
  /** 换过文件以后，晚回来的读表结果不要 */
  const selection = useRef(0);
  /** 没收到回答的那一次发的是哪几行：查到已经入库就从页面上去掉 */
  const sent = useRef<{ key: string; rows: Set<number> } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const cats = useMemo(() => categories.data?.rows ?? [], [categories.data]);
  const depts = useMemo(() => departments.data ?? [], [departments.data]);
  const matcher = useMemo(() => makeMatcher(materials.data ?? [], cats, context.data ?? NO_CONTEXT), [materials.data, cats, context.data]);
  const judge = useMemo(
    () => makeJudge(matcher, { way: dir, context: context.data ?? NO_CONTEXT, today, departments: depts, departmentId: deptId }),
    [matcher, dir, context.data, today, depts, deptId],
  );
  const judged = useMemo(() => judgeAll(rows, judge, dir), [rows, judge, dir]);
  const byKey = useMemo(() => new Map(judged.map((j) => [j.row.key, j])), [judged]);
  const ready = judged.filter((j) => j.ready).slice(0, OLD_STOCK_MAX_ROWS);
  const things = (list: readonly JudgedRow[]) => new Set(list.map((j) => j.judged.material?.id ?? `${j.sameAs?.key ?? j.row.key}`)).size;
  const fresh = things(ready.filter((j) => !j.judged.material));
  const stuck = judged.length - judged.filter((j) => j.ready).length;
  const noQty = judged.filter((j) => j.judged.issue?.kind === 'qty' && (!j.row.qty.trim() || j.judged.qtyMilli === 0));
  const again = judged.filter((j) => j.judged.issue?.kind === 'again');
  const broken = useMemo(() => (way === 'sheet' && table && map ? sumBroken(judged, table.sheets[sheetAt]!.header, map) : []), [way, table, map, judged, sheetAt]);
  /** 整列都坏了还能按整张选一个的 */
  const wholeSheet = (['date', 'dept'] as const).filter((c) => broken.some((b) => b.col === c)).map((c) => OLD_STOCK_COL_LABELS[c]);

  const actions = useMemo<RowActions>(
    () => ({
      patch: (key, p) =>
        setRows((rs) => {
          const from = rs.find((r) => r.key === key);
          if (!from) return rs;
          // 选了哪一样、小类、算不算用掉：表里写法一样的一起改；认不出的部门名，写法一样的一起改
          const together = (r: OldRow) =>
            r.key === key ||
            ((p.pick !== undefined || p.categoryId !== undefined || p.used !== undefined) && sameWriting(r, from)) ||
            // 公式坏了的部门都写着 #REF!，不是同一个部门
            (p.dept !== undefined && from.dept === null && !!unlessBroken(from.deptText) && r.dept === null && r.deptText === from.deptText);
          return rs.map((r) => {
            if (!together(r)) return r;
            const next: OldRow = { ...r, ...p, rejected: null };
            // 改了名称、规格就重新对一遍；单位自己填过的不动
            if (p.name !== undefined || p.spec !== undefined) Object.assign(next, { pick: null, again: false, used: undefined });
            // 换了部门、日期，「是另一次」要重新认
            if (p.dept !== undefined || p.date !== undefined) next.again = false;
            if (p.unit !== undefined) next.autoUnit = false;
            else if ((p.name !== undefined || p.pick !== undefined) && (next.autoUnit || !unlessBroken(next.unit))) {
              const unit = judge(next).material?.inventoryUnit;
              next.unit = unit ?? '';
              next.autoUnit = !!unit;
            }
            return next;
          });
        }),
      remove: (key) => setRows((rs) => rs.filter((r) => r.key !== key)),
    }),
    [judge],
  );
  const shared = useMemo<RowShared>(() => ({ way: dir, today, materials: materials.data ?? [], categories: cats, departments: depts, actions }), [dir, today, materials.data, cats, depts, actions]);
  const show = useCallback(
    (r: OldRow) => way === 'sheet' || tried || (!!r.name.trim() && !!r.qty.trim()) || byKey.get(r.key)?.judged.issue?.kind === 'near' || typeof r.pick === 'number',
    [way, tried, byKey],
  );

  if (!allowed) return <Navigate to="/inventory" replace />;

  const loadSheet = (t: OldStockTable, at: number, m?: ColumnMap) => {
    const sheet = t.sheets[at]!;
    const next = m ?? sheet.guess;
    setSheetAt(at);
    setMap(next);
    setMapping((open) => open || OLD_STOCK_MUST.some((c) => next[c] === null));
    setRows(OLD_STOCK_MUST.some((c) => next[c] === null) ? [] : rowsFromSheet(sheet, next, { way: dir, today, departments: depts }));
    setView('all');
    setLimit(PAGE);
    setTried(false);
  };
  const choose = async (f: File | undefined) => {
    if (!f) return;
    const ticket = ++selection.current;
    setError(null);
    setMade(null);
    setReading(true);
    try {
      const loaded = await loadTableFile(f);
      const t = await api.post<OldStockTable>(`${OLD_STOCK_API}/read?way=${dir}`, fileBody(loaded));
      if (selection.current !== ticket) return;
      setFile(loaded);
      setTable(t);
      setMapping(false);
      // 有几张表的先看行数最多、列认得最全的那张
      const score = (i: number) => OLD_STOCK_MUST.filter((c) => t.sheets[i]!.guess[c] !== null).length * 10_000 + t.sheets[i]!.rows.length;
      loadSheet(t, t.sheets.map((_, i) => i).sort((a, b) => score(b) - score(a))[0]!);
    } catch (e) {
      if (selection.current === ticket) setError(errorMessage(e));
    } finally {
      if (selection.current === ticket) setReading(false);
    }
  };
  const swap = (to: Entry) => {
    if (to === way) return;
    setWay(to);
    setMade(null);
    setTried(false);
    setView('all');
    if (to === 'hand' && !rows.length) setRows([1, 2, 3].map((no) => blankRow(no)));
    if (to === 'sheet') setRows((rs) => rs.filter((r) => !isBlankRow(r)));
  };
  const addRow = () => {
    setView('all');
    setLimit((n) => Math.max(n, rows.length + 1));
    setRows((rs) => [...rs, blankRow(Math.max(0, ...rs.map((r) => r.no)) + 1)]);
    requestAnimationFrame(() => list.current?.querySelector<HTMLInputElement>('li:last-child input')?.focus());
  };
  const keysOf = (which: readonly JudgedRow[]) => new Set(which.map((j) => j.row.key));
  const drop = (which: readonly JudgedRow[]) => {
    const keys = keysOf(which);
    setRows((rs) => rs.filter((r) => !keys.has(r.key)));
  };
  const keepAll = () => {
    const keys = keysOf(again);
    setRows((rs) => rs.map((r) => (keys.has(r.key) ? { ...r, again: true } : r)));
  };
  const ask = () => {
    setTried(true);
    if (ready.length === 0) {
      requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[data-stuck] input')?.focus());
      return;
    }
    setError(null);
    setAsking(true);
  };
  /** 录好了：录掉的几行去掉，没好的留着 */
  const settle = async (r: OldStockResult, keys: ReadonlySet<number>) => {
    setRows((rs) => rs.filter((x) => !keys.has(x.key)));
    setMade(r);
    setTried(false);
    setView('all');
    scroller.current?.scrollTo({ top: 0 });
    await invalidate();
  };
  const submit = async () => {
    const rowsNow = ready;
    const key = uuid();
    const keys = keysOf(rowsNow);
    setBusy(true);
    setError(null);
    sent.current = { key, rows: keys };
    try {
      const r = await sendErpOp<OldStockResult>({
        key,
        type: w.op,
        url: w.url,
        body: {
          clientKey: key,
          fileName: way === 'sheet' ? (file?.fileName ?? '').slice(0, 120) : '',
          date,
          ...(dir === 'in' ? { rows: rowsNow.map(toInput) } : { departmentId: deptId, rows: rowsNow.map(toOutInput) }),
        },
        summary: `${w.title} · ${rowsNow.length} 行${file && way === 'sheet' ? ` · ${file.fileName}` : ''}`,
        staffName: session.staff.displayName,
        staffId: session.staff.id,
        timeoutMs: 60_000,
      });
      setAsking(false);
      await settle(r, keys);
      toast({ tone: 'success', title: `已${w.verb} ${r.import.rowCount} 行`, body: w.done });
    } catch (e) {
      if (e instanceof UncertainError) {
        setAsking(false);
        scroller.current?.scrollTo({ top: 0 });
        toast({ tone: 'info', title: `${w.verb}结果待确认`, body: '没收到服务器的回答，已记在本机。请先在页面上方查回，不要重新录一遍。' });
      } else {
        const bad = e instanceof ApiError && Array.isArray(e.details?.rows) ? (e.details.rows as { row: number; message: string }[]) : null;
        if (bad) {
          // 填好以后别人改过：把服务端说的写在那几行上，照现在的重新核对
          const said = new Map(bad.map((x) => [x.row, x.message]));
          setRows((rs) => rs.map((x) => (keys.has(x.key) && said.has(x.no) ? { ...x, rejected: said.get(x.no)! } : x)));
          setAsking(false);
          setView('stuck');
          toast({ tone: 'error', title: `有 ${bad.length} 行要再看一下，这次没有${w.verb}`, body: '原因写在那几行下面' });
          await invalidate();
        } else setError(errorMessage(e));
      }
    } finally {
      setBusy(false);
    }
  };
  const found = async (id: number) => {
    const keys = sent.current?.rows ?? new Set<number>();
    sent.current = null;
    // 先去掉再取结果：取的这一会儿页面已经解锁，留着就能再点一次
    setRows((rs) => rs.filter((x) => !keys.has(x.key)));
    try {
      await settle(await api.get<OldStockResult>(`${OLD_STOCK_API}/${id}`), keys);
    } catch {
      await invalidate();
    }
  };

  const sheet = table?.sheets[sheetAt];
  const shown = rows.filter((r) => {
    const j = byKey.get(r.key);
    return view === 'all' || (view === 'ready' ? !!j?.ready : !!j && !j.ready);
  });
  const loading = context.isPending || materials.isPending || categories.isPending || departments.isPending;
  const failed = context.error ?? materials.error ?? categories.error ?? departments.error;
  const off = context.data?.on === false;
  const other = WORDS[dir === 'in' ? 'out' : 'in'];
  /** 确认窗里名称后面的一句：这一行记在哪天、去哪里 */
  const describe = (row: OldRow, j: JudgedRow['judged']) => {
    const day = row.date || date;
    if (dir === 'out') return `${day} · ${j.dept!.name}${j.used ? ' · 算用掉' : '小仓'}`;
    if (j.material) return `${day} · 已有 ${j.material.code}`;
    return `${day} · 新物品 · ${j.category ? `${j.category.code} ${j.category.name}` : '先给临时编号'}`;
  };
  return (
    <>
      <PageHeader
        dateMode="calendar"
        title={
          <BackTitle
            to="/inventory"
            back="返回库存"
            title={
              <span className="flex items-center gap-2.5">
                {w.title}
                <Badge tone="yuzu">临时入口</Badge>
              </span>
            }
          />
        }
        subtitle={w.subtitle}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SheetLink href={`${OLD_STOCK_API}/template?way=${dir}`} download={OLD_STOCK_TEMPLATE_FILES[dir]} label="下载空白表格" testId="old-template" />
            <Link
              to={other.path}
              className="tap relative flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
              data-testid="old-other"
            >
              去录{other.title}
              <ArrowRight className="size-4" />
            </Link>
          </div>
        }
      />
      <div ref={scroller} className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1180px] space-y-4 px-4 py-5 md:px-7" data-testid="old-stock">
          <ErpPendingPanel types={[w.op]} className="space-y-2" onFound={(_op, ref) => void found(ref.refId)} />
          {failed ? (
            <Notice tone="error" title={errorMessage(failed)}>
              <Button size="sm" className="mt-2" onClick={() => void Promise.all([context.refetch(), materials.refetch(), categories.refetch(), departments.refetch()])}>
                再试一次
              </Button>
            </Notice>
          ) : off ? (
            <Notice tone="warning" title="旧货入库、旧货出库已经关掉" data-testid="old-off">
              已经录好的库存都在。新到的货请在「库存」里走收货入库，部门领货走领料。
            </Notice>
          ) : loading ? (
            <Skeleton className="h-40" />
          ) : (
            <>
              <section className="space-y-3 rounded-lg border border-line bg-card p-5 shadow-card">
                <div className="flex flex-wrap items-center gap-3">
                  <Segmented
                    ariaLabel="录入方式"
                    value={way}
                    onChange={swap}
                    options={[
                      { value: 'sheet', label: '导入表格' },
                      { value: 'hand', label: '逐样录入' },
                    ]}
                  />
                  <span className="min-w-0 flex-1 basis-56 text-[12.5px] text-ink-3">{way === 'sheet' ? w.sheet : w.hand}</span>
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Field label={`没写日期的，按哪天${w.verb}`} htmlFor="old-date">
                    <Input id="old-date" type="date" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} />
                  </Field>
                  {dir === 'out' && (
                    <Field label="没写部门的，出给哪个部门" htmlFor="old-dept">
                      <Select id="old-dept" value={deptId ?? ''} onChange={(e) => setDeptId(e.target.value === '' ? null : Number(e.target.value))} className="h-11">
                        <option value="">请选</option>
                        {depts.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  )}
                </div>
                {way === 'sheet' && (
                  <ImportFilePicker
                    file={file}
                    busy={reading ? 'preview' : busy ? 'apply' : null}
                    onPick={choose}
                    label={w.file}
                    nameClassName="min-w-0 font-semibold break-all"
                    testId="old-file"
                    repick
                  />
                )}
                {reading && <p className="text-[12.5px] text-ink-3">正在读表格…</p>}
                {way === 'sheet' && table && sheet && map && (
                  <div className="space-y-3" data-testid="old-map">
                    {table.sheets.length > 1 && (
                      <Segmented
                        ariaLabel="哪一张工作表"
                        value={String(sheetAt)}
                        onChange={(v) => loadSheet(table, Number(v))}
                        options={table.sheets.map((s, i) => ({ value: String(i), label: `${s.name}（${s.rows.length} 行）` }))}
                      />
                    )}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12.5px]">
                      <span className="min-w-0 text-ink-3">
                        认出的列：
                        {OLD_STOCK_COLS[dir]
                          .filter((c) => map[c] !== null)
                          .map((c) => (sheet.header[map[c]!] === OLD_STOCK_COL_LABELS[c] ? OLD_STOCK_COL_LABELS[c] : `${OLD_STOCK_COL_LABELS[c]}（${sheet.header[map[c]!]}）`))
                          .join('、') || '没有'}
                      </span>
                      <button type="button" className="tap relative font-semibold text-pine hover:underline" aria-expanded={mapping} onClick={() => setMapping((v) => !v)} data-testid="old-map-toggle">
                        {mapping ? '收起' : '不对，改列'}
                      </button>
                    </div>
                    {mapping && <Columns way={dir} map={map} header={sheet.header} onChange={(m) => loadSheet(table, sheetAt, m)} />}
                  </div>
                )}
                {way === 'sheet' && map && !rows.length && !made && !reading && OLD_STOCK_MUST.every((c) => map[c] !== null) && (
                  <Notice tone="warning" title="这张表里还没有填物品，填好再选一次" data-testid="old-empty" />
                )}
                {error && !asking && <Notice tone="error" title={error} />}
              </section>

              {made && <Made way={dir} result={made} left={judged.length} />}

              <FormulaErrors items={broken} testId="old-formula-errors">
                没有原表的，直接在下面那几行改。
                {wholeSheet.length > 0 && `${wholeSheet.join('、')}要是整列都坏了，也可以点「不对，改列」选「没有这一列」，整张按上面选的算。`}
              </FormulaErrors>

              {rows.length > 0 && (
                // 上一次的结果没确认之前不让改：查到已经入库的那几行会整行去掉
                <fieldset disabled={pending.length > 0} className="rounded-lg border border-line bg-card shadow-card disabled:opacity-70" aria-label={`${w.title}明细`}>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3.5">
                    <h2 className="text-[14px] font-bold">明细</h2>
                    <span className="min-w-0 flex-1 basis-52 text-[12.5px] text-ink-3">
                      {judged.length} 行 · {w.list}
                    </span>
                    {stuck > 0 && (way === 'sheet' || tried) && (
                      <Segmented
                        ariaLabel="看哪些"
                        size="sm"
                        value={view}
                        onChange={(v) => {
                          setView(v);
                          setLimit(PAGE);
                        }}
                        options={[
                          { value: 'all', label: `全部 ${judged.length}` },
                          { value: 'stuck', label: `要改的 ${stuck}` },
                          { value: 'ready', label: `可以${w.verb} ${judged.length - stuck}` },
                        ]}
                      />
                    )}
                  </div>
                  {way === 'sheet' && (again.length > 1 || noQty.length > 1) && (
                    <div className="flex flex-wrap gap-2 px-5 pb-3.5">
                      {again.length > 1 && (
                        <>
                          <Button size="sm" onClick={() => drop(again)} data-testid="old-drop-again">
                            去掉之前录过的 {again.length} 行
                          </Button>
                          <Button size="sm" onClick={keepAll} data-testid="old-keep-again">
                            这 {again.length} 行都是另一批，照样录
                          </Button>
                        </>
                      )}
                      {noQty.length > 1 && (
                        <Button size="sm" onClick={() => drop(noQty)} data-testid="old-drop-empty">
                          去掉没有数量的 {noQty.length} 行
                        </Button>
                      )}
                    </div>
                  )}
                  <div className={`hidden gap-x-3 border-y border-line bg-paper-2 px-5 py-2 text-[12px] font-semibold text-ink-3 md:grid ${ROW_GRID[dir]}`}>
                    {w.cols.map((c) => (
                      <span key={c} className={/数量|单价/.test(c) ? 'text-right' : undefined}>
                        {c}
                      </span>
                    ))}
                    <span />
                  </div>
                  <ul ref={list} className="border-t border-line md:border-t-0">
                    {shown.slice(0, limit).map((r) => {
                      const j = byKey.get(r.key);
                      return <OldStockRow key={r.key} row={r} judged={j?.judged ?? null} sameNo={j?.sameAs?.no ?? 0} show={!!j && show(r)} shared={shared} />;
                    })}
                  </ul>
                  <div className="flex flex-wrap items-center gap-3 border-t border-line px-5 py-3">
                    <Button size="sm" icon={<Plus className="size-4" />} onClick={addRow} data-testid="old-add">
                      加一行
                    </Button>
                    {shown.length > limit && (
                      <Button size="sm" onClick={() => setLimit((n) => n + PAGE)} data-testid="old-more">
                        再看 {Math.min(PAGE, shown.length - limit)} 行（还有 {shown.length - limit} 行）
                      </Button>
                    )}
                  </div>
                </fieldset>
              )}
              <datalist id="old-units">
                {UNITS.map((u) => (
                  <option key={u} value={u} />
                ))}
              </datalist>
            </>
          )}
        </div>
      </div>
      {!off && !loading && !failed && rows.length > 0 && (
        <footer className="shrink-0 border-t border-line bg-card/95 px-5 py-3 backdrop-blur md:px-7">
          <div className="mx-auto flex w-full max-w-[1180px] flex-wrap items-center gap-x-5 gap-y-2.5">
            <div className="flex min-w-0 flex-1 basis-56 flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] font-semibold" aria-live="polite">
              {pending.length > 0 ? (
                <span className="text-clay">上一次{w.verb}的结果还没确认，请先在页面上方处理</span>
              ) : (
                <>
                  <span className="text-pine" data-testid="old-ready">
                    可以{w.verb} {judged.length - stuck} 行{ready.length > 0 && `（${things(ready)} 样${fresh ? `，其中新物品 ${fresh} 样` : ''}）`}
                  </span>
                  {judged.length - stuck > OLD_STOCK_MAX_ROWS && <span className="text-ink-2">一次最多 {OLD_STOCK_MAX_ROWS} 行，分几次录</span>}
                  {stuck > 0 && (way === 'sheet' || tried) && (
                    <span className="text-clay">
                      {stuck} 行还要改，不影响其他的先{w.verb}
                    </span>
                  )}
                </>
              )}
            </div>
            <Button variant="primary" size="lg" icon={<CircleCheck className="size-[18px]" />} disabled={pending.length > 0 || reading} onClick={ask} data-testid="old-submit">
              确认{w.verb}
              {ready.length > 0 && ` ${ready.length} 行`}
            </Button>
          </div>
        </footer>
      )}
      <Dialog
        open={asking}
        onClose={() => !busy && setAsking(false)}
        title={`确认${w.verb} ${ready.length} 行？`}
        description={w.confirm}
        footer={<DialogActions onCancel={() => setAsking(false)} cancelLabel="再看看" cancelVariant="secondary" busy={busy} onConfirm={submit} confirmLabel={`确认${w.verb}`} testId="old-confirm" />}
      >
        <ul className="divide-y divide-line/70 text-[13.5px]">
          {ready.map(({ row, judged: j }) => (
            <li key={row.key} className="flex items-baseline gap-3 py-2">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <b>{j.material?.name ?? row.name}</b>
                <span className="ml-2 text-[12px] text-ink-3">{describe(row, j)}</span>
              </span>
              <span className="num shrink-0 font-bold whitespace-nowrap">
                {j.material && (dir === 'in' ? '+' : '−')}
                {formatQty(j.qtyMilli!)} {row.unit}
              </span>
            </li>
          ))}
        </ul>
        {error && <Notice tone="error" title={error} className="mt-3" />}
      </Dialog>
    </>
  );
}
