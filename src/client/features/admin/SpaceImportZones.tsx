// 空间台账导入《房间列表》《台位与价格》时每组房间（同一个房型、同一层）放进哪个区域（店主 2026-12-13，TZ13）：
// 系统先认（这个房型已有的房间在的区、名字对得上的「SPA房 → SPA区」、推测的），认出来的照认出来的放、可以改；
// 认不出来的由导入的人选：已有的区域、新建一个（导入时建在那一层，名字先填好可改）、先不分（导入以后在「楼层与区域」里再分）。
// 没选完不能导入。

import { ZONE_HOW_LABELS, type SpaceZoneChoice, type SpaceZoneGroup } from '@shared/space-import';
import { MAX_ZONE_NAME } from '@shared/spaces';
import { cn } from '../../lib/utils';
import { Badge, Button, Input, Select } from '../../components/ui';
import { optionList } from './formParts';

/** 导入的人给一组选的：已有的区域、新建（名字）、先不分 */
export type ZonePick = { zoneId: number } | { newZone: string } | { later: true };
export type ZonePicks = Record<string, ZonePick>;

/** 一组最后的选择：选过的照选的；没选过、认出来的照认出来的；都没有为 null */
export const pickOf = (g: SpaceZoneGroup, picks: ZonePicks): ZonePick | null => picks[g.key] ?? (g.zoneId !== null ? { zoneId: g.zoneId } : null);

/** 还没选区域的几组 */
export const missingZones = (groups: readonly SpaceZoneGroup[], picks: ZonePicks) =>
  groups.filter((g) => pickOf(g, picks) === null || ('newZone' in pickOf(g, picks)! && !(pickOf(g, picks) as { newZone: string }).newZone.trim()));

/** 提交给服务端的选择：每组都带上 */
export function zoneChoicesOf(groups: readonly SpaceZoneGroup[], picks: ZonePicks): SpaceZoneChoice[] {
  return groups.map((g) => {
    const p = pickOf(g, picks);
    if (!p) return { key: g.key, later: true };
    if ('zoneId' in p) return { key: g.key, zoneId: p.zoneId };
    if ('newZone' in p) return { key: g.key, newZone: p.newZone.trim() };
    return { key: g.key, later: true };
  });
}

const valueOf = (p: ZonePick | null) => (!p ? '' : 'zoneId' in p ? `z${p.zoneId}` : 'newZone' in p ? 'new' : 'later');

export function SpaceImportZones({ groups, picks, onChange, disabled }: { groups: readonly SpaceZoneGroup[]; picks: ZonePicks; onChange: (next: ZonePicks) => void; disabled?: boolean }) {
  if (groups.length === 0) return null;
  const sure = groups.filter((g) => g.zoneId !== null).length;
  const missing = missingZones(groups, picks);
  const set = (key: string, p: ZonePick) => onChange({ ...picks, [key]: p });
  return (
    <div className="space-y-2 rounded-lg border border-line bg-paper-2/40 p-3" data-testid="space-import-zones">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
        <span className="font-semibold">区域</span>
        <span className="text-ink-3">
          认出来 <b className="num text-ink">{sure}</b> 组，要你选 <b className="num text-ink">{groups.length - sure}</b> 组；认出来的也可以改
        </span>
        {missing.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            disabled={disabled}
            onClick={() => onChange({ ...picks, ...Object.fromEntries(missing.map((g) => [g.key, { later: true } as const])) })}
            data-testid="space-import-zones-later"
          >
            没选的都先不分
          </Button>
        )}
      </div>
      <ul className="divide-y divide-line/70 rounded-md border border-line bg-card">
        {groups.map((g) => {
          const p = pickOf(g, picks);
          const need = missing.some((m) => m.key === g.key);
          return (
            <li key={g.key} className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 text-[13px]', need && 'bg-yuzu-tint/40')} data-testid={`space-import-zone-${g.key}`}>
              <div className="min-w-0 flex-1 basis-60">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{g.type}</span>
                  <span className="text-ink-2">{g.floorName}</span>
                  <span className="num text-[12px] text-ink-3">{g.rooms.length} 台</span>
                  {g.how && <Badge tone={g.how === 'guess' ? 'yuzu' : 'pine'}>{ZONE_HOW_LABELS[g.how]}</Badge>}
                  {g.zoneId === null && <Badge tone="clay">没认出来</Badge>}
                </div>
                <p className="num mt-0.5 truncate text-[12px] text-ink-3" title={g.rooms.join('、')}>
                  {g.rooms.slice(0, 12).join('、')}
                  {g.rooms.length > 12 ? '…' : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  fullWidth={false}
                  className="min-w-40"
                  aria-label={`${g.type}（${g.floorName}）放进哪个区域`}
                  value={valueOf(p)}
                  disabled={disabled}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === 'new') set(g.key, { newZone: g.suggestName });
                    else if (v === 'later') set(g.key, { later: true });
                    else if (v.startsWith('z')) set(g.key, { zoneId: Number(v.slice(1)) });
                  }}
                  data-testid={`space-import-zone-select-${g.key}`}
                >
                  <option value="" disabled>
                    选区域…
                  </option>
                  {optionList(g.options, (o) => [`z${o.id}`, o.name])}
                  <option value="new">新建分区…</option>
                  <option value="later">先不分（导入后再分）</option>
                </Select>
                {p && 'newZone' in p && (
                  <Input
                    className="w-36"
                    fullWidth={false}
                    maxLength={MAX_ZONE_NAME}
                    aria-label={`新区域的名字（${g.floorName}）`}
                    value={p.newZone}
                    disabled={disabled}
                    invalid={!p.newZone.trim()}
                    onChange={(e) => set(g.key, { newZone: e.target.value })}
                    data-testid={`space-import-zone-new-${g.key}`}
                  />
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {groups.some((g) => pickOf(g, picks) && 'later' in pickOf(g, picks)!) && <p className="text-[12px] text-ink-3">先不分的：已有的房间区域不动，新房间不分区，导入以后在「楼层与区域」里再分。</p>}
    </div>
  );
}
