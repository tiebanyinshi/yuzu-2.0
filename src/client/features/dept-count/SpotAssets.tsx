// 盘一处里的设备、虚拟资产（docs/DEPT_ASSETS.md 第 5.2 节）：在的不用点，找不到、坏了、不用了的点一下；不在这一处名单里的设备扫码加进来。

import { useState } from 'react';
import { ScanLine, X } from 'lucide-react';
import { VIRTUAL_SPOT, type CountAsset, type CountAssetState, type CountSpotDetail } from '@shared/dept-count';
import { errorMessage } from '../../lib/api';
import { composing } from '../../lib/keymap';
import { cn } from '../../lib/utils';
import { Badge, Button, Card, IconButton, Input } from '../../components/ui';
import { findAsset, type SpotDraft } from './queries';

type Mark = SpotDraft['marks'][string];
const keyOf = (a: Pick<CountAsset, 'kind' | 'id'>) => `${a.kind}-${a.id}`;
const FIXED: [Mark['state'], string][] = [
  ['here', '在'],
  ['missing', '找不到'],
  ['broken', '坏了'],
];
const VIRTUAL: [Mark['state'], string][] = [
  ['here', '在用'],
  ['unused', '不用了'],
];
export const ASSET_STATE_LABELS: Record<CountAssetState, string> = { here: '在', missing: '找不到', broken: '坏了', unused: '不用了', left: '没盘到' };

export function useSpotAssets(data: CountSpotDetail, draft: SpotDraft) {
  const listed = new Set(data.assets.map(keyOf));
  const scanned = draft.scanned.filter((a) => !listed.has(keyOf(a)));
  const list = [...data.assets, ...scanned];
  const markOf = (a: CountAsset): Mark | null => draft.marks[keyOf(a)] ?? (a.mark && a.mark.state !== 'left' ? { state: a.mark.state, note: a.mark.note } : null);
  /** 没点过的：盘完时算「在」 */
  const unmarked = list.filter((a) => a.mine && !markOf(a));
  /** 这次点过、还没存的 */
  const touched = list.filter((a) => draft.marks[keyOf(a)]);
  return {
    list,
    scanned,
    markOf,
    unmarked,
    touched,
    draft,
    body: (done: boolean) => [
      ...touched.map((a) => ({ kind: a.kind, id: a.id, state: draft.marks[keyOf(a)]!.state, note: draft.marks[keyOf(a)]!.note.trim() })),
      ...(done ? unmarked.map((a) => ({ kind: a.kind, id: a.id, state: 'here' as const, note: '' })) : []),
    ],
  };
}

export function SpotAssets({ spotId, deptId, assets, onChange }: { spotId: number; deptId: number | null; assets: ReturnType<typeof useSpotAssets>; onChange: (p: Partial<SpotDraft>) => void }) {
  const { draft, list, scanned, markOf } = assets;
  const virtual = spotId === VIRTUAL_SPOT;
  const [no, setNo] = useState('');
  const [finding, setFinding] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const mark = (a: CountAsset, m: Mark) => onChange({ marks: { ...draft.marks, [keyOf(a)]: m } });
  const add = async () => {
    const code = no.trim();
    if (!code || finding) return;
    setFinding(true);
    setHint(null);
    try {
      const known = list.find((a) => a.no.toUpperCase() === code.toUpperCase());
      if (known) mark(known, { state: 'here', note: '' });
      else {
        const a = await findAsset(code);
        const mine = a.departmentId === deptId;
        const card: CountAsset = {
          kind: 'fixed',
          id: a.id,
          no: a.no,
          name: a.name,
          detail: [a.keeper, a.location].filter(Boolean).join(' · '),
          spotId,
          mine,
          otherDepartment: mine ? null : (a.departmentName ?? '没有写部门'),
          mark: null,
          status: 'in_use',
          resolution: null,
          resolveNote: '',
          scrap: null,
        };
        onChange({ scanned: [...draft.scanned, card], marks: { ...draft.marks, [keyOf(card)]: { state: 'here', note: '' } } });
      }
      setNo('');
    } catch (e) {
      setHint(errorMessage(e));
    } finally {
      setFinding(false);
    }
  };
  if (virtual && list.length === 0) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-[14px] font-bold">{virtual ? '还在用吗' : '设备'}</h2>
      {list.length > 0 && (
        <Card className="overflow-hidden">
          <p className="border-b border-line bg-paper-2/60 px-4 py-2 text-[12.5px] text-ink-2">{virtual ? '还在用的不用点，不用了的点一下。' : '在的不用点，找不到、坏了的点一下。'}</p>
          <ul className="divide-y divide-line/70" data-testid="count-assets">
            {list.map((a) => {
              const m = markOf(a);
              const added = scanned.some((s) => s.id === a.id && s.kind === a.kind);
              return (
                <li key={keyOf(a)} className="space-y-2 px-4 py-2.5" data-testid={`count-asset-${a.no}`}>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <div className="min-w-0 flex-1 basis-40">
                      <p className="text-[14px] font-bold [overflow-wrap:anywhere]">
                        {a.name}
                        {a.otherDepartment && (
                          <Badge tone="yuzu" className="ml-2">
                            {a.otherDepartment}的
                          </Badge>
                        )}
                      </p>
                      <p className="text-[12.5px] text-ink-3 [overflow-wrap:anywhere]">
                        <span className="num">{a.no}</span>
                        {a.detail && ` · ${a.detail}`}
                      </p>
                    </div>
                    <div role="group" aria-label={`${a.name}的情况`} className="ml-auto flex shrink-0 gap-1.5">
                      {(a.otherDepartment ? FIXED.slice(0, 1) : virtual ? VIRTUAL : FIXED).map(([state, label]) => (
                        <button
                          key={state}
                          type="button"
                          aria-pressed={m?.state === state}
                          onClick={() => mark(a, { state, note: m?.state === state ? m.note : '' })}
                          className={cn(
                            'min-h-11 rounded-md border px-3 text-[13px] font-semibold whitespace-nowrap transition-colors',
                            m?.state === state ? (state === 'here' ? 'border-pine bg-pine text-paper' : 'border-clay bg-clay text-paper') : 'border-line-strong bg-card text-ink-2 hover:border-ink-3',
                          )}
                        >
                          {label}
                        </button>
                      ))}
                      {added && (
                        <IconButton
                          label={`去掉${a.name}`}
                          onClick={() => {
                            const { [keyOf(a)]: _gone, ...marks } = draft.marks;
                            onChange({ scanned: draft.scanned.filter((s) => s.id !== a.id), marks });
                          }}
                        >
                          <X className="size-4" />
                        </IconButton>
                      )}
                    </div>
                  </div>
                  {m && m.state !== 'here' && (
                    <Input
                      value={m.note}
                      maxLength={100}
                      placeholder="说一句情况（选填）"
                      aria-label={`${a.name}的说明`}
                      className="h-10 text-[13px]"
                      onChange={(e) => mark(a, { ...m, note: e.target.value })}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      {!virtual && (
        <div>
          <div className="flex gap-2">
            <Input
              value={no}
              maxLength={40}
              placeholder="扫设备标签，或输编号"
              aria-label="扫设备标签，或输编号"
              onChange={(e) => setNo(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || composing(e)) return;
                e.preventDefault();
                void add();
              }}
              data-testid="count-asset-scan"
            />
            <Button variant="secondary" loading={finding} icon={<ScanLine className="size-4" />} onClick={() => void add()}>
              加上
            </Button>
          </div>
          <p className={cn('mt-1 text-[12.5px]', hint ? 'font-semibold text-clay' : 'text-ink-3')}>{hint ?? '名单里没有、但在这里看到的设备，扫一下就记到这里。'}</p>
        </div>
      )}
    </section>
  );
}
