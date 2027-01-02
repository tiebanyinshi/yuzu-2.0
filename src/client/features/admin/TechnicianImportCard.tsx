// 网页导入技师（8.2.2，docs/V8222_TECHNICIANS.md 第 8 节；MC1 支持选填「可做项目分类」与导入后一键按分类补配技能；
// 2027-01-02 店主取消技师星级，并在门店「技师管理 → 技师名册」新增弹窗入口与填写说明）：
// 上传 Excel / CSV，自动认表头，先预览逐行核对，有一处问题一行都不写。
// 再导一次同一份文件结果一样（都是「不变」）；结果不明时重新预览就看得出导没导进去（导进去了的都是「不变」）。

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, Check, Download, FileSearch, FileUp } from 'lucide-react';
import type { ItemRoomGroupsAdmin } from '@shared/item-room-groups';
import { TECH_IMPORT_ACTION_LABELS, type TechnicianImportPreview } from '@shared/technician-import-web';
import { api, errorMessage } from '../../lib/api';
import { useTableImport } from '../../lib/useTableImport';
import { cn } from '../../lib/utils';
import { DataTable } from '../../components/DataTable';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, SectionTitle, Segmented } from '../../components/ui';
import { useTechAdminRefresh } from '../technicians/queries';

function ImportGuideBox() {
  return (
    <div className="mt-3 rounded-lg border border-line bg-paper-2/60 p-3.5 text-[12.5px] leading-relaxed text-ink-2" data-testid="technician-import-guide">
      <p className="font-bold text-ink">批量导入填写说明（支持 .xlsx / .csv，单次最多 1,000 人）</p>
      <ul className="mt-1.5 list-disc space-y-1 pl-4">
        <li>
          <span className="font-semibold text-ink">必填项（仅 3 项）：</span>
          工号（1–6 位字母或数字，保存后不可改）、姓名（1–16 字）、性别（新技师必填；表里未写时可在下方统一选「女」或「男」）。
        </li>
        <li>
          <span className="font-semibold text-ink">选填项（均可留空或直接删列）：</span>
          花名、电话（11 位）、组别（无则自动新建）、身高（100–230 厘米）、体重（30–200 公斤，写「斤」自动折半）、技师等级（专业 / 资深，不填默认专业）、入职日期、可做项目分类（须与「价目与套餐 →
          项目分类」名称一致，多个用顿号或逗号隔开）。
        </li>
        <li>
          <span className="font-semibold text-ink">留空原则：</span>
          没有的信息请<span className="font-semibold text-ink">保持空白单元格</span>，不要填「无」「暂无」或「-」，否则会被判为格式错误。旧表格里残留的「星级」列会自动忽略。
        </li>
        <li>
          <span className="font-semibold text-ink">已有工号与技能补配：</span>
          工号已存在时仅更新表里非空且有变化的花名、电话、组别、身高、体重及追加可做项目分类（不改姓名、性别、等级、入职日期；留空不清空原值）。未填「可做项目分类」的新技师导入后暂未开通技能，可在导入完成后一键按分类补配。
        </li>
      </ul>
    </div>
  );
}

function TechnicianImportBody({ embedded = false }: { embedded?: boolean }) {
  const toast = useToast();
  const refreshTech = useTechAdminRefresh();
  const { file, preview, setPreview, busy, setBusy, error, setError, choose, runPreview: previewWith } = useTableImport<TechnicianImportPreview>();
  const [gender, setGender] = useState<'none' | 'female' | 'male'>('none');
  const [gradeMap, setGradeMap] = useState('');
  const [showGuide, setShowGuide] = useState(embedded);
  const [pickedGroupIds, setPickedGroupIds] = useState<number[]>([]);
  const [assignBusy, setAssignBusy] = useState(false);
  const [assignedDone, setAssignedDone] = useState(false);
  const unskilledIds = preview?.applied ? (preview.createdUnskilledIds ?? []) : [];
  const groupsQuery = useQuery({
    queryKey: ['admin', 'item-room-groups'],
    queryFn: () => api.get<ItemRoomGroupsAdmin>('/api/admin/item-room-groups'),
    enabled: unskilledIds.length > 0,
  });
  const body = () => ({ fileName: file!.fileName, csv: file!.csv, xlsxBase64: file!.xlsxBase64, defaultGender: gender === 'none' ? null : gender, gradeMap: gradeMap.trim() });

  const runPreview = () => {
    setPickedGroupIds([]);
    setAssignedDone(false);
    return previewWith(() => api.post<TechnicianImportPreview>('/api/admin/technicians/import/preview', body()));
  };
  const apply = async () => {
    if (!file || !preview) return;
    setBusy('apply');
    setError(null);
    setPickedGroupIds([]);
    setAssignedDone(false);
    try {
      const r = await api.post<TechnicianImportPreview>('/api/admin/technicians/import', { ...body(), planHash: preview.planHash });
      setPreview(r);
      refreshTech();
      toast({ tone: 'success', title: `已导入：新建 ${r.create} 位、更新 ${r.update} 位`, body: `不变 ${r.same} 位${r.groupsCreated.length ? `，新建分组 ${r.groupsCreated.join('、')}` : ''}` });
    } catch (e) {
      // 结果不明也不要紧：重新预览就看得出导没导进去（导进去了的都是「不变」），原样再导结果一样
      setError(`${errorMessage(e)}（请重新预览核对：已经导进去的会显示「不变」）`);
    } finally {
      setBusy(null);
    }
  };

  const assignSkills = async () => {
    if (unskilledIds.length === 0 || pickedGroupIds.length === 0) return;
    setAssignBusy(true);
    setError(null);
    try {
      const res = await api.post<{ updated: number; itemCount: number }>('/api/admin/technicians/assign-categories', {
        technicianIds: unskilledIds,
        groupIds: pickedGroupIds,
      });
      setAssignedDone(true);
      refreshTech();
      toast({ tone: 'success', title: `已为 ${res.updated} 位新技师补配 ${res.itemCount} 项单品技能` });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setAssignBusy(false);
    }
  };

  const headerActions = (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => setShowGuide((v) => !v)}
        aria-expanded={showGuide}
        data-testid="technician-import-guide-toggle"
        className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-semibold text-ink-2 hover:border-pine hover:text-pine"
      >
        <BookOpen className="size-4" />
        {showGuide ? '收起说明' : '填写说明'}
      </button>
      <a
        href="/api/admin/technicians/import-template.csv"
        className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-semibold text-ink-2 hover:border-pine hover:text-pine"
        data-testid="technician-import-template"
      >
        <Download className="size-4" /> 下载模板
      </a>
    </div>
  );

  const can = preview && preview.errors.length === 0 && !preview.applied && preview.create + preview.update > 0;
  return (
    <>
      {embedded ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[12.5px] text-ink-3">仅工号、姓名、新技师性别必填，其余列均可留空或删去；表头前有说明行也认。</p>
          {headerActions}
        </div>
      ) : (
        <>
          <SectionTitle aside={headerActions}>导入技师（Excel / CSV）</SectionTitle>
          <p className="mt-1 text-[12.5px] text-ink-3">
            认得的表头：工号（技师号）、姓名、花名（昵称）、性别、电话（手机、手机号）、组别、身高、体重、技师等级、入职日期、可做项目分类（选填，多个分类用顿号/逗号隔开，按当前在用单品展开写入）；表头前面有说明行也认。
            工号已有的只更新表里有值、和名册不一样的花名、电话、组别、身高、体重；姓名、性别、等级不改。未填「可做项目分类」的新建技师默认暂未开通技能（0
            项），导入完成后可一键按分类补配。有一处问题一行都不写。
          </p>
        </>
      )}
      {showGuide && <ImportGuideBox />}
      <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
        <Field label="文件">
          <label className="relative inline-flex h-10 cursor-pointer items-center gap-2 rounded-md border border-line-strong px-3 text-[13px] font-semibold text-ink-2 hover:border-pine">
            <FileUp className="size-4" />
            {file ? file.fileName : busy === 'read' ? '读取中…' : '选择文件'}
            <input type="file" accept=".xlsx,.csv,text/csv" className="sr-only" onChange={(e) => void choose(e.target.files?.[0])} data-testid="technician-import-file" />
          </label>
        </Field>
        <Field label="表里没写性别的新技师按">
          <Segmented
            ariaLabel="没写性别的按"
            value={gender}
            onChange={(v) => {
              setGender(v);
              setPreview(null);
            }}
            options={[
              { value: 'none', label: '要补上' },
              { value: 'female', label: '女' },
              { value: 'male', label: '男' },
            ]}
          />
        </Field>
        <Field label="等级对照（选填）" htmlFor="tech-import-grade" hint="旧系统「技师等级」列写法不同时，如：一星=专业,五星=资深（本系统等级只有专业、资深两档）">
          <Input
            id="tech-import-grade"
            value={gradeMap}
            maxLength={300}
            onChange={(e) => {
              setGradeMap(e.target.value);
              setPreview(null);
            }}
          />
        </Field>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" icon={<FileSearch className="size-4" />} disabled={!file} loading={busy === 'preview'} onClick={() => void runPreview()} data-testid="technician-import-preview">
          预览
        </Button>
        <Button variant="primary" disabled={!can} loading={busy === 'apply'} onClick={() => void apply()} data-testid="technician-import-apply">
          确认导入
        </Button>
      </div>
      {error && <Notice tone="error" title={error} className="mt-3" />}
      {preview && (
        <div className="mt-4 space-y-3" data-testid="technician-import-result">
          <p className="text-[13px] text-ink-2">
            {preview.applied ? '已导入：' : '预览：'}表里 {preview.total} 行，新建 {preview.create}、更新 {preview.update}、不变 {preview.same}
            {preview.groupsCreated.length > 0 && `；新建分组 ${preview.groupsCreated.join('、')}`}
            {preview.groupsReactivated.length > 0 && `；重新启用 ${preview.groupsReactivated.join('、')}`}
          </p>
          {!preview.applied && (preview.unskilledNewCount ?? 0) > 0 && (
            <Notice tone="warning" title={`有 ${preview.unskilledNewCount} 位新建技师未填「可做项目分类」，导入后暂未开通技能（0 项）`} data-testid="technician-import-unskilled-warn">
              导入后这些技师默认无法被派钟；可先在表格里补填「可做项目分类」列，或在导入完成后使用下方「按分类一键补配技能」。
            </Notice>
          )}
          {preview.applied && unskilledIds.length > 0 && !assignedDone && (
            <div className="space-y-2.5 rounded-lg border border-ember/40 bg-ember-soft/30 p-3.5" data-testid="technician-import-assign-box">
              <p className="text-[13.5px] font-semibold text-ink">有 {unskilledIds.length} 位新导入技师尚未配置技能（0 项，暂不可派钟）：勾选项目分类后可一键展开当前在用单品写入技能</p>
              <div className="flex flex-wrap gap-2">
                {(groupsQuery.data?.groups ?? []).map((g) => {
                  const on = pickedGroupIds.includes(g.id);
                  return (
                    <button
                      key={g.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setPickedGroupIds((cur) => (on ? cur.filter((x) => x !== g.id) : [...cur, g.id]))}
                      data-testid={`import-assign-group-${g.id}`}
                      className={cn(
                        'inline-flex h-9 items-center gap-1 rounded-full border px-3 text-[13px] font-semibold transition-colors',
                        on ? 'border-pine bg-pine-tint text-pine' : 'border-line-strong bg-card text-ink-2 hover:border-pine',
                      )}
                    >
                      {on && <Check className="size-3.5" aria-hidden />}
                      {g.name}
                      <span className="num text-[12px] font-normal text-ink-3">({g.items})</span>
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="primary" loading={assignBusy} disabled={pickedGroupIds.length === 0} onClick={() => void assignSkills()} data-testid="technician-import-assign-btn">
                  一键为这 {unskilledIds.length} 位技师补配所选分类技能
                </Button>
                <span className="text-[12px] text-ink-3">也可稍后在「技师名册」逐位精细勾选单品</span>
              </div>
            </div>
          )}
          {preview.errors.length > 0 && (
            <Notice tone="error" title={`有 ${preview.errors.length} 行要改，一行都不会导入`}>
              <ul className="mt-1 space-y-0.5 text-[12.5px]">
                {preview.errors.slice(0, 50).map((e) => (
                  <li key={`${e.line}-${e.message}`}>
                    第 {e.line} 行：{e.message}
                  </li>
                ))}
              </ul>
            </Notice>
          )}
          <DataTable
            variant="plain"
            rows={preview.rows}
            rowKey={(r) => r.line}
            className="relative max-h-80 overflow-auto"
            columns={[
              { key: 'line', header: '行', numeric: true, cell: (r) => r.line },
              { key: 'no', header: '工号', cell: (r) => <span className="num font-bold">{r.techNo}</span> },
              { key: 'name', header: '姓名', cell: (r) => r.name },
              {
                key: 'action',
                header: '做什么',
                cell: (r) => <Badge tone={r.action === 'create' ? 'pine' : r.action === 'update' ? 'lake' : 'neutral'}>{TECH_IMPORT_ACTION_LABELS[r.action]}</Badge>,
              },
              {
                key: 'changes',
                header: '内容',
                cell: (r) => (
                  <>
                    {r.changes.join('；')}
                    {r.notes.length > 0 && <span className="block text-ink-3">{r.notes.join('；')}</span>}
                  </>
                ),
              },
            ]}
          />
        </div>
      )}
    </>
  );
}

export function TechnicianImportCard() {
  return (
    <Card className="p-5" data-testid="technician-import">
      <TechnicianImportBody />
    </Card>
  );
}

/** 门店「技师管理 → 技师名册」弹出的批量导入对话框（与后台导入卡片共用同一套预览与写入逻辑） */
export function TechnicianImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="批量导入技师名册"
      description="上传 Excel / CSV 先预览逐行核对，有一处问题一行都不写；可先下载官方模板按说明填写。"
      width="max-w-4xl"
      footer={
        <Button variant="secondary" size="lg" onClick={onClose}>
          关闭
        </Button>
      }
    >
      <div data-testid="technician-import-dialog">
        <TechnicianImportBody embedded />
      </div>
    </Dialog>
  );
}
