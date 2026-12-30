import { useRef, useState, type PointerEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Check, Eye, EyeOff, FileImage, GripVertical, Layers, Printer, RotateCcw, Save, Trash2, Undo2 } from 'lucide-react';
import {
  block,
  blockLabel,
  fieldBlock,
  isLabel,
  layoutIssue,
  originalLayout,
  printFaces,
  printFieldDef,
  printFieldsOf,
  printGroupOf,
  printGroups,
  printNames,
  printTypes,
  printWidth,
  sampleFields,
  type PrintBlock,
  type PrintGroupId,
  type PrintLayout,
  type PrintRevision,
  type PrintRole,
  type PrintType,
  type ReceiptPrintType,
} from '@shared/print-design';
import { rectangles } from '@shared/print-painter';
import { api, errorMessage } from '../../lib/api';
import { useSubmit } from '../../lib/useSubmit';
import { useSession, useCan } from '../../lib/session';
import { AdminPage } from '../admin/AdminShell';
import { PaperCanvas } from './PaperCanvas';
import { readMark, transformMark } from './vector';
import { PublicationGate, usePublication } from './PublicationGate';
import { DrinkEditor } from './DrinkEditor';
import './design.css';
import { Options } from '../../components/ui';
import { canvasToMonoSlip } from '../print/domToMonoBitmap';
import { useLocalPrint } from '../print/localPrint';
import { isMacDesktopBrowser, printSlipsToMacUsb, probeMacUsbReady } from '../print/macUsbClient';

export function PrintDesignSection() {
  const { store, staff } = useSession();
  const can = useCan();
  const canDrinks = can('settings.manage');
  const [group, setGroup] = useState<PrintGroupId>('drinks');
  const [type, choose] = useState<PrintType | 'drinks'>('compact');
  const dirty = useRef(false);
  function select(next: typeof type) {
    if (next === type || (dirty.current && !window.confirm('有未保存的修改，放弃并切换？'))) return;
    dirty.current = false;
    choose(next);
    if (next !== 'drinks') setGroup(printGroupOf(next));
  }
  function selectGroup(nextGroup: PrintGroupId) {
    if (nextGroup === group) return;
    if (dirty.current && !window.confirm('有未保存的修改，放弃并切换？')) return;
    dirty.current = false;
    const target = printGroups.find((g) => g.id === nextGroup) ?? printGroups[0];
    setGroup(target.id);
    choose(target.types[0]!);
  }
  const activeGroup = printGroups.find((g) => g.id === group) ?? printGroups[0];
  return (
    <AdminPage section="printDesign" wide description="按业务分类管理各类票据版式；已发布的版式从下次出单起生效，未发布时使用系统内置样式。">
      <div className="tp-design">
        <PublicationGate key={store.id + '-' + staff.id}>
          <div className="tp-row tp-groups" role="tablist" aria-label="票据分类" data-testid="print-design-groups">
            {printGroups.map((g) => {
              const count = g.types.length + (g.id === 'drinks' && canDrinks ? 1 : 0);
              return (
                <button key={g.id} role="tab" aria-selected={g.id === group} aria-pressed={g.id === group} onClick={() => selectGroup(g.id)} data-testid={`print-design-group-${g.id}`}>
                  {g.label}
                  <span className="tp-count">{count}</span>
                </button>
              );
            })}
          </div>
          <div className="tp-row tp-tabs" data-testid="print-design-tabs">
            {activeGroup.types.map((key) => (
              <button key={key} aria-pressed={key === type} onClick={() => select(key)} data-testid={`print-design-tab-${key}`}>
                {printTypes[key]}
              </button>
            ))}
            {group === 'drinks' && canDrinks && (
              <button aria-pressed={type === 'drinks'} onClick={() => select('drinks')} data-testid="print-design-tab-drinks">
                饮品扫码页
              </button>
            )}
          </div>
          {type === 'drinks' ? <DrinkEditor key={store.id} storeId={store.id} dirty={dirty} /> : <Loader key={store.id + type} type={type} storeId={store.id} dirty={dirty} />}
        </PublicationGate>
      </div>
    </AdminPage>
  );
}
type Props = { type: PrintType; storeId: number; dirty: { current: boolean } };
function Loader(props: Props) {
  const { type, storeId } = props;
  const send = usePublication();
  const url = '/api/admin/print-design/' + type;
  const queryKey = ['print-design', storeId, type];
  const client = useQueryClient();
  const q = useQuery({ queryKey, queryFn: () => api.get<PrintRevision>(url), refetchOnWindowFocus: false });
  if (!q.data) return <p>{q.error ? errorMessage(q.error) : '正在读取版式…'}</p>;
  return (
    <Workbench
      {...props}
      initial={q.data}
      update={async (body) => {
        const next = await send<PrintRevision>(url, printTypes[type] + ' · ' + ({ save: '存草稿', publish: '发布', disable: '停用', restore: '恢复' }[body.action] ?? ''), { ...body, storeId });
        client.setQueryData(queryKey, next);
        return next;
      }}
    />
  );
}
const mm = (value: number) => Math.round(value * 100) / 100;
function Workbench({ type, initial, update, dirty }: Props & { initial: PrintRevision; update: (body: { action: string; layout: PrintLayout; version: number }) => Promise<PrintRevision> }) {
  const [revision, setRevision] = useState(initial);
  const [layout, set] = useState(revision.draft);
  const [id, select] = useState(layout.blocks[0]!.id);
  const [history, remember] = useState<PrintLayout[]>([]);
  const [scene, simulate] = useState<'桌台' | '房间' | '现场'>('现场');
  const [notice, say] = useState('');
  const { busy, submit } = useSubmit((e) => say(errorMessage(e)));
  const [warning, warn] = useState('');
  const [clean, preview] = useState(false);
  const { macUsbMode, macUsbUrl } = useLocalPrint();
  const paper = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; entry: PrintBlock; source: PrintLayout } | null>(null);
  const { blocks } = layout;
  const entry = blocks.find((b) => b.id === id) ?? blocks[0]!;
  const index = blocks.indexOf(entry);
  const label = isLabel(type);
  const values = sampleFields(type, scene);
  const frame = rectangles(layout, values);
  const issue = layoutIssue(layout) || warning;
  const graphic = ['logo', 'art'].includes(entry.role);
  const textual = !graphic && !['line', 'dash', 'qr'].includes(entry.role);
  const optional = label ? ['logo', 'custom', 'line', 'dash', 'art', 'footer'].includes(entry.role) : blocks.length > 1;
  const entryFieldDef = entry.role === 'field' ? printFieldDef(type, entry.field) : undefined;
  const availableFields = label ? [] : printFieldsOf(type).filter((f) => !blocks.some((b) => b.role === 'field' && b.field === f.key));
  const isLegacyCoarse = !label && !blocks.some((b) => b.role === 'field');
  function replace(next: PrintLayout, log = true) {
    if (log) remember((prev) => [...prev.slice(-39), layout]);
    set(next);
    dirty.current = next !== revision.draft;
    say('');
  }
  function change(patch: Partial<PrintBlock>) {
    replace({ type, blocks: blocks.map((b) => (b === entry ? { ...b, ...patch } : b)) });
  }
  function toggleHidden(target: PrintBlock) {
    replace({ type, blocks: blocks.map((b) => (b === target ? { ...b, hidden: !b.hidden } : b)) });
  }
  function insert(token: string) {
    if (token.startsWith('field:') && !label) {
      const key = token.slice(6);
      const item = fieldBlock(type as ReceiptPrintType, key);
      const def = printFieldDef(type, key);
      const next = [...blocks];
      if (def?.scope === 'item') {
        let lastItem = -1;
        next.forEach((b, idx) => {
          if (b.role === 'field' && printFieldDef(type, b.field)?.scope === 'item') lastItem = idx;
        });
        if (lastItem >= 0) next.splice(lastItem + 1, 0, item);
        else next.push(item);
      } else {
        const footerIdx = next.findIndex((b) => b.role === 'footer');
        if (footerIdx >= 0) next.splice(footerIdx, 0, item);
        else next.push(item);
      }
      replace({ type, blocks: next });
      select(item.id);
      preview(false);
      return;
    }
    const role = token as PrintRole;
    const item = block(role, 2, 1, role === 'art' ? 9 : label ? 18 : 68, role === 'art' ? 9 : ['line', 'dash'].includes(role) ? 0.4 : 5, 3, 'left', role === 'custom' ? '新文字' : '');
    item.id = role + '-' + Date.now();
    replace({ type, blocks: [...blocks, item] });
    select(item.id);
    preview(false);
  }
  function shift(delta: number) {
    const next = [...blocks];
    next.splice(index, 1);
    next.splice(index + delta, 0, entry);
    replace({ type, blocks: next });
  }
  function move(e: PointerEvent) {
    const d = drag.current;
    if (!d || !paper.current) return;
    const scale = printWidth(type) / paper.current.getBoundingClientRect().width;
    const edge = type === 'portrait' ? 1 : 0;
    const x = mm(Math.max(edge, Math.min(printWidth(type) - edge - d.entry.w, d.entry.x + (e.clientX - d.x) * scale)));
    const y = mm(Math.max(0, Math.min(frame.height / 8 - d.entry.h, d.entry.y + (e.clientY - d.y) * scale)));
    replace({ type, blocks: d.source.blocks.map((b) => (b === d.entry ? { ...b, x, y } : b)) }, layout === d.source);
  }
  async function save(action: 'save' | 'publish' | 'restore' | 'disable') {
    const messages = { save: '', publish: '发布到本店的' + printTypes[type] + '？', restore: '重新启用上次发布的版式并替换草稿？', disable: '停用已发布版式，恢复内置出单样式？' };
    if (messages[action] && !window.confirm(messages[action])) return;
    await submit(async () => {
      const next = await update({ layout, version: revision.version, action });
      setRevision(next);
      set(next.draft);
      remember([]);
      dirty.current = false;
      say({ save: '草稿已保存', publish: '版式已发布', restore: '已恢复上一版', disable: '已切回内置版式' }[action]);
    });
  }
  function browserPrintCanvas(canvas: HTMLCanvasElement) {
    const src = canvas.toDataURL();
    const win = window.open('', '_blank', 'width=580,height=760');
    if (!win) {
      say('请允许打开试打窗口');
      return;
    }
    const style = win.document.createElement('style');
    style.textContent =
      '@page{size:' +
      (label ? frame.width / 8 : 80) +
      'mm ' +
      (frame.height / 8 + (label ? 0 : 8)) +
      'mm;margin:0}body{margin:0}img{display:block;width:' +
      frame.width / 8 +
      'mm;margin:' +
      (label ? 0 : 4) +
      'mm}';
    win.document.head.append(style);
    const img = win.document.createElement('img');
    img.onload = () => win.print();
    img.src = src;
    win.document.body.append(img);
  }
  function test() {
    const canvas = paper.current?.querySelector('canvas');
    if (!canvas) return;
    if (!label && (macUsbMode === 'on' || (macUsbMode === 'auto' && isMacDesktopBrowser()))) {
      void submit(async () => {
        if (macUsbMode === 'auto') {
          const ready = await probeMacUsbReady(macUsbUrl);
          if (!ready) {
            browserPrintCanvas(canvas);
            return;
          }
        }
        const slip = canvasToMonoSlip(canvas);
        await printSlipsToMacUsb(macUsbUrl, [slip]);
        say('已通过 Mac USB 直连打印试打样张（自适应半切）');
      });
      return;
    }
    browserPrintCanvas(canvas);
  }
  function number(key: 'x' | 'y' | 'w' | 'h' | 'size', name: string, max: number, min = 0) {
    return (
      <label>
        {name}
        <input
          type="number"
          min={min}
          max={max}
          step={0.1}
          value={entry[key]}
          onChange={(e) => {
            const v = Math.max(min, Math.min(max, Number(e.target.value)));
            change(key === 'w' && entry.role === 'qr' ? { w: v, h: v } : { [key]: v });
          }}
        />
      </label>
    );
  }
  return (
    <fieldset className="tp-body" disabled={busy}>
      <div className="tp-row tp-actions">
        <span className="tp-status">
          {revision.published ? '已启用' : '使用内置版式'} · {dirty.current ? '未保存' : revision.version ? '版本 ' + revision.version : '初始版'}
        </span>
        <button
          disabled={!history.length}
          onClick={() => {
            replace(history.at(-1)!, false);
            remember(history.slice(0, -1));
          }}
        >
          <Undo2 />
          撤销
        </button>
        <button onClick={() => replace(originalLayout(type))}>
          <RotateCcw />
          重置草稿
        </button>
        <button disabled={!!issue} onClick={test}>
          <Printer />
          试打样张
        </button>
        <button onClick={() => void save('save')}>
          <Save />
          存草稿
        </button>
        <button className="tp-primary" disabled={!!issue} onClick={() => void save('publish')}>
          <Check />
          发布版式
        </button>
      </div>
      <div className="tp-grid">
        <aside>
          <h3>
            <Layers /> {label ? '图层' : '单据条目'}
          </h3>
          {blocks.map((b) => {
            const isItemField = b.role === 'field' && printFieldDef(type, b.field)?.scope === 'item';
            const name = blockLabel(type, b);
            return (
              <div className="tp-layer-row" key={b.id} data-hidden={b.hidden ? 'true' : undefined}>
                <button
                  className="tp-layer"
                  aria-pressed={b.id === entry.id}
                  data-testid={`print-layer-${b.id}`}
                  onClick={() => {
                    select(b.id);
                    preview(false);
                  }}
                >
                  <GripVertical />
                  <span className="tp-layer-name">{name}</span>
                  {isItemField && <span className="tp-badge-item">明细</span>}
                </button>
                {!label && (
                  <button
                    className="tp-layer-eye"
                    type="button"
                    aria-label={(b.hidden ? '显示' : '隐藏') + name}
                    aria-pressed={!!b.hidden}
                    title={b.hidden ? '点击显示该条目' : '点击隐藏该条目'}
                    data-testid={`print-layer-toggle-${b.id}`}
                    onClick={() => toggleHidden(b)}
                  >
                    {b.hidden ? <EyeOff /> : <Eye />}
                  </button>
                )}
              </div>
            );
          })}
          <select aria-label="添加字段或图层" value="" disabled={blocks.length >= 48} onChange={(e) => insert(e.target.value)} data-testid="print-design-add-layer">
            <option value="" disabled>
              {label ? '＋ 添加图层' : '＋ 添加字段 / 图层'}
            </option>
            {availableFields.length > 0 && (
              <optgroup label="单据字段">
                {availableFields.map((f) => (
                  <option key={f.key} value={'field:' + f.key}>
                    {f.label}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="装饰与固定元素">
              <Options of={['custom', 'art', 'line', 'dash', 'logo'] as const} label={(key) => printNames[key]} />
            </optgroup>
          </select>
        </aside>
        <div className="tp-work">
          <div className="tp-row">
            {printGroupOf(type) === 'drinks' &&
              (['桌台', '房间', '现场'] as const).map((s) => (
                <button key={s} aria-pressed={scene === s} onClick={() => simulate(s)}>
                  {s}
                </button>
              ))}
            {isLegacyCoarse && (
              <button onClick={() => replace(originalLayout(type))} data-testid="print-design-upgrade-granular">
                切换为逐条细粒度版式
              </button>
            )}
            <button aria-pressed={clean} onClick={() => preview(!clean)}>
              {clean ? '继续编辑' : '净版预览'}
            </button>
          </div>
          <div className="tp-stage">
            <div className="tp-sheet" ref={paper} style={{ maxWidth: type === 'portrait' ? 320 : label ? 432 : 384 }}>
              <PaperCanvas layout={layout} values={values} onIssue={warn} />
              {!clean &&
                frame.boxes.map(({ entry: b, left, top, width, height, system }, boxIdx) =>
                  system ? null : (
                    <button
                      className="tp-hit"
                      key={b.id + '-' + boxIdx}
                      aria-label={'选择' + blockLabel(type, b)}
                      aria-pressed={b === entry}
                      data-testid={`print-hit-${b.id}`}
                      style={{
                        left: (left / frame.width) * 100 + '%',
                        top: (top / frame.height) * 100 + '%',
                        width: (width / frame.width) * 100 + '%',
                        height: (height / frame.height) * 100 + '%',
                        cursor: label ? 'move' : 'pointer',
                      }}
                      onPointerDown={(e) => {
                        select(b.id);
                        if (label) {
                          e.currentTarget.setPointerCapture(e.pointerId);
                          drag.current = { x: e.clientX, y: e.clientY, entry: b, source: layout };
                        }
                      }}
                      onPointerMove={move}
                      onLostPointerCapture={() => {
                        drag.current = null;
                      }}
                      onClick={() => select(b.id)}
                    />
                  ),
                )}
            </div>
          </div>
          <small>{label ? frame.width / 8 + ' × ' + frame.height / 8 + ' mm · 拖动字段调整位置' : '80 mm 卷纸 · 点击任意一条信息单独编辑样式、前缀或显示隐藏'}</small>
        </div>
        <aside>
          <h3>
            {blockLabel(type, entry)}
            <span>毫米</span>
          </h3>
          {entryFieldDef?.scope === 'item' && <small>明细条目 · 出单时按实际菜品 / 客人项目逐条重复绘制</small>}
          {!label && (
            <div className="tp-row">
              <button disabled={index === 0} onClick={() => shift(-1)}>
                <ArrowUp />
                上移
              </button>
              <button disabled={index === blocks.length - 1} onClick={() => shift(1)}>
                <ArrowDown />
                下移
              </button>
              <button aria-pressed={!!entry.hidden} onClick={() => toggleHidden(entry)} data-testid="print-inspector-toggle-hidden">
                {entry.hidden ? <Eye /> : <EyeOff />}
                {entry.hidden ? '显示此项' : '隐藏此项'}
              </button>
            </div>
          )}
          <div className="tp-pair">
            {number('x', '左距', 72)}
            {number('y', label ? '顶距' : '段前间距', 70)}
            {number('w', '宽度', 72, 0.25)}
            {entry.role !== 'qr' && number('h', label ? '高度' : '行高', 70, 0.2)}
          </div>
          {entry.role === 'field' && (
            <>
              <label>
                前缀标签
                <input maxLength={80} value={entry.value} placeholder="留空只印内容，支持 {{v}} 占位" data-testid="print-inspector-prefix" onChange={(e) => change({ value: e.target.value })} />
              </label>
              {entry.value.trim() && !entry.value.includes('{{v}}') && (
                <div className="tp-row">
                  <button aria-pressed={!entry.split} onClick={() => change({ split: false })}>
                    紧跟内容
                  </button>
                  <button aria-pressed={!!entry.split} onClick={() => change({ split: true })}>
                    左右分列
                  </button>
                </div>
              )}
            </>
          )}
          {(['custom', 'title', 'footer'].includes(entry.role) || (label && entry.role === 'brand')) && (
            <label>
              {entry.role === 'footer' ? '附加文字' : '文字内容'}
              <input maxLength={80} value={entry.value} onChange={(e) => change({ value: e.target.value })} />
            </label>
          )}
          {textual && (
            <>
              <label>
                字体
                <select value={entry.face} onChange={(e) => change({ face: e.target.value as PrintBlock['face'] })}>
                  <Options of={Object.entries(printFaces)} value={([key]) => key} label={([, name]) => name} />
                </select>
              </label>
              {number('size', '字号', 14, 2)}
              <div className="tp-row">
                {(['left', 'center', 'right'] as const).map((align, i) => (
                  <button key={align} aria-pressed={entry.align === align} onClick={() => change({ align })}>
                    {['居左', '居中', '居右'][i]}
                  </button>
                ))}
              </div>
              <div className="tp-row">
                <button aria-pressed={entry.bold} onClick={() => change({ bold: !entry.bold })}>
                  加粗
                </button>
                <button aria-pressed={entry.invert} onClick={() => change({ invert: !entry.invert })}>
                  黑底白字
                </button>
              </div>
            </>
          )}
          {graphic && (
            <>
              <label className="tp-import">
                <FileImage /> 替换 SVG
                <input
                  type="file"
                  accept=".svg,image/svg+xml"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    await submit(async () => {
                      change({ vector: await readMark(file) });
                    });
                  }}
                />
              </label>
              <small>请导入已转曲的黑白填充路径。</small>
              {entry.vector && (
                <div className="tp-row">
                  <button onClick={() => change({ vector: transformMark(entry.vector!, true) })}>旋转 90°</button>
                  <button onClick={() => change({ vector: transformMark(entry.vector!, false) })}>左右翻转</button>
                </div>
              )}
              {entry.role === 'logo' && entry.vector && <button onClick={() => change({ vector: undefined })}>恢复汤崎标志</button>}
            </>
          )}
          {entry.role === 'qr' && <small>关联「饮品扫码页」。试排使用样例码，未发布资料的饮品留白。</small>}
          {optional && (
            <button
              onClick={() => {
                replace({ type, blocks: blocks.filter((b) => b !== entry) });
                select('');
              }}
            >
              <Trash2 />
              删除图层
            </button>
          )}
        </aside>
      </div>
      <div className="tp-row tp-foot">
        <span role="status">{[notice, issue].filter(Boolean).join(' · ') || (label ? '二维码按饮品匹配，样张不含订单信息。' : '签字、开票等系统信息随实际单据附加。')}</span>
        {revision.previous && <button onClick={() => void save('restore')}>恢复上一版</button>}
        {revision.published && (
          <button disabled={dirty.current} onClick={() => void save('disable')}>
            使用内置版式
          </button>
        )}
      </div>
    </fieldset>
  );
}
