// 导入成本卡表（店主 2026-12-12「正式服不用命令行导成本卡」，docs/COST_CARDS.md 第 12.2 节）：管理者（「成本卡：全部」）在成本卡页顶栏点开。
// 选厨房的成本卡 .xlsx（浏览器里先去掉图片本体，只传表格部分）→ 自动预览（与命令行 import-cost-cards 的预览同一份摘要）→ 核对 → 确认导入。
//   · 部门默认出品部，可改；改了重新预览。经办人是当前登录的人；
//   · 预览列出：认出几张卡（按工作表）、原料新建与沿用、快捷成本卡新建 / 换成新卡（覆盖，单独标出）/ 没变跳过、
//     价钱反推的、没写价钱按 0 建的、改了名的原料、与表格总成本差 5 分以上的卡与原因；表里有不对的列出来，不能导入；
//   · 导入带预览的摘要与操作编号，先存本机再发（lib/erpPending）：没收到结果时页面上方「结果待确认」里查回、原样重提或确认作废，
//     有结论以前不能再导入；预览以后原料的价、快捷成本卡变了的服务端拒绝，重新预览；
//   · 老版 .xls 不收，提示在 WPS / Excel 里另存为 .xlsx；
//   · 第四次优化（店主 2026-12-14，docs/COST_CARDS.md 第 13 节）：上方「下载模板」下标准成本卡模板（各部门按它填好再导），
//     可选导到哪个板块（默认餐饮；换板块时部门跟着换成那个板块的部门），预览写明认出的是标准模板还是厨房的表。

import { useRef, useState, type ReactNode } from 'react';
import {
  COST_IMPORT_DIFF_CENTS,
  COST_IMPORT_MAX_BASE64,
  COST_IMPORT_QUICK_LABELS,
  COST_IMPORT_XLS_HINT,
  COST_TEMPLATE_FILE,
  type CostCardImportPreview,
  type CostCardImportResult,
} from '@shared/cost-card-import';
import { COST_BOARD_LABELS, COST_BOARDS, type CostBoard } from '@shared/cost-cards';
import { ORG_DEPARTMENTS } from '@shared/positions';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp } from '../../lib/erpPending';
import { bytesToBase64 } from '../../lib/import-file';
import { slimXlsx, ZipReadError } from '../../lib/xlsx-slim';
import { cn, uuid } from '../../lib/utils';
import { failText, unsettledText, useCc, useUnsettled } from './cc-context';
import { Ic, Modal, useHost, yuan } from './cc-kit';
import { ValueOptions } from '../inventory/formParts';

/** 能选的部门（公司那一项不是部门） */
const DEPTS = ORG_DEPARTMENTS.filter((d) => d.key !== 'company');
/** 换板块时部门跟着换成的那个（每日用品各部门都用，不跟着换） */
const BOARD_DEPT: Partial<Record<CostBoard, string>> = { dining: 'kitchen', ent: 'ent', kangmei: 'kangmei' };
/** 标准成本卡模板（服务端生成，与导入认表同一份列定义） */
const TEMPLATE_URL = '/api/erp/cost-cards/import/template';
/** 老版 Excel（.xls，OLE 复合文档）的文件头 */
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

interface Picked {
  fileName: string;
  xlsxBase64: string;
  /** 原文件多大、去掉了几张图片 */
  bytes: number;
  droppedImages: number;
}

const kb = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** 选的文件读成上传的样子：只收 .xlsx；老版 .xls 提示另存；图片本体去掉（成本卡只读表格） */
async function pick(f: File): Promise<Picked> {
  if (/\.xls$/i.test(f.name)) throw new Error(COST_IMPORT_XLS_HINT);
  const head = new Uint8Array(await f.slice(0, OLE_MAGIC.length).arrayBuffer());
  if (OLE_MAGIC.every((b, i) => head[i] === b)) throw new Error(COST_IMPORT_XLS_HINT);
  if (!/\.xlsx$/i.test(f.name)) throw new Error('请选 Excel（.xlsx）文件：成本卡表有好几张工作表，CSV 存不下');
  let slim;
  try {
    slim = await slimXlsx(f);
  } catch (e) {
    if (e instanceof ZipReadError) throw new Error(`${e.message}；老版的 .xls 改了扩展名的也读不出来，请在 WPS 或 Excel 里另存为 .xlsx`);
    throw e;
  }
  const xlsxBase64 = bytesToBase64(slim.bytes.buffer as ArrayBuffer);
  if (xlsxBase64.length > COST_IMPORT_MAX_BASE64) throw new Error('表格部分太大了：请在 WPS 里删掉多余的工作表后另存再导入');
  return { fileName: f.name, xlsxBase64, bytes: f.size, droppedImages: slim.dropped };
}

/** 一段可以收起的说明（样稿「明细」折叠块的样子） */
function Section({ title, count, open, tone, children, testId }: { title: string; count: string; open?: boolean; tone?: 'warn'; children: ReactNode; testId?: string }) {
  return (
    <details className={cn('detail-box cc-imp-sec', tone === 'warn' && 'warn')} open={open || undefined} data-testid={testId}>
      <summary>
        {title}
        <span className="cnt">{count}</span>
        <span className="arw">
          <Ic n="arrow" w={2.2} />
        </span>
      </summary>
      <div className="detail-scroll cc-imp-body">{children}</div>
    </details>
  );
}

const names = (list: readonly string[]) => <p className="cc-imp-names">{list.join('、')}</p>;

/** 预览：认出几张卡、原料、快捷成本卡的去向，与表格对不上的几张，其余可以展开看 */
function PreviewReport({ p }: { p: CostCardImportPreview }) {
  const sheets = p.sheets.map((s) => `${s.name} ${s.cards}`).join(' · ');
  return (
    <div className="cc-imp-report" data-testid="cc-import-preview">
      <div className="result-total">
        <span className="lb">认出成本卡</span>
        <i>
          {p.format === 'template' ? <span className="cc-imp-fmt">标准模板</span> : null}
          {sheets}
        </i>
        <b className="num" data-testid="cc-import-cards">
          {p.cards} 张
        </b>
      </div>
      <div className="cc-imp-stats">
        <div>
          <span className="k">原料</span>
          <span className="v num" data-testid="cc-import-items">
            {p.items.total} 样
          </span>
          <span className="s">
            新建 <b className="num">{p.items.created}</b> · 沿用 ERP 已有 <b className="num">{p.items.reused}</b>
          </span>
        </div>
        <div>
          <span className="k">
            {COST_BOARD_LABELS[p.board]} · {p.deptName}的快捷成本卡
          </span>
          <span className="v num">{p.cards} 张</span>
          <span className="s" data-testid="cc-import-quicks">
            新建 <b className="num">{p.quicks.created}</b> · <span className={cn(p.quicks.replaced > 0 && 'cc-imp-up')}>换成新卡</span>{' '}
            <b className={cn('num', p.quicks.replaced > 0 && 'cc-imp-up')}>{p.quicks.replaced}</b> · 没变跳过 <b className="num">{p.quicks.same}</b>
          </span>
        </div>
      </div>

      {p.errors.length ? (
        <div className="cc-imp-alert" role="alert" data-testid="cc-import-errors">
          <Ic n="warn" w={2} />
          <div>
            <b>表里有 {p.errors.length} 处不对，整份不能导入</b>：改好后重新选文件预览。
            <ul>
              {p.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      {p.replacedNames.length ? (
        <div className="cc-imp-alert warn" data-testid="cc-import-replaced">
          <Ic n="info" w={2} />
          <div>
            <b>{p.replacedNames.length} 张会换成新卡</b>（覆盖{p.deptName}原来同名的快捷成本卡，以后点它带出这份表里的原料与用量）：{p.replacedNames.join('、')}
          </div>
        </div>
      ) : null}

      <Section
        title={`与表格的总成本差 ${yuan(COST_IMPORT_DIFF_CENTS)} 以上`}
        count={`${p.diffs.length} 张`}
        open={p.diffs.length > 0}
        tone={p.diffs.length ? 'warn' : undefined}
        testId="cc-import-diffs"
      >
        {p.diffs.length ? (
          <table className="dtable cc-imp-table">
            <thead>
              <tr>
                <th>卡</th>
                <th className="r">表格</th>
                <th className="r">导入</th>
                <th>原因</th>
              </tr>
            </thead>
            <tbody>
              {p.diffs.map((d) => (
                <tr key={`${d.sheet}-${d.row}`}>
                  <td>
                    {d.name}
                    <span className="cc-imp-src">
                      {d.sheet} 第 {d.row} 行
                    </span>
                  </td>
                  <td className="r num">{yuan(d.sheetCents)}</td>
                  <td className="r num">{yuan(d.importCents)}</td>
                  <td className="cc-imp-why">{d.reason || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="cc-imp-names">每张卡的合计都与表格的总成本一致。</p>
        )}
      </Section>
      {p.derived.length ? (
        <Section title="价钱是按成本反推的原料" count={`${p.derived.length} 样`} testId="cc-import-derived">
          <p className="cc-imp-tip">表里只写了这一行的成本，按用量反推成每斤、每升或每个的价钱；以后外联部在「填单换价」改成真实采购价。</p>
          {names(p.derived)}
        </Section>
      ) : null}
      {p.unpriced.length ? (
        <Section title="表里没写价钱、按 0 建的原料" count={`${p.unpriced.length} 样`} testId="cc-import-unpriced">
          <p className="cc-imp-tip">外联部在「填单换价」补上价钱，以后建的卡跟着变。</p>
          {names(p.unpriced)}
        </Section>
      ) : null}
      {p.renamed.length ? (
        <Section title="改了名字的原料" count={`${p.renamed.length} 样`} testId="cc-import-renamed">
          <ul className="cc-imp-list">
            {p.renamed.map((r) => (
              <li key={r.name}>
                <b>{r.name}</b>
                {r.sourceName !== r.name ? <span className="cc-imp-src">表里叫「{r.sourceName}」</span> : null}
                <span className="cc-imp-why">{r.reason}</span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {p.semi.length ? (
        <Section title="半成品（采购价是本表那张卡的总成本）" count={`${p.semi.length} 样`}>
          {names(p.semi.map((s) => `${s.name}（${s.fromCard}）`))}
        </Section>
      ) : null}
      {p.repriced.length ? (
        <Section title="沿用的原料里 ERP 现价与表里不同（按 ERP 现价算）" count={`${p.repriced.length} 样`}>
          {names(p.repriced)}
        </Section>
      ) : null}
      {p.surcharge || p.merged.length || p.renumbered.length ? (
        <Section title="其他" count="">
          <ul className="cc-imp-list">
            {p.surcharge ? (
              <li>
                {p.surcharge.cards} 张每张多一行「损耗及调味料」（原料成本的 {p.surcharge.rates}，与表格的总成本一致）
              </li>
            ) : null}
            {p.merged.length ? <li>同一样原料写了两行、合成一行：{p.merged.map((m) => `${m.card}（${m.items.join('、')}）`).join('、')}</li> : null}
            {p.renumbered.length ? <li>菜名重复、加了编号：{p.renumbered.map((c) => `${c.sheet} 第 ${c.row} 行 → ${c.name}`).join('、')}</li> : null}
          </ul>
        </Section>
      ) : null}
      <Section title="每一张卡" count={`${p.list.length} 张`} testId="cc-import-list">
        <table className="dtable cc-imp-table">
          <thead>
            <tr>
              <th>品名</th>
              <th className="r">原料</th>
              <th className="r">合计</th>
              <th>快捷成本卡</th>
            </tr>
          </thead>
          <tbody>
            {p.list.map((c) => (
              <tr key={`${c.sheet}-${c.row}`}>
                <td>
                  {c.name}
                  <span className="cc-imp-src">
                    {c.sheet} 第 {c.row} 行
                  </span>
                </td>
                <td className="r num">{c.lines} 样</td>
                <td className="r num">{yuan(c.totalCents)}</td>
                <td className={cn(c.status === 'replace' && 'cc-imp-up')}>{COST_IMPORT_QUICK_LABELS[c.status]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    </div>
  );
}

export function ImportModal() {
  const cc = useCc();
  const host = useHost();
  // 上一次导入还没结论（含正在路上的）：查回或确认作废以前不能再导入
  const unsettled = useUnsettled(cc, 'cost_card_import');
  const [file, setFile] = useState<Picked | null>(null);
  const [board, setBoard] = useState<CostBoard>('dining');
  const [dept, setDept] = useState('kitchen');
  const [preview, setPreview] = useState<CostCardImportPreview | null>(null);
  const [busy, setBusy] = useState<'read' | 'preview' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<CostCardImportResult | null>(null);
  // 每换一次文件、部门就加一：晚回来的读取、预览对不上现在选的，丢掉
  const ticket = useRef(0);

  const runPreview = async (f: Picked, d: string, b: CostBoard) => {
    const t = ++ticket.current;
    setPreview(null);
    setBusy('preview');
    setError(null);
    try {
      const r = await api.post<CostCardImportPreview>('/api/erp/cost-cards/import/preview', { fileName: f.fileName, xlsxBase64: f.xlsxBase64, dept: d, board: b }, { timeoutMs: 60_000 });
      if (ticket.current === t) setPreview(r);
    } catch (e) {
      if (ticket.current === t) setError(errorMessage(e));
    } finally {
      if (ticket.current === t) setBusy(null);
    }
  };

  const choose = async (f: File | undefined) => {
    const t = ++ticket.current;
    setFile(null);
    setPreview(null);
    setError(null);
    setDone(null);
    if (!f) return;
    setBusy('read');
    try {
      const picked = await pick(f);
      if (ticket.current !== t) return;
      setFile(picked);
      void runPreview(picked, dept, board);
    } catch (e) {
      if (ticket.current === t) {
        setError(errorMessage(e));
        setBusy(null);
      }
    }
  };

  const changeDept = (d: string) => {
    setDept(d);
    if (file) void runPreview(file, d, board);
  };

  /** 换板块：部门还是上一个板块的那个部门的，跟着换成这个板块的部门 */
  const changeBoard = (b: CostBoard) => {
    const d = dept === BOARD_DEPT[board] && BOARD_DEPT[b] ? BOARD_DEPT[b] : dept;
    setBoard(b);
    setDept(d);
    if (file) void runPreview(file, d, b);
  };

  const blocked = unsettled ? unsettledText('导入') : !preview ? '先选文件预览' : preview.errors.length ? '表里有不对的地方，改好后重新预览' : busy ? '请稍候' : null;

  const apply = async () => {
    if (!file || !preview) return;
    if (unsettled) return host.toast(unsettledText('导入'), 'info');
    if (blocked) return;
    const clientKey = uuid();
    setBusy('apply');
    setError(null);
    try {
      const r = await sendErpOp<CostCardImportResult>({
        key: clientKey,
        type: 'cost_card_import',
        url: '/api/erp/cost-cards/import',
        // 餐饮（原来的默认）不带板块：与加板块以前的请求一样
        body: {
          clientKey,
          fileName: file.fileName,
          xlsxBase64: file.xlsxBase64,
          dept: preview.dept ?? dept,
          planHash: preview.planHash,
          ...(preview.board === 'dining' ? {} : { board: preview.board }),
        },
        summary: `导入成本卡表 · ${file.fileName} · ${preview.cards} 张卡 → ${COST_BOARD_LABELS[preview.board]} · ${preview.deptName}的快捷成本卡`,
        staffName: cc.me.name,
        staffId: cc.me.id,
        // 九十多张卡、三百多样原料一个事务写完，比平常的写入久
        timeoutMs: 120_000,
      });
      setDone(r);
      if (r.replayed) host.toast('这份表这一次已经导入过了，下面是那一次的结果', 'info');
    } catch (e) {
      if (e instanceof UncertainError) {
        host.toast(failText(e, '导入'), 'info');
        host.close();
      } else if (e instanceof ErpPendingStoreError) setError(e.message);
      else if (e instanceof ApiError && e.code === 'IMPORT_STALE') {
        setPreview(null);
        setError(e.message);
      } else setError(errorMessage(e));
    } finally {
      setBusy(null);
      void cc.refresh();
    }
  };

  if (done)
    return (
      <Modal size="wide" badge="check" title="成本卡表已导入" sub={`${done.fileName} · 经办人 ${cc.me.name}`} testId="cc-import">
        <div className="result-total" data-testid="cc-import-done">
          <span className="lb">导成{done.deptName}的快捷成本卡</span>
          <i>不算进哪一天的成本</i>
          <b className="num">{done.cards} 张</b>
        </div>
        <div className="cc-imp-stats">
          <div>
            <span className="k">快捷成本卡</span>
            <span className="s">
              新建 <b className="num">{done.quicksCreated}</b> · 换成新卡 <b className="num">{done.quicksReplaced}</b> · 没变跳过 <b className="num">{done.quicksSame}</b>
            </span>
          </div>
          <div>
            <span className="k">原料（{COST_BOARD_LABELS[done.board]}板块）</span>
            <span className="s">
              新建 <b className="num">{done.itemsCreated}</b> · 沿用 <b className="num">{done.itemsReused}</b>
            </span>
          </div>
        </div>
        <p className="form-note">{done.deptName}的人在原料货架旁的「快捷成本卡」或「当日汇总」里点一下就带出原料与用量；没写价钱、价钱反推的原料，外联部在「填单换价」改成真实采购价。</p>
        <div className="confirm-actions">
          <button type="button" className="btn ghost" onClick={host.close}>
            关闭
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              host.close();
              cc.go('calc');
            }}
            data-testid="cc-import-go"
          >
            去「我要建单」看
          </button>
        </div>
      </Modal>
    );

  return (
    <Modal size="xwide" badge="upload" title="导入成本卡表" sub="成本卡 Excel 导成一个板块的原料与一个部门的快捷成本卡；先预览，核对后再导入" testId="cc-import">
      <div className="cc-imp-tpl" data-testid="cc-import-template-box">
        <span className="ic">
          <Ic n="card" />
        </span>
        <span className="tx">
          <b>标准成本卡模板</b>
          <i>菜品名称、原料名称、规格、单位、单价、用量，一行一样原料；各部门按模板填好再导入，少出格式错误。厨房原来的成本卡表照旧能导。</i>
        </span>
        <a className="btn soft sm" href={TEMPLATE_URL} download={COST_TEMPLATE_FILE} data-testid="cc-import-template">
          <Ic n="download" w={2} />
          下载模板
        </a>
      </div>
      <div className="form-grid cc-imp-form">
        <div className="field full">
          <label htmlFor="cc-import-file">成本卡表（.xlsx）</label>
          <label className={cn('cc-imp-file', busy === 'read' && 'busy')}>
            <Ic n="upload" w={2} />
            <span className="t">{file ? file.fileName : busy === 'read' ? '读取中…' : '选择文件'}</span>
            {file ? (
              <span className="s num">
                {kb(file.bytes)}
                {file.droppedImages ? ` · 图片不用，${file.droppedImages} 张没上传` : ''}
              </span>
            ) : (
              <span className="s">老版 .xls 请先另存为 .xlsx</span>
            )}
            <input
              id="cc-import-file"
              type="file"
              accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="sr-only"
              disabled={busy === 'apply'}
              onChange={(e) => {
                void choose(e.target.files?.[0]);
                e.target.value = '';
              }}
              data-testid="cc-import-file"
            />
          </label>
        </div>
        <div className="field">
          <label htmlFor="cc-import-board">导到哪个板块（原料建在这个板块）</label>
          <select id="cc-import-board" value={board} disabled={busy === 'apply'} onChange={(e) => changeBoard(e.target.value as CostBoard)} data-testid="cc-import-board">
            <ValueOptions values={COST_BOARDS} labels={COST_BOARD_LABELS} />
          </select>
        </div>
        <div className="field">
          <label htmlFor="cc-import-dept">导成哪个部门的快捷成本卡</label>
          <select id="cc-import-dept" value={dept} disabled={busy === 'apply'} onChange={(e) => changeDept(e.target.value)} data-testid="cc-import-dept">
            {DEPTS.map((d) => (
              <option key={d.key} value={d.key}>
                {d.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field full">
          <span className="cc-imp-lb">经办人</span>
          <div className="cc-imp-who">{cc.me.name}（当前登录）</div>
        </div>
      </div>

      {error ? (
        <div className="cc-imp-alert" role="alert" data-testid="cc-import-error">
          <Ic n="warn" w={2} />
          <div>{error}</div>
        </div>
      ) : null}
      {busy === 'preview' ? (
        <div className="empty cc-pad30" role="status">
          <div className="t">正在预览…</div>
        </div>
      ) : null}
      {preview ? <PreviewReport p={preview} /> : null}

      <p className="form-note">导入整份一个事务：表里有一处不对整份不写。导入用的卡随即作废，不进当日汇总与看板；同一份表再导一次，原料与用量没变的跳过，改了的换成新卡。</p>
      <div className="confirm-actions">
        <button type="button" className="btn ghost" onClick={host.close}>
          取消
        </button>
        {file && !busy && !preview ? (
          <button type="button" className="btn ghost" onClick={() => void runPreview(file, dept, board)} data-testid="cc-import-repreview">
            重新预览
          </button>
        ) : null}
        <button type="button" className="btn primary" disabled={!!blocked} title={blocked ?? undefined} onClick={() => void apply()} data-testid="cc-import-apply">
          {busy === 'apply' ? '正在导入…' : preview ? `确认导入 ${preview.cards} 张` : '确认导入'}
        </button>
      </div>
      {blocked && preview ? <p className="cc-imp-blocked">{blocked}</p> : null}
    </Modal>
  );
}

/** 顶栏的「导入成本卡表」（只有「成本卡：全部」看得到，CC37） */
export function ImportButton() {
  const host = useHost();
  return (
    <button type="button" className="btn ghost sm cc-imp-open" onClick={() => host.open(<ImportModal />)} data-testid="cc-import-open">
      <Ic n="upload" w={2} />
      <span>导入成本卡表</span>
    </button>
  );
}
