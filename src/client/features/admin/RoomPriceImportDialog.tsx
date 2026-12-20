// 价格表右上角的「导入」（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 6 节，JG10、JG13、JG14、JG24、JG27；5d-3）：
// 选店里这张表 → 预览四块（新建、改了哪些格子、停用哪些、要先改表的）→ 中文房号的建议编号确认了才用（JG14）→ 确认导入（以表为准）。
// 有一处要先改、或有人在用的房要停用 / 换行，整份不写。导入带操作编号：没收到结果的记在本机。
// 店主 2026-12-18「上传如果有问题要流程里解决，而不是跳出流程」：
//   · 有问题的行在框里「在这里改」直接改格子、重新预览（文件不动，改的格子随预览、导入一起发，摘要与审计都带上）；
//   · 上一次没收到结果的就在框里查回、按原内容重新提交或作废（原来要去收起来的「导入导出」页签），没收到结果也不关框；
//   · 「确认导入」灰着时在按钮旁边写还差什么；改完表再选同一个文件也会重新读。
// 店主 2026-12-18（JG55，截图：单间设置第 3 行的区域问题挂到了第一张表第 3 行下面，在那儿怎么改也消不掉）：
//   · 第二张表「单间设置」的问题单独一块「单间设置 · 在这里改」：楼层、区域从空间台账里选（选了别的楼层的区域，楼层跟着改），
//     是 / 否几格下拉；房号写错、第一张表里没有的，选「这一行不导」（这间房的单间设置照系统里的不动）。
import { useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { NO_ZONE, type RoomPriceImportPreview, type RoomPriceTableView, type RoomSettingsFixColumn, type RoomSettingsFixes, type RoomSkuPlan } from '@shared/room-groups';
import { MAX_ROOM_PRICE_FIX_CELL, type RoomPriceTableColumn, type RoomPriceTableFixes } from '@shared/room-price-table';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpPending } from '../../lib/erpPending';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { loadTableFile, type LoadedTable } from '../../lib/import-file';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, ConfirmCheck, Field, Input, Notice, Select } from '../../components/ui';
import { useSpaceLedger } from '../spaces/queries';

const SKU_HOW: Record<RoomSkuPlan['how'], string> = { keep: '沿用', link: '沿用', new: '新发', none: '不进商品库' };

/** 预览、导入都发的改动：去掉没改任何一格的行 */
const sentFixes = <T extends Record<string, object>>(f: T): T => Object.fromEntries(Object.entries(f).filter(([, cols]) => Object.keys(cols).length > 0)) as T;

/** 单间设置「是 / 否」几格：空着的意思 */
const YES_NO_EMPTY: Partial<Record<RoomSettingsFixColumn, string>> = { 餐饮: '空着（跟这一行）', 水吧: '空着（跟这一行）', 果吧: '空着（跟这一行）', 不参加自动排房: '空着（不改）' };

/** 「确认导入」为什么点不了：写在按钮旁边（skills/yuzu-write-path 第 5 节第 4 条；店主 2026-12-18 截图：点了没反应） */
function blockedReason(
  p: RoomPriceImportPreview | null,
  s: { hasFile: boolean; busy: boolean; pending: boolean; needsRepreview: boolean; checked: boolean; floorId: number | null; codes: Record<string, string> },
): string | null {
  if (s.pending) return '上一次导入还没收到结果：先在上面查回、按原内容重新提交或作废';
  if (s.busy) return null;
  if (!s.hasFile) return '先选店里的价格表';
  if (!p) return '这份表没读出来：看上面的提示';
  if (s.needsRepreview) return '改了格子、编号、楼层或不导的行：点「重新预览」';
  if (!p.ok) {
    const n = p.issues.filter((i) => i.level === 'error').length + p.blocked.length;
    const hints: string[] = [];
    // 改好了的行也留在「在这里改」里（看得见改了什么），还有问题的才提示；第二张表的问题不算第一张表的行（JG55）
    const rowHasProblem = (row: number) => p.issues.some((i) => i.level === 'error' && i.row === row) || p.blocked.some((b) => !b.sheet && b.row === row);
    if (p.fixRows.some((r) => rowHasProblem(r.row))) hints.push('有问题的格子在「在这里改」里改');
    if (p.blocked.some((b) => b.sheet && b.row > 0)) hints.push('「单间设置」的问题在「单间设置 · 在这里改」里改，或选「这一行不导」');
    if (p.namedRooms.some((x) => !s.codes[x.name]?.trim())) hints.push('中文房号填上编号');
    if (p.needFloor && s.floorId === null) hints.push('选新建的房放在哪一层');
    // 不落在哪一行上的（表头缺列、表里只有表头）改格子解决不了
    if (p.issues.some((i) => i.level === 'error' && !p.fixRows.some((r) => r.row === i.row))) hints.push('表头或整份的问题要改表后重新选文件');
    if (p.blocked.some((b) => b.reason.includes('有人在用'))) hints.push('有人在用的房要等空出来再导');
    return `还有 ${n} 处要处理（见上面红字）${hints.length ? `：${hints.join('；')}` : ''}，处理完点「重新预览」`;
  }
  if (!s.checked) return '核对过后，勾上「上面都核对过了」';
  return null;
}

function Block({ title, tone = 'ink', children, testId }: { title: string; tone?: 'ink' | 'clay' | 'yuzu'; children: ReactNode; testId: string }) {
  return (
    <section className="space-y-1" data-testid={testId}>
      <h3 className={tone === 'clay' ? 'text-[14px] font-bold text-clay' : 'text-[14px] font-bold text-ink'}>{title}</h3>
      <div className="space-y-0.5 text-[13px] text-ink-2">{children}</div>
    </section>
  );
}

export function RoomPriceImportDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (t: RoomPriceTableView) => void }) {
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const pending = useErpPending(['space_import']);
  const ledger = useSpaceLedger();
  const [file, setFile] = useState<LoadedTable | null>(null);
  const [preview, setPreview] = useState<RoomPriceImportPreview | null>(null);
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [floorId, setFloorId] = useState<number | null>(null);
  const [checked, setChecked] = useState(false);
  /** 在框里改的格子：文件行号 → 列 → 值（店主 2026-12-18，有问题在流程里解决） */
  const [fixes, setFixes] = useState<RoomPriceTableFixes>({});
  /** 第二张表「单间设置」在框里改的格子、选了不导的行（这一张的行号，JG55） */
  const [settingsFixes, setSettingsFixes] = useState<RoomSettingsFixes>({});
  const [settingsSkip, setSettingsSkip] = useState<number[]>([]);
  /** 上一次预览带的编号、楼层与改的格子：改了就要重新预览（摘要跟着变） */
  const [previewedWith, setPreviewedWith] = useState('');
  const [busy, setBusy] = useState<'read' | 'preview' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ticket = useRef(0);
  /** 框的最上面：没收到结果、导入被拒时滚回这里，看得见要处理什么（不只靠一闪而过的提示，UI_CRAFT 第 5 节） */
  const top = useRef<HTMLDivElement>(null);
  const toTop = () => requestAnimationFrame(() => top.current?.scrollIntoView({ block: 'start' }));

  type Inputs = { codes: Record<string, string>; floorId: number | null; fixes: RoomPriceTableFixes; settingsFixes: RoomSettingsFixes; settingsSkip: number[] };
  const run = async (next: Inputs, f = file) => {
    if (!f) return;
    setBusy('preview');
    setError(null);
    setChecked(false);
    try {
      const p = await api.post<RoomPriceImportPreview>('/api/admin/room-price-table/import/preview', { fileName: f.fileName, csv: f.csv, xlsxBase64: f.xlsxBase64, ...next }, { timeoutMs: 60_000 });
      setPreview(p);
      setPreviewedWith(JSON.stringify(next));
      // 中文房号：没填过的先放建议编号（要导入的人勾「编号照这样用」才提交，JG14）
      setCodes((c) => ({ ...Object.fromEntries(p.namedRooms.map((n) => [n.name, n.suggested ?? ''])), ...c }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const choose = async (f: File | undefined) => {
    setFile(null);
    setPreview(null);
    setCodes({});
    setFloorId(null);
    setFixes({});
    setSettingsFixes({});
    setSettingsSkip([]);
    setError(null);
    if (!f) return;
    const t = ++ticket.current;
    setBusy('read');
    try {
      const loaded = await loadTableFile(f);
      if (ticket.current !== t) return;
      setFile(loaded);
      setBusy(null);
      await run({ codes: {}, floorId: null, fixes: {}, settingsFixes: {}, settingsSkip: [] }, loaded);
    } catch (e) {
      if (ticket.current === t) setError(errorMessage(e));
      setBusy(null);
    }
  };
  // 中文房号的编号、楼层、框里改的格子变了：要重新预览（摘要跟着变）
  const sentCodes = preview ? Object.fromEntries(preview.namedRooms.map((n) => [n.name, codes[n.name] ?? ''])) : {};
  const named = preview?.namedRooms ?? [];
  const inputs: Inputs = { codes: sentCodes, floorId, fixes: sentFixes(fixes), settingsFixes: sentFixes(settingsFixes), settingsSkip: [...settingsSkip].sort((a, b) => a - b) };
  const needsRepreview = !!preview && JSON.stringify(inputs) !== previewedWith;
  const setCell = (row: number, col: RoomPriceTableColumn, value: string) => setFixes((f) => ({ ...f, [row]: { ...f[row], [col]: value } }));
  const resetRow = (row: number) =>
    setFixes((f) => {
      const next = { ...f };
      delete next[row];
      return next;
    });
  const setSettingsCell = (row: number, cells: Partial<Record<RoomSettingsFixColumn, string>>) => setSettingsFixes((f) => ({ ...f, [row]: { ...f[row], ...cells } }));
  const resetSettingsRow = (row: number) =>
    setSettingsFixes((f) => {
      const next = { ...f };
      delete next[row];
      return next;
    });
  const toggleSkip = (row: number) => setSettingsSkip((x) => (x.includes(row) ? x.filter((n) => n !== row) : [...x, row]));

  // 没收到结果的那一笔在框里查回了（或按原内容重提成了）：价格表已经变了，按现在的再预览一遍
  const found = () => {
    void qc.invalidateQueries({ queryKey: ['admin', 'room-price-table'] });
    void qc.invalidateQueries({ queryKey: ['room-center'] });
    if (file && preview) void run(inputs);
  };

  const apply = async () => {
    if (!file || !preview) return;
    if (pending.length) {
      toTop();
      return setError('上一次导入还没收到结果：先在上面查回、按原内容重新提交或作废');
    }
    const clientKey = uuid();
    setBusy('apply');
    setError(null);
    try {
      const r = await sendErpOp<{ replayed: boolean; table: RoomPriceTableView }>({
        key: clientKey,
        type: 'space_import',
        url: '/api/admin/room-price-table/import',
        body: { fileName: file.fileName, csv: file.csv, xlsxBase64: file.xlsxBase64, ...inputs, digest: preview.digest, clientKey, storeId: session.store.id },
        summary: `房间价格表 · 以表为准 · ${file.fileName}`,
        staffName: session.staff.displayName,
        // 与预览同一个时限：大店一份几百间，别因为等得久就成了「结果待确认」
        timeoutMs: 60_000,
      });
      onSaved(r.table);
      await qc.invalidateQueries({ queryKey: ['room-center'] });
      toast({ tone: 'success', title: r.replayed ? '这份之前已经导入过了' : `已按《${file.fileName}》导入` });
      onClose();
    } catch (e) {
      // 没收到结果：记在本机，框不关，上面就出「查回 / 按原内容重新提交 / 作废」（原来关框、叫人去收起来的「导入导出」页签找）
      if (e instanceof UncertainError) toTop();
      else if (e instanceof ErpPendingStoreError) setError(e.message);
      else if (e instanceof ApiError && (e.code === 'IMPORT_CHANGED' || e.code === 'IMPORT_INVALID')) {
        // 预览以后变了、或锁里重算有要处理的：照现在的再预览一遍，问题直接列在框里改
        await run(inputs);
        setError(e.message);
        toTop();
      } else {
        setError(e instanceof ApiError ? e.message : errorMessage(e));
        toTop();
      }
    } finally {
      setBusy(null);
    }
  };

  const p = preview;
  const errors = p?.issues.filter((i) => i.level === 'error') ?? [];
  const warns = p?.issues.filter((i) => i.level === 'warn') ?? [];
  const floors = (ledger.data?.floors ?? []).filter((f) => f.active);
  // 单间设置的楼层、区域下拉：空间台账里在用的；区域按楼层分组（选了别的楼层的区域，楼层跟着改）
  const zones = (ledger.data?.zones ?? []).filter((z) => z.active && floors.some((f) => f.id === z.floorId));
  const floorNameOf = (v: string) => (floors.find((f) => f.name.trim() === v) ?? floors.find((f) => f.code.trim().toUpperCase() === v.toUpperCase()))?.name;
  const zoneKey = (floor: string, zone: string) => `${floor}\u0001${zone}`;
  /** 区域下拉现在选的是哪一项：写的楼层上有这个区域的照它，楼层空着、全店只有一个同名的照它；都对不上的原样列出来标「空间台账里没有」 */
  const zoneValue = (floorCell: string, zoneCell: string): { value: string; raw: boolean } => {
    if (!zoneCell || zoneCell === NO_ZONE) return { value: zoneCell, raw: false };
    const fl = floorNameOf(floorCell);
    const same = zones.filter((z) => z.name.trim() === zoneCell);
    const hit = (fl ? same.find((z) => floors.find((f) => f.id === z.floorId)?.name === fl) : undefined) ?? (!floorCell && same.length === 1 ? same[0] : undefined);
    if (!hit) return { value: `raw\u0001${zoneCell}`, raw: true };
    return { value: zoneKey(floors.find((f) => f.id === hit.floorId)!.name, hit.name), raw: false };
  };
  const canApply = !!p && p.ok && !needsRepreview && checked && pending.length === 0 && busy === null;
  const changedRows = new Set(p?.changedCells.map((c) => `${c.group}/${c.name}`) ?? []).size;
  const reason = blockedReason(p, { hasFile: !!file, busy: busy !== null, pending: pending.length > 0, needsRepreview, checked, floorId, codes: sentCodes });
  return (
    <Dialog
      open
      onClose={busy === 'apply' ? () => {} : onClose}
      width="max-w-3xl"
      title="导入价格表"
      description="用店里这张表的格式，以表为准：表里有、系统没有的新建；都有的照表改；系统有、表里没有的停用并标删除。有问题的格子在框里改好再导，有一处没处理整份不写。"
      footer={
        <>
          {reason && (
            <p
              className={`basis-full self-center text-[12.5px] sm:basis-0 sm:flex-1 ${pending.length > 0 || (p && !p.ok) ? 'text-clay' : 'text-ink-3'}`}
              role="status"
              data-testid="rpt-import-blocked-reason"
            >
              {reason}
            </p>
          )}
          <Button variant="ghost" onClick={onClose} disabled={busy === 'apply'}>
            取消
          </Button>
          {needsRepreview ? (
            <Button variant="primary" size="lg" loading={busy === 'preview'} onClick={() => void run(inputs)} data-testid="rpt-import-repreview">
              重新预览
            </Button>
          ) : (
            <Button variant="primary" size="lg" loading={busy === 'apply'} disabled={!canApply} onClick={() => void apply()} data-testid="rpt-import-apply">
              确认导入
            </Button>
          )}
        </>
      }
    >
      <div ref={top} className="scroll-mt-4 space-y-4" data-testid="rpt-import-dialog">
        {pending.length > 0 && (
          <div className="space-y-2" data-testid="rpt-import-pending">
            <p className="text-[13px] font-semibold text-ink">上一次导入还没收到结果：在这里查回、按原内容重新提交或作废，处理完再导这一份（查回已经导好的不用再导）</p>
            <ErpPendingPanel types={['space_import']} onFound={found} />
          </div>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        <Field label="店里的价格表" htmlFor="rpt-import-file" hint="Excel（.xlsx）或 CSV。有问题的格子在下面直接改；改了表再选一次文件（同一个也行）就重新读">
          <input
            id="rpt-import-file"
            type="file"
            accept=".csv,.xlsx,text/csv"
            onChange={(e) => {
              const f = e.target.files?.[0];
              // 清空：改完表再选同一个文件，浏览器也当成新选的、重新读（原来选同一个没反应）
              e.target.value = '';
              void choose(f);
            }}
            disabled={busy !== null}
            className="block w-full text-[13px] text-ink-2"
            data-testid="rpt-import-file"
          />
        </Field>
        {busy === 'preview' && <p className="text-[13px] text-ink-3">正在预览……</p>}
        {p && (
          <div className="space-y-4" aria-live="polite">
            <p className="text-[13px] text-ink-2" data-testid="rpt-import-summary">
              新建 {p.newGroups.length} 个房间类型 / {p.newRows.length} 行 / {p.newRooms.length} 间；改 {changedRows} 行；停用 {p.disabledRows.length} 行 / {p.disabledRooms.length} 间
              {p.restoredRooms.length ? `；恢复 ${p.restoredRooms.length} 间` : ''}
            </p>
            {(errors.length > 0 || p.blocked.length > 0) && (
              <Block title={`要先处理（${errors.length + p.blocked.length} 处）：整份不写`} tone="clay" testId="rpt-import-blocked">
                {errors.map((i, k) => (
                  <p key={`e${k}`}>
                    第 {i.row} 行：{i.message}
                  </p>
                ))}
                {p.blocked.map((b, k) => (
                  // 第二张表的原因里已经写着「单间设置」第几行，不再加第一张表的行号（JG55）
                  <p key={`b${k}`}>{b.row && !b.sheet ? `第 ${b.row} 行：${b.reason}` : b.reason}</p>
                ))}
              </Block>
            )}
            {p.fixRows.length > 0 && (
              <Block title={`在这里改（${p.fixRows.length} 行）：改好点「重新预览」，文件不用动`} tone="clay" testId="rpt-import-fix">
                <div className="space-y-3">
                  {p.fixRows.map((r) => {
                    const msgs = [...errors.filter((i) => i.row === r.row).map((i) => i.message), ...p.blocked.filter((b) => !b.sheet && b.row === r.row).map((b) => b.reason)];
                    const mine = fixes[r.row] ?? {};
                    return (
                      <fieldset key={r.row} className="rounded-lg border border-line bg-card p-3" data-testid={`rpt-fix-row-${r.row}`}>
                        <legend className="px-1 text-[13px] font-semibold text-ink">
                          第 {r.row} 行{r.cells['房间名称'] ? ` · ${r.cells['房间名称']}` : ''}
                        </legend>
                        {msgs.length > 0 ? (
                          msgs.map((m, k) => (
                            <p key={k} className="text-[12.5px] text-clay">
                              {m}
                            </p>
                          ))
                        ) : (
                          <p className="text-[12.5px] text-pine">这一行没问题了</p>
                        )}
                        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                          {p.fixColumns.map((c) => {
                            const id = `rpt-fix-${r.row}-${c}`;
                            return (
                              <Field key={c} label={c} htmlFor={id}>
                                <Input
                                  id={id}
                                  value={mine[c] ?? r.cells[c] ?? ''}
                                  maxLength={MAX_ROOM_PRICE_FIX_CELL}
                                  // 店里的表房间类型是纵向合并格：只有一组的第一行有字，空着就跟上一行同一类
                                  placeholder={c === '房间类型' ? '空着＝跟上一行同一类' : undefined}
                                  onChange={(e) => setCell(r.row, c, e.target.value)}
                                  className={mine[c] !== undefined ? 'bg-yuzu-soft' : undefined}
                                  data-testid={id}
                                />
                              </Field>
                            );
                          })}
                        </div>
                        {Object.keys(mine).length > 0 && (
                          <Button size="sm" variant="ghost" className="mt-2" onClick={() => resetRow(r.row)} data-testid={`rpt-fix-reset-${r.row}`}>
                            这一行照文件
                          </Button>
                        )}
                      </fieldset>
                    );
                  })}
                </div>
              </Block>
            )}
            {p.settingsFixRows.length > 0 && (
              <Block title={`单间设置 · 在这里改（${p.settingsFixRows.length} 行）：改好点「重新预览」，文件不用动`} tone="clay" testId="rpt-import-settings-fix">
                <div className="space-y-3">
                  {p.settingsFixRows.map((r) => {
                    const msgs = p.blocked.filter((b) => b.sheet && b.row === r.row).map((b) => b.reason);
                    const mine = settingsFixes[r.row] ?? {};
                    const skipped = settingsSkip.includes(r.row);
                    const val = (c: RoomSettingsFixColumn) => mine[c] ?? r.cells[c] ?? '';
                    const id = (c: RoomSettingsFixColumn) => `rpt-sfix-${r.row}-${c}`;
                    const tint = (c: RoomSettingsFixColumn) => (mine[c] !== undefined ? 'bg-yuzu-soft' : undefined);
                    const floorCell = val('楼层');
                    const floorKnown = floorNameOf(floorCell);
                    const zone = zoneValue(floorCell, val('区域'));
                    return (
                      <fieldset key={r.row} className="rounded-lg border border-line bg-card p-3" data-testid={`rpt-sfix-row-${r.row}`}>
                        <legend className="px-1 text-[13px] font-semibold text-ink">
                          「单间设置」第 {r.row} 行 · {r.code}
                        </legend>
                        {skipped ? (
                          <p className="text-[12.5px] text-ink-3">这一行不导：{r.code} 的单间设置照系统里的不动</p>
                        ) : msgs.length > 0 ? (
                          msgs.map((m, k) => (
                            <p key={k} className="text-[12.5px] text-clay">
                              {m}
                            </p>
                          ))
                        ) : (
                          <p className="text-[12.5px] text-pine">这一行没问题了</p>
                        )}
                        {!skipped && (
                          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                            {(['显示名', '几人间'] as const).map((c) => (
                              <Field key={c} label={c} htmlFor={id(c)}>
                                <Input
                                  id={id(c)}
                                  value={val(c)}
                                  maxLength={MAX_ROOM_PRICE_FIX_CELL}
                                  placeholder={c === '显示名' ? '空着＝用房号' : '空着＝跟这一行'}
                                  inputMode={c === '几人间' ? 'numeric' : undefined}
                                  onChange={(e) => setSettingsCell(r.row, { [c]: e.target.value })}
                                  className={tint(c)}
                                  data-testid={id(c)}
                                />
                              </Field>
                            ))}
                            <Field label="楼层" htmlFor={id('楼层')}>
                              <Select
                                id={id('楼层')}
                                value={floorKnown ?? floorCell}
                                onChange={(e) => setSettingsCell(r.row, { 楼层: e.target.value })}
                                className={tint('楼层')}
                                data-testid={id('楼层')}
                              >
                                <option value="">空着（不改）</option>
                                {floorCell && !floorKnown && (
                                  <option value={floorCell} disabled>
                                    {floorCell}（空间台账里没有）
                                  </option>
                                )}
                                {floors.map((f) => (
                                  <option key={f.id} value={f.name}>
                                    {f.name}
                                  </option>
                                ))}
                              </Select>
                            </Field>
                            <Field label="区域" htmlFor={id('区域')}>
                              <Select
                                id={id('区域')}
                                value={zone.value}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  if (!v.includes('\u0001')) return setSettingsCell(r.row, { 区域: v });
                                  // 选了某一层的区域：楼层跟着写成那一层（区域属于一层）
                                  const [fl, zn] = v.split('\u0001') as [string, string];
                                  if (fl !== 'raw') setSettingsCell(r.row, { 楼层: fl, 区域: zn });
                                }}
                                className={tint('区域')}
                                data-testid={id('区域')}
                              >
                                <option value="">空着（不改）</option>
                                <option value={NO_ZONE}>{NO_ZONE}</option>
                                {zone.raw && (
                                  <option value={zone.value} disabled>
                                    {val('区域')}（空间台账里没有）
                                  </option>
                                )}
                                {floors
                                  .filter((f) => zones.some((z) => z.floorId === f.id))
                                  .map((f) => (
                                    <optgroup key={f.id} label={f.name}>
                                      {zones
                                        .filter((z) => z.floorId === f.id)
                                        .map((z) => (
                                          <option key={z.id} value={zoneKey(f.name, z.name)}>
                                            {z.name}
                                          </option>
                                        ))}
                                    </optgroup>
                                  ))}
                              </Select>
                            </Field>
                            {(['餐饮', '水吧', '果吧', '不参加自动排房'] as const).map((c) => {
                              const v = val(c);
                              return (
                                <Field key={c} label={c} htmlFor={id(c)}>
                                  <Select id={id(c)} value={v} onChange={(e) => setSettingsCell(r.row, { [c]: e.target.value })} className={tint(c)} data-testid={id(c)}>
                                    <option value="">{YES_NO_EMPTY[c]}</option>
                                    <option value="是">是</option>
                                    <option value="否">否</option>
                                    {v && v !== '是' && v !== '否' && (
                                      <option value={v} disabled>
                                        {v}（要写是或否）
                                      </option>
                                    )}
                                  </Select>
                                </Field>
                              );
                            })}
                          </div>
                        )}
                        <div className="mt-2 flex flex-wrap gap-2">
                          <Button size="sm" variant="secondary" onClick={() => toggleSkip(r.row)} data-testid={`rpt-sfix-skip-${r.row}`}>
                            {skipped ? '这一行还是要导' : '这一行不导'}
                          </Button>
                          {!skipped && Object.keys(mine).length > 0 && (
                            <Button size="sm" variant="ghost" onClick={() => resetSettingsRow(r.row)} data-testid={`rpt-sfix-reset-${r.row}`}>
                              这一行照文件
                            </Button>
                          )}
                        </div>
                      </fieldset>
                    );
                  })}
                </div>
              </Block>
            )}
            {warns.length > 0 && (
              <Block title={`请核对（${warns.length} 处，照导）`} testId="rpt-import-warns">
                {warns.map((i, k) => (
                  <p key={k} className="rounded bg-yuzu-soft px-1.5 text-ink">
                    第 {i.row} 行：{i.message}
                  </p>
                ))}
              </Block>
            )}
            {named.length > 0 && (
              <Block title="中文房号要给编号（中文留作显示名）" testId="rpt-import-named">
                <div className="grid gap-2 sm:grid-cols-2">
                  {named.map((n) => (
                    <Field key={n.name} label={`第 ${n.row} 行「${n.name}」`} htmlFor={`rpt-named-${n.name}`}>
                      <Input
                        id={`rpt-named-${n.name}`}
                        value={codes[n.name] ?? ''}
                        maxLength={8}
                        placeholder={n.suggested ?? '字母开头，如 TQ01'}
                        onChange={(e) => setCodes((c) => ({ ...c, [n.name]: e.target.value.toUpperCase() }))}
                        data-testid={`rpt-named-${n.name}`}
                      />
                    </Field>
                  ))}
                </div>
              </Block>
            )}
            {p.needFloor && (
              <Field label="新建的房放在哪一层" htmlFor="rpt-import-floor" hint="这些房那一行还没有别的房可以照着放、「单间设置」里也没写楼层或区域；写了的照写的放">
                <Select id="rpt-import-floor" value={floorId ?? ''} onChange={(e) => setFloorId(e.target.value ? Number(e.target.value) : null)} data-testid="rpt-import-floor">
                  <option value="">请选</option>
                  {floors.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            {(p.newGroups.length > 0 || p.newRows.length > 0 || p.newRooms.length > 0 || p.restoredRooms.length > 0) && (
              <Block title="新建" testId="rpt-import-new">
                {p.newGroups.length > 0 && <p>房间类型：{p.newGroups.join('、')}</p>}
                {p.newRows.length > 0 && <p>房型：{p.newRows.map((r) => `${r.group} / ${r.name}`).join('、')}</p>}
                {p.newRooms.length > 0 && <p>房间：{p.newRooms.map((r) => (r.displayName ? `${r.displayName}（${r.code}）` : r.code)).join('、')}</p>}
                {p.restoredRooms.length > 0 && <p>恢复原来那一间：{p.restoredRooms.join('、')}</p>}
              </Block>
            )}
            {(p.changedCells.length > 0 || p.movedRooms.length > 0 || p.renamedRooms.length > 0 || p.filledCapacity.length > 0) && (
              <Block title="改了哪些格子" testId="rpt-import-changed">
                {p.changedCells.map((c, k) => (
                  <p key={k}>
                    第 {c.row} 行 {c.group} / {c.name} · {c.field}：<span className="text-ink-3 line-through">{c.before || '（空）'}</span> → {c.after || '（空）'}
                  </p>
                ))}
                {p.movedRooms.map((m) => (
                  <p key={m.code}>
                    {m.code}：{m.from.group || '还没归组'} / {m.from.name} → {m.group} / {m.name}
                  </p>
                ))}
                {p.renamedRooms.map((m) => (
                  <p key={m.code}>
                    {m.code} 显示名：{m.before || '（空）'} → {m.after}
                  </p>
                ))}
                {p.filledCapacity.length > 0 && (
                  <p data-testid="rpt-import-filled-capacity">补人数（原来空着，已设了的不改）：{p.filledCapacity.map((c) => `${c.code} ${c.capacity} 人间`).join('、')}</p>
                )}
              </Block>
            )}
            {p.roomSettings !== null && (
              <Block title={`单间设置改了哪些（第二张表，${new Set(p.roomSettings.filter((c) => !c.fresh).map((c) => c.code)).size} 间）`} testId="rpt-import-settings">
                {!p.roomSettings.some((c) => !c.fresh) && <p className="text-ink-3">已有的房，单间设置跟系统里一样，不改。</p>}
                {p.roomSettings
                  .filter((c) => !c.fresh)
                  .map((c, k) => (
                    <p key={k}>
                      {c.code} · {c.field}：<span className="text-ink-3 line-through">{c.before || '（空）'}</span> → {c.after || '（空）'}
                    </p>
                  ))}
              </Block>
            )}
            {p.roomSettings?.some((c) => c.fresh) && (
              <Block title="新建的房：按第二张表设置" testId="rpt-import-settings-new">
                {p.roomSettings
                  .filter((c) => c.fresh)
                  .map((c, k) => (
                    <p key={k}>
                      {c.code} · {c.field}：<span className="text-ink-3 line-through">{c.before || '（空）'}</span> → {c.after || '（空）'}
                    </p>
                  ))}
              </Block>
            )}
            {(p.disabledGroups.length > 0 || p.disabledRows.length > 0 || p.disabledRooms.length > 0) && (
              <Block title="停用并标删除（表里没有）" tone="clay" testId="rpt-import-disabled">
                {p.disabledGroups.length > 0 && <p>房间类型：{p.disabledGroups.join('、')}</p>}
                {p.disabledRows.length > 0 && <p>房型：{p.disabledRows.map((r) => `${r.group || '还没归组'} / ${r.name}`).join('、')}</p>}
                {p.disabledRooms.length > 0 && <p>房间：{p.disabledRooms.map((r) => r.code).join('、')}</p>}
              </Block>
            )}
            {p.dormantRows && p.dormantRows.length > 0 && (
              // 价格表不列停用着的旧房型，名字却还占着：标删除、名字给表里这一行（原来导入撞名回 500、一直「结果待确认」，店主 2026-12-18）
              <Block title="停用着的同名旧房型：标删除，名字给表里这一行" testId="rpt-import-dormant">
                {p.dormantRows.map((x) => (
                  <p key={x.name}>
                    {x.name}（第 {x.row} 行用这个名字）
                  </p>
                ))}
              </Block>
            )}
            {p.skus.length > 0 && (
              <Block title="商品库编码" testId="rpt-import-skus">
                {p.skus.map((s) => (
                  <p key={`${s.group}/${s.name}`}>
                    {s.group} / {s.name}：{SKU_HOW[s.how]}
                    {s.code ? ` ${s.code}` : ''}
                    {s.from ? `（原价目表「${s.from}」）` : ''}
                  </p>
                ))}
              </Block>
            )}
            {p.skipped.length > 0 && (
              <Block title="跳过的行" testId="rpt-import-skipped">
                {p.skipped.map((s) => (
                  <p key={s.row}>
                    第 {s.row} 行 {s.group} / {s.name}：{s.reason}
                  </p>
                ))}
              </Block>
            )}
            {p.ok && !needsRepreview && (
              <ConfirmCheck checked={checked} onChange={setChecked}>
                上面都核对过了{named.length ? '，中文房号的编号照这样用' : ''}；以这张表为准导入
              </ConfirmCheck>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
