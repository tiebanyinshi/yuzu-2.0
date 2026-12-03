/**
 * 发卡台「手牌」视图的「全部」页签：整页手牌板与筛选（店主 2026-12-02，docs/FRONTLINE_MERGE.md 第 3 节）。
 * 全店的牌按分区、柜型（普通柜按区、VIP 柜按等级）排开：在店的是带客人、在店时长、挂账、色标的卡片，空闲 / 锁定 / 暂停维修的是小标签；
 * 可以按分区、状态筛。卡片和小标签用旧版发卡台那一份（frontdesk/parts），不另写。
 * 点一张等于敲了它的牌号（页面的 sense）：在店的打开客人卡，空闲的进这一单，锁着、停用的只写原因。
 * 旧版点锁定的牌会直接打开解锁框，这一条店主定了不补（解锁在页头「锁牌 / 解锁」）。
 */
import { memo, useMemo, useState } from 'react';
import { tagIssuable, ZONE_LABELS, type BoardTag, type FrontdeskBoard, type TagZone } from '@shared/frontdesk';
import { Segmented } from '../../components/ui';
import { groupTags as byKind, TagCard, TagChip, VipChip, ZoneChip } from '../frontdesk/parts';
import { BOARD_STATUSES, boardShows, boardZones, type BoardStatus } from './issueDeskModel';

const inStoreOf = (list: readonly BoardTag[]) => list.reduce((n, t) => (t.visit ? n + 1 : n), 0);

export function IssueDeskBoard({
  tags,
  stats,
  now,
  mine,
  cardId,
  companions,
  sense,
}: {
  tags: BoardTag[];
  stats: FrontdeskBoard['stats'] | undefined;
  now: number;
  /** 这一单里的牌（描黄边） */
  mine: Set<string>;
  /** 客人卡开着的那一位、和他同一组的（描绿边） */
  cardId: number | null;
  companions: ReadonlySet<number>;
  sense: (raw: string) => Promise<unknown>;
}) {
  const [zone, setZone] = useState<'all' | TagZone>('all');
  const [status, setStatus] = useState<BoardStatus>('all');
  const zones = useMemo(() => boardZones(tags), [tags]);
  // 每个分区：在店几位 / 共几张；每一组的「在店 · 空闲 / 总」按这一组全部的牌算（不跟着状态筛选变）
  const sections = useMemo(() => {
    const out = [];
    for (const z of zones) {
      if (zone !== 'all' && z !== zone) continue;
      const pool = tags.filter((t) => t.zone === z);
      const whole = new Map(byKind(pool).map((g) => [g.key, g.tags]));
      const groups = byKind(pool.filter((t) => boardShows(t, status)));
      if (groups.length) out.push({ zone: z, used: inStoreOf(pool), total: pool.length, groups: groups.map((g) => ({ ...g, whole: whole.get(g.key) ?? g.tags })) });
    }
    return out;
  }, [tags, zones, zone, status]);
  const zoneOptions = [{ value: 'all' as const, label: '全部分区' }, ...zones.map((z) => ({ value: z, label: `${ZONE_LABELS[z].title} ${stats?.inStoreByZone[z] ?? ''}` }))];
  return (
    <div data-testid="issue-board">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented size="sm" ariaLabel="分区" value={zone} onChange={setZone} options={zoneOptions} />
        <Segmented size="sm" ariaLabel="状态" value={status} onChange={setStatus} options={BOARD_STATUSES} />
      </div>
      {sections.length === 0 && <p className="text-[12.5px] text-ink-3">没有符合筛选的手牌。</p>}
      {sections.map((s) => (
        <section key={s.zone} aria-label={`${ZONE_LABELS[s.zone].title}区`} className="mb-5">
          <h3 className="sticky top-0 z-10 mb-2 flex items-center gap-2 bg-card/95 py-1.5 backdrop-blur">
            <ZoneChip zone={s.zone} size="md" />
            <span className="num text-[12.5px] font-semibold text-ink-3">
              在店 <b className="text-ink">{s.used}</b> / {s.total}
            </span>
          </h3>
          {s.groups.map((g) => (
            <div key={g.key} data-testid={`tag-group-${s.zone}-${g.key}`} className="mb-3.5">
              <p className="mb-1.5 flex items-center gap-2 text-[12px] font-semibold text-ink-3">
                {g.kind === 'vip' ? <VipChip level={g.vipLevel!} size="md" /> : <span className="text-[12.5px] font-bold text-ink-2">{g.area ? `${g.area} 区` : '普通柜'}</span>}
                <span className="num">
                  在店 {inStoreOf(g.whole)} · 空闲 {g.whole.filter(tagIssuable).length} / {g.whole.length}
                </span>
              </p>
              <BoardGroup list={g.tags} now={now} matched={matchedIn(g.tags, mine)} cardId={cardId} companions={companions} sense={sense} />
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

/** 这一组里进了这一单的牌号，拼成一串：一单里的牌变了，只有牌号串变了的那几组重画 */
const matchedIn = (list: readonly BoardTag[], mine: Set<string>) =>
  mine.size === 0
    ? ''
    : list
        .filter((t) => mine.has(t.code))
        .map((t) => t.code)
        .join('\n');

/**
 * 一组牌：在店的排成卡片在前，其余的小标签跟在后面。
 * 用 memo 包着、只收这一组的牌号串（不收整个 mine）：敲人数、读卡器前几个字每一下都会换一份 mine，
 * 整板七百多张牌每一下都重画会把读卡器字与字的间隔拖长到认不出是刷卡（同 IssueDeskPage 的 AreasPane）
 */
const BoardGroup = memo(function BoardGroup({
  list,
  now,
  matched,
  cardId,
  companions,
  sense,
}: {
  list: BoardTag[];
  now: number;
  /** 这一组里进了这一单的牌号（matchedIn） */
  matched: string;
  cardId: number | null;
  companions: ReadonlySet<number>;
  sense: (raw: string) => Promise<unknown>;
}) {
  const mine = new Set(matched ? matched.split('\n') : []);
  const inUse = list.filter((t) => t.visit);
  const rest = list.filter((t) => !t.visit);
  return (
    <>
      {inUse.length > 0 && (
        <div className="mb-1.5 grid grid-cols-[repeat(auto-fill,minmax(118px,1fr))] gap-2">
          {inUse.map((t) => (
            <TagCard
              key={t.id}
              tag={t}
              now={now}
              onClick={() => void sense(t.code)}
              selected={t.visit!.id === cardId}
              companion={companions.has(t.visit!.id)}
              matched={mine.has(t.code)}
              primaryMatch={false}
            />
          ))}
        </div>
      )}
      {rest.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {rest.map((t) => (
            <TagChip key={t.id} tag={t} onClick={() => void sense(t.code)} matched={mine.has(t.code)} primaryMatch={false} />
          ))}
        </div>
      )}
    </>
  );
});
