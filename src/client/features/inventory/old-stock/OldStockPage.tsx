// 旧货入库（店主 2026-12-24、2026-12-26，docs/OLD_STOCK.md）：给库管的临时入口，正式营业那天在「ERP 设置」里关掉。
// 导入表格或逐样录：系统里有的加数量，没有的自动新建；有问题的行留着改，不挡别的先入库。确认就生效，只记数量、不记货款。
// 提交带操作编号（old_stock）：没收到回答时记在本机，页面上方查回、按原内容重新提交或作废（AGENTS.md）。
import { useCallback, useMemo, useRef, useState } from 'react';
import { Link, Navigate } from 'react-router';
import { CircleCheck, PackageOpen, Plus } from 'lucide-react';
import { OLD_STOCK_COL_LABELS, OLD_STOCK_COLS, OLD_STOCK_MAX_ROWS, OLD_STOCK_MUST, OLD_STOCK_TEMPLATE_FILE, type OldStockCol, type OldStockResult, type OldStockTable } from '@shared/old-stock';
import { formatQty } from '@shared/quantity';
import { api, ApiError, errorMessage, UncertainError } from '../../../lib/api';
import { sendErpOp, useErpPending } from '../../../lib/erpPending';
import { loadTableFile, type LoadedTable } from '../../../lib/import-file';
import { useCan, useSession } from '../../../lib/session';
import { uuid } from '../../../lib/utils';
import { PageHeader } from '../../../components/AppShell';
import { ErpPendingPanel } from '../../../components/ErpPendingPanel';
import { Dialog } from '../../../components/Overlay';
import { useToast } from '../../../components/Toast';
import { Badge, Button, Notice, Segmented, Select, Skeleton } from '../../../components/ui';
import { useMaterialCategories } from '../categories/useCategories';
import { BackTitle, DialogActions } from '../formParts';
import { fileBody, ImportFilePicker, SheetLink } from '../importParts';
import { useInvalidateInventory, useMaterials } from '../queries';
import { OldStockRow, ROW_GRID, type RowActions } from './OldStockRow';
import { blankRow, isBlankRow, judgeAll, makeJudge, mergedQty, rowsFromSheet, toInput, type ColumnMap, type OldRow } from './rows';
import { OLD_STOCK_API, useOldStockContext } from './useOldStock';

type Way = 'sheet' | 'hand';
type View = 'all' | 'stuck' | 'ready';
/** 一次画出来的行数：几百行一起画，打字会卡 */
const PAGE = 100;
const UNITS = ['个', '条', '双', '包', '瓶', '盒', '套', '只', '片', '卷', '桶', '袋', '支', '把', '斤', '公斤'];
const NO_CONTEXT = { on: true, recorded: [], aliases: [] };

export function OldStockPage() {
  const can = useCan();
  const allowed = can('inventory.operate');
  const session = useSession();
  const toast = useToast();
  const invalidate = useInvalidateInventory();
  const context = useOldStockContext(allowed);
  const materials = useMaterials(true, allowed);
  const categories = useMaterialCategories(allowed);
  const pending = useErpPending(['old_stock']);

  const [way, setWay] = useState<Way>('sheet');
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
  const judge = useMemo(() => makeJudge(materials.data ?? [], cats, context.data ?? NO_CONTEXT), [materials.data, cats, context.data]);
  const judged = useMemo(() => judgeAll(rows, judge), [rows, judge]);
  const byKey = useMemo(() => new Map(judged.map((j) => [j.row.key, j])), [judged]);
  const ready = judged.filter((j) => j.ready).slice(0, OLD_STOCK_MAX_ROWS);
  const fresh = ready.filter((j) => !j.judged.material).length;
  const stuck = judged.length - judged.filter((j) => j.ready).length;
  const noQty = judged.filter((j) => j.judged.issue?.kind === 'qty' && (!j.row.qty.trim() || j.judged.qtyMilli === 0));
  const again = judged.filter((j) => j.judged.issue?.kind === 'again');

  const actions = useMemo<RowActions>(
    () => ({
      patch: (key, p) =>
        setRows((rs) =>
          rs.map((r) => {
            if (r.key !== key) return r;
            const next: OldRow = { ...r, ...p, rejected: null };
            // 改了名称、规格就重新对一遍；单位自己填过的不动
            if (p.name !== undefined || p.spec !== undefined) Object.assign(next, { pick: null, again: false });
            if (p.unit !== undefined) next.autoUnit = false;
            else if ((p.name !== undefined || p.pick !== undefined) && (next.autoUnit || !next.unit.trim())) {
              const unit = judge(next).material?.inventoryUnit;
              next.unit = unit ?? '';
              next.autoUnit = !!unit;
            }
            return next;
          }),
        ),
      remove: (key) => setRows((rs) => rs.filter((r) => r.key !== key)),
      mergeUp: (key, into) =>
        setRows((rs) => {
          const [from, to] = [rs.find((r) => r.key === key), rs.find((r) => r.key === into)];
          const qty = from && to ? mergedQty(to, from) : null;
          return qty === null ? rs : rs.filter((r) => r.key !== key).map((r) => (r.key === into ? { ...r, qty } : r));
        }),
    }),
    [judge],
  );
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
    setRows(OLD_STOCK_MUST.some((c) => next[c] === null) ? [] : rowsFromSheet(sheet, next));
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
      const t = await api.post<OldStockTable>(`${OLD_STOCK_API}/read`, fileBody(loaded));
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
  const swap = (w: Way) => {
    if (w === way) return;
    setWay(w);
    setMade(null);
    setTried(false);
    setView('all');
    if (w === 'hand' && !rows.length) setRows([1, 2, 3].map((no) => blankRow(no)));
    if (w === 'sheet') setRows((rs) => rs.filter((r) => !isBlankRow(r)));
  };
  const addRow = () => {
    setView('all');
    setLimit((n) => Math.max(n, rows.length + 1));
    setRows((rs) => [...rs, blankRow(Math.max(0, ...rs.map((r) => r.no)) + 1)]);
    requestAnimationFrame(() => list.current?.querySelector<HTMLInputElement>('li:last-child input')?.focus());
  };
  const drop = (which: typeof judged) => {
    const keys = new Set(which.map((j) => j.row.key));
    setRows((rs) => rs.filter((r) => !keys.has(r.key)));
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
  /** 入好了：入掉的几行去掉，没好的留着 */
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
    const keys = new Set(rowsNow.map((j) => j.row.key));
    setBusy(true);
    setError(null);
    sent.current = { key, rows: keys };
    try {
      const r = await sendErpOp<OldStockResult>({
        key,
        type: 'old_stock',
        url: OLD_STOCK_API,
        body: { clientKey: key, fileName: way === 'sheet' ? (file?.fileName ?? '').slice(0, 120) : '', rows: rowsNow.map(toInput) },
        summary: `旧货入库 · ${rowsNow.length} 样${file && way === 'sheet' ? ` · ${file.fileName}` : ''}`,
        staffName: session.staff.displayName,
        staffId: session.staff.id,
        timeoutMs: 60_000,
      });
      setAsking(false);
      await settle(r, keys);
      toast({ tone: 'success', title: `已入库 ${r.import.rowCount} 样`, body: '系统库存已经更新，部门可以领用' });
    } catch (e) {
      if (e instanceof UncertainError) {
        setAsking(false);
        scroller.current?.scrollTo({ top: 0 });
        toast({ tone: 'info', title: '入库结果待确认', body: '没收到服务器的回答，已记在本机。请先在页面上方查回，不要重新录一遍。' });
      } else {
        const bad = e instanceof ApiError && Array.isArray(e.details?.rows) ? (e.details.rows as { row: number; message: string }[]) : null;
        if (bad) {
          // 预览以后别人改过：把服务端说的写在那几行上，照现在的重新核对
          const said = new Map(bad.map((x) => [x.row, x.message]));
          setRows((rs) => rs.map((x) => (keys.has(x.key) && said.has(x.no) ? { ...x, rejected: said.get(x.no)! } : x)));
          setAsking(false);
          setView('stuck');
          toast({ tone: 'error', title: `有 ${bad.length} 样要再看一下，这次没有入库`, body: '原因写在那几行下面' });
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
  const loading = context.isPending || materials.isPending || categories.isPending;
  const failed = context.error ?? materials.error ?? categories.error;
  const off = context.data?.on === false;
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
                旧货入库<Badge tone="yuzu">临时入口</Badge>
              </span>
            }
          />
        }
        subtitle="仓库原有的货，按现在实际有多少录进系统；不用先建档"
        actions={<SheetLink href={`${OLD_STOCK_API}/template`} download={OLD_STOCK_TEMPLATE_FILE} label="下载空白表格" testId="old-template" />}
      />
      <div ref={scroller} className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1180px] space-y-4 px-4 py-5 md:px-7" data-testid="old-stock">
          <ErpPendingPanel types={['old_stock']} className="space-y-2" onFound={(_op, ref) => void found(ref.refId)} />
          {failed ? (
            <Notice tone="error" title={errorMessage(failed)}>
              <Button size="sm" className="mt-2" onClick={() => void Promise.all([context.refetch(), materials.refetch(), categories.refetch()])}>
                再试一次
              </Button>
            </Notice>
          ) : off ? (
            <Notice tone="warning" title="旧货入库已经关掉" data-testid="old-off">
              已经录好的库存都在。新到的货请在「库存」里走收货入库。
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
                  <span className="min-w-0 flex-1 basis-56 text-[12.5px] text-ink-3">
                    {way === 'sheet'
                      ? '用现在的登记表就行，要有名称、单位、现有数量三列；规格、小类、存放位置有就带上。'
                      : '名称、单位、现有数量必填。系统里已有的，输入名称会自动对上；没有的自动新建。'}
                  </span>
                </div>
                {way === 'sheet' && (
                  <ImportFilePicker
                    file={file}
                    busy={reading ? 'preview' : busy ? 'apply' : null}
                    onPick={choose}
                    label="选择旧货登记表"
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
                        {OLD_STOCK_COLS.filter((c) => map[c] !== null)
                          .map((c) => (sheet.header[map[c]!] === OLD_STOCK_COL_LABELS[c] ? OLD_STOCK_COL_LABELS[c] : `${OLD_STOCK_COL_LABELS[c]}（${sheet.header[map[c]!]}）`))
                          .join('、') || '没有'}
                      </span>
                      <button type="button" className="tap relative font-semibold text-pine hover:underline" aria-expanded={mapping} onClick={() => setMapping((v) => !v)} data-testid="old-map-toggle">
                        {mapping ? '收起' : '不对，改列'}
                      </button>
                    </div>
                    {mapping && <Columns map={map} header={sheet.header} onChange={(m) => loadSheet(table, sheetAt, m)} />}
                  </div>
                )}
                {error && !asking && <Notice tone="error" title={error} />}
              </section>

              {made && <Made result={made} left={judged.length} />}

              {rows.length > 0 && (
                // 上一次的结果没确认之前不让改：查到已经入库的那几行会整行去掉
                <fieldset disabled={pending.length > 0} className="rounded-lg border border-line bg-card shadow-card disabled:opacity-70" aria-label="旧货明细">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3.5">
                    <h2 className="text-[14px] font-bold">明细</h2>
                    <span className="min-w-0 flex-1 basis-52 text-[12.5px] text-ink-3">{judged.length} 样 · 只录总仓现在有的，已经领到部门的不算</span>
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
                          { value: 'ready', label: `可以入库 ${judged.length - stuck}` },
                        ]}
                      />
                    )}
                  </div>
                  {way === 'sheet' && (again.length > 1 || noQty.length > 1) && (
                    <div className="flex flex-wrap gap-2 px-5 pb-3.5">
                      {again.length > 1 && (
                        <Button size="sm" onClick={() => drop(again)} data-testid="old-drop-again">
                          去掉之前录过的 {again.length} 样
                        </Button>
                      )}
                      {noQty.length > 1 && (
                        <Button size="sm" onClick={() => drop(noQty)} data-testid="old-drop-empty">
                          去掉没有数量的 {noQty.length} 样
                        </Button>
                      )}
                    </div>
                  )}
                  <div className={`hidden gap-x-3 border-y border-line bg-paper-2 px-5 py-2 text-[12px] font-semibold text-ink-3 md:grid ${ROW_GRID}`}>
                    <span>名称</span>
                    <span>规格（选填）</span>
                    <span>单位</span>
                    <span className="text-right">现有数量</span>
                    <span>存放位置（选填）</span>
                    <span />
                  </div>
                  <ul ref={list} className="border-t border-line md:border-t-0">
                    {shown.slice(0, limit).map((r) => {
                      const j = byKey.get(r.key);
                      const up = j?.dupOf;
                      return (
                        <MemoRow
                          key={r.key}
                          row={r}
                          j={j?.judged ?? null}
                          dupKey={up?.key ?? 0}
                          dupNo={up?.no ?? 0}
                          canAdd={!!up && mergedQty(up, r) !== null}
                          show={!!j && show(r)}
                          categories={cats}
                          actions={actions}
                        />
                      );
                    })}
                  </ul>
                  <div className="flex flex-wrap items-center gap-3 border-t border-line px-5 py-3">
                    <Button size="sm" icon={<Plus className="size-4" />} onClick={addRow} data-testid="old-add">
                      加一行
                    </Button>
                    {shown.length > limit && (
                      <Button size="sm" onClick={() => setLimit((n) => n + PAGE)} data-testid="old-more">
                        再看 {Math.min(PAGE, shown.length - limit)} 样（还有 {shown.length - limit} 样）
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
                <span className="text-clay">上一次入库的结果还没确认，请先在页面上方处理</span>
              ) : (
                <>
                  <span className="text-pine" data-testid="old-ready">
                    可以入库 {judged.length - stuck} 样{ready.length > 0 && `（新物品 ${fresh}，已有 ${ready.length - fresh}）`}
                  </span>
                  {judged.length - stuck > OLD_STOCK_MAX_ROWS && <span className="text-ink-2">一次最多 {OLD_STOCK_MAX_ROWS} 样，分几次入</span>}
                  {stuck > 0 && (way === 'sheet' || tried) && <span className="text-clay">{stuck} 样还要改，不影响其他的先入库</span>}
                </>
              )}
            </div>
            <Button variant="primary" size="lg" icon={<CircleCheck className="size-[18px]" />} disabled={pending.length > 0 || reading} onClick={ask} data-testid="old-submit">
              确认入库{ready.length > 0 && ` ${ready.length} 样`}
            </Button>
          </div>
        </footer>
      )}
      <Dialog
        open={asking}
        onClose={() => !busy && setAsking(false)}
        title={`确认入库 ${ready.length} 样？`}
        description="确认后马上变成系统库存。只记数量，不会记成欠供应商的钱。"
        footer={<DialogActions onCancel={() => setAsking(false)} cancelLabel="再看看" cancelVariant="secondary" busy={busy} onConfirm={submit} confirmLabel="确认入库" testId="old-confirm" />}
      >
        <ul className="divide-y divide-line/70 text-[13.5px]">
          {ready.map(({ row, judged: j }) => (
            <li key={row.key} className="flex items-baseline gap-3 py-2">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <b>{j.material?.name ?? row.name}</b>
                <span className="ml-2 text-[12px] text-ink-3">{j.material ? `已有 ${j.material.code}` : j.category ? `新物品 · ${j.category.code} ${j.category.name}` : '新物品 · 先给临时编号'}</span>
              </span>
              <span className="num shrink-0 font-bold whitespace-nowrap">
                {j.material && '+'}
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

/** 拆成一个个简单值再给行：别的行变了，这一行不用重画 */
function MemoRow({
  row,
  j,
  dupKey,
  dupNo,
  canAdd,
  ...rest
}: {
  row: OldRow;
  j: Parameters<typeof OldStockRow>[0]['judged'];
  dupKey: number;
  dupNo: number;
  canAdd: boolean;
  show: boolean;
  categories: Parameters<typeof OldStockRow>[0]['categories'];
  actions: RowActions;
}) {
  const dup = useMemo(() => (dupKey ? { key: dupKey, no: dupNo, canAdd } : null), [dupKey, dupNo, canAdd]);
  return <OldStockRow row={row} judged={j} dup={dup} {...rest} />;
}

/** 每一项取表格的哪一列；必填的三项认不出时一定要选 */
function Columns({ map, header, onChange }: { map: ColumnMap; header: string[]; onChange: (m: ColumnMap) => void }) {
  const must = (c: OldStockCol) => OLD_STOCK_MUST.includes(c);
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {OLD_STOCK_COLS.map((c) => (
          <label key={c} className="flex min-w-0 flex-col gap-1.5">
            <span className="text-[12.5px] font-semibold text-ink-2">
              {OLD_STOCK_COL_LABELS[c]}
              <span className="font-normal text-ink-3"> 取哪一列{must(c) ? '' : '（选填）'}</span>
            </span>
            <Select value={map[c] ?? ''} onChange={(e) => onChange({ ...map, [c]: e.target.value === '' ? null : Number(e.target.value) })} className="text-[13px]" data-testid={`old-col-${c}`}>
              <option value="">{must(c) ? '请选' : '没有这一列'}</option>
              {header.map((h, i) => (
                <option key={i} value={i}>
                  {h || `第 ${i + 1} 列`}
                </option>
              ))}
            </Select>
          </label>
        ))}
      </div>
      <p className="text-[12.5px] text-ink-3">改了列会按表格重新读一遍，在下面改过的要重改。</p>
    </div>
  );
}

function Made({ result: r, left }: { result: OldStockResult; left: number }) {
  return (
    <section className="space-y-3 rounded-lg border border-pine/40 bg-card p-5 shadow-card" data-testid="old-done">
      <div className="flex flex-wrap items-center gap-3">
        <CircleCheck className="size-6 shrink-0 text-pine" />
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-[15px] font-bold">
            已入库 {r.import.rowCount} 样{left > 0 && `，还有 ${left} 样留在下面`}
          </p>
          <p className="text-[12.5px] text-ink-3">
            系统库存已经更新（单号 {r.docs.map((d) => d.docNo).join('、')}）。
            {r.made.length > 0 && `新建了 ${r.made.length} 样，编码在下面，价格和供应商由采购补。`}
          </p>
        </div>
        <Link to="/inventory" className="tap relative flex h-10 items-center gap-2 rounded-md bg-pine px-3.5 text-[13.5px] font-bold text-paper hover:bg-pine-hover">
          <PackageOpen className="size-4" />
          去库存看看
        </Link>
      </div>
      {r.made.length > 0 && (
        <ul className="scroll-thin flex max-h-60 flex-wrap gap-2 overflow-y-auto overscroll-contain" aria-label="新建的物品">
          {r.made.map((t) => (
            <li key={t.id} className="flex max-w-full items-baseline gap-2 rounded-md bg-paper-2 px-3 py-1.5 text-[13px]">
              <span className="num shrink-0 text-[12px] font-semibold text-ink-3">{t.code}</span>
              <b className="min-w-0 [overflow-wrap:anywhere]">{t.name}</b>
              <span className="num shrink-0 whitespace-nowrap">
                {formatQty(t.qtyMilli)} {t.unit}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
