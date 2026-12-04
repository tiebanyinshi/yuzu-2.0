// 对客导览（飞书需求 RQ-004 第四段，v0.7.19，见 docs/FLOORPLAN_FINISH.md 第 2 节）：在用的底图按楼层画，同一区域的空间轮廓
// 填同一种颜色（动区暖色、静区冷色、公共浅中性色，后场不显示），写区域的中文名、英文名，画设施图标（卫生间、电梯、楼梯……）。
// 对客只到区域级：不显示房号、房态、人员，没有经营数据。
// 8.3.55 起旧版的导览页（/crm/guide）与大屏模式（/guide/screen）删了（店主 2026-12-04 QM15）：/crm/guide 是新版大屏的「对客导览」那块屏
// （frontline/ScreenDeskPage.tsx，F10 全屏投屏、按全店的秒数轮播楼层）。这里留着两边共用的导览图、图例、设施图标（后台「对客导览」也用）。

import type { ComponentType } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpDown, Cigarette, ConciergeBell, DoorOpen, Footprints, Shirt, Toilet, UtensilsCrossed } from 'lucide-react';
import { GUIDE_KIND_EN, GUIDE_KIND_LABELS, GUIDE_MARKER_LABELS, type GuideData, type GuideFloor, type GuideMarker, type GuideMarkerKind, type GuideZone } from '@shared/guide';
import { api } from '../../lib/api';
import { cn } from '../../lib/utils';

export const GUIDE_ICONS: Record<GuideMarkerKind, ComponentType<{ x?: number; y?: number; width?: number; height?: number; color?: string; strokeWidth?: number; className?: string }>> = {
  toilet: Toilet,
  elevator: ArrowUpDown,
  stairs: Footprints,
  reception: ConciergeBell,
  entrance: DoorOpen,
  locker: Shirt,
  dining: UtensilsCrossed,
  smoking: Cigarette,
};
/** 设施图标的底色 */
const MARKER_FILL = '#2f4b5c';

/** 后台改过文字的图标（与这种图标默认的中英文不同）：图上在图标下写出来，图例按文字分开列（Codex 复审 0cf0505） */
const customLabel = (m: Pick<GuideMarker, 'kind' | 'label' | 'labelEn'>) => m.label !== GUIDE_MARKER_LABELS[m.kind].zh || m.labelEn !== GUIDE_MARKER_LABELS[m.kind].en;

export const useGuide = () => useQuery({ queryKey: ['guide'], queryFn: () => api.get<GuideData>('/api/guide'), refetchInterval: 60_000 });

/** 一层的导览图：底图（去掉了图上的文字）淡显，区域色块、区域名（中英）、设施图标 */
export function GuideMap({ floor, zones, markers, big = false }: { floor: GuideFloor; zones: GuideZone[]; markers: GuideMarker[]; big?: boolean }) {
  const base = Math.max(floor.width, floor.height) / (big ? 60 : 75);
  return (
    <svg
      viewBox={`0 0 ${floor.width} ${floor.height}`}
      preserveAspectRatio="xMidYMid meet"
      className="block h-full w-full"
      role="img"
      aria-label={`${floor.title || floor.code} 导览图`}
      data-testid={`guide-map-${floor.code}`}
    >
      <image href={floor.svgUrl} x={0} y={0} width={floor.width} height={floor.height} opacity={0.5} />
      {zones.map((z) => (
        <g key={z.id} data-testid={`guide-zone-${z.id}`} data-kind={z.kind} data-color={z.color}>
          {z.polygons.map((p, i) => (
            <polygon key={i} points={p.map((v) => v.join(',')).join(' ')} fill={z.color} fillOpacity={0.92} stroke="#ffffff" strokeWidth={base * 0.12} strokeLinejoin="round" />
          ))}
        </g>
      ))}
      {zones.map((z) => {
        // 字号随区域大小，限制在一个范围里
        const size = Math.min(base * 1.7, Math.max(base * 0.9, Math.sqrt(z.area) / 7));
        return (
          <g key={`${z.id}-label`} className="pointer-events-none" data-testid={`guide-zone-label-${z.id}`}>
            <text
              x={z.labelAt[0]}
              y={z.labelAt[1] - (z.nameEn ? size * 0.35 : 0)}
              fontSize={size}
              fontWeight={700}
              textAnchor="middle"
              dominantBaseline="central"
              fill="#22313a"
              style={{ paintOrder: 'stroke', stroke: 'rgba(255,255,255,0.85)', strokeWidth: size / 5 }}
            >
              {z.name}
            </text>
            {z.nameEn && (
              <text
                x={z.labelAt[0]}
                y={z.labelAt[1] + size * 0.75}
                fontSize={size * 0.55}
                textAnchor="middle"
                dominantBaseline="central"
                fill="#3c4f5a"
                style={{ paintOrder: 'stroke', stroke: 'rgba(255,255,255,0.85)', strokeWidth: size / 8, letterSpacing: '0.02em' }}
              >
                {z.nameEn}
              </text>
            )}
          </g>
        );
      })}
      {markers.map((m) => {
        const Icon = GUIDE_ICONS[m.kind];
        const r = base * (big ? 0.95 : 0.8);
        const caption = customLabel(m);
        const text = { textAnchor: 'middle' as const, fill: MARKER_FILL, style: { paintOrder: 'stroke' as const, stroke: 'rgba(255,255,255,0.9)', strokeWidth: r * 0.18 } };
        return (
          <g key={m.id} data-testid={`guide-marker-${m.kind}`} className="pointer-events-none">
            <title>{[m.label, m.labelEn].filter(Boolean).join(' ')}</title>
            <circle cx={m.x} cy={m.y} r={r} fill={MARKER_FILL} stroke="#ffffff" strokeWidth={r * 0.14} />
            <Icon x={m.x - r * 0.6} y={m.y - r * 0.6} width={r * 1.2} height={r * 1.2} color="#ffffff" strokeWidth={2.2} />
            {caption && (
              <text x={m.x} y={m.y + r * 1.9} fontSize={r * 0.85} fontWeight={600} {...text} data-testid="guide-marker-label">
                {m.label}
              </text>
            )}
            {caption && m.labelEn && (
              <text x={m.x} y={m.y + r * 2.75} fontSize={r * 0.62} {...text}>
                {m.labelEn}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function GuideLegend({ zones, markers, big = false }: { zones: GuideZone[]; markers: GuideMarker[]; big?: boolean }) {
  // 图例按图标种类与文字分开列：后台改过文字的（如「VIP 电梯」）单独一项，写改过的中英文
  const entries = [...new Map(markers.map((m) => [`${m.kind}\u0000${m.label}\u0000${m.labelEn}`, m] as const)).values()];
  return (
    <div className={cn('flex flex-wrap items-center gap-x-5 gap-y-2', big ? 'text-[18px]' : 'text-[13px]')} data-testid="guide-legend">
      {zones.map((z) => (
        <span key={z.id} className="flex items-center gap-2">
          <span className={cn('inline-block rounded-sm ring-1 ring-black/10', big ? 'size-5' : 'size-3.5')} style={{ background: z.color }} />
          <span className="font-semibold">{z.name}</span>
          {z.nameEn && <span className="text-ink-3">{z.nameEn}</span>}
          <span className={cn('text-ink-4', big ? 'text-[14px]' : 'text-[12px]')}>
            {GUIDE_KIND_LABELS[z.kind]} {GUIDE_KIND_EN[z.kind]}
          </span>
        </span>
      ))}
      {entries.map((m) => {
        const Icon = GUIDE_ICONS[m.kind];
        return (
          <span key={`${m.kind}-${m.label}-${m.labelEn}`} className="flex items-center gap-1.5">
            <span className={cn('flex items-center justify-center rounded-full', big ? 'size-7' : 'size-5')} style={{ background: MARKER_FILL }}>
              <Icon className={big ? 'size-4' : 'size-3'} color="#ffffff" />
            </span>
            {m.label} {m.labelEn && <span className="text-ink-3">{m.labelEn}</span>}
          </span>
        );
      })}
    </div>
  );
}
