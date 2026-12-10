// 样稿的折线图（每日成本曲线、原料价格走势）：平滑曲线、面积渐变、每点标值，横轴下面写环比涨跌。颜色在 cost-cards.css。

import { useId } from 'react';

export interface ChartPoint {
  label: string;
  value: number;
  /** 比前一个点（小数，0.05 = +5%）；第一个点为空 */
  delta: number | null;
}

function niceStep(max: number, ticks: number): number {
  const raw = Math.max(max, 1) / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const s = norm > 5 ? 10 : norm > 2 ? 5 : norm > 1 ? 2 : 1;
  return s * mag;
}

const W = 780;
const H = 290;
const PL = 58;
const PR = 20;
const PT = 34;
const PB = 54;

/** 涨跌的写法：持平 / +5.0% / -3.2% */
export const deltaText = (d: number) => (Math.abs(d) < 0.0001 ? '持平' : `${d > 0 ? '+' : ''}${(d * 100).toFixed(1)}%`);

export function LineChart({ points, fmt }: { points: readonly ChartPoint[]; fmt: (v: number) => string }) {
  const gid = useId().replace(/:/g, '');
  if (!points.length) return <div className="chart-empty">暂无数据</div>;
  const maxV = Math.max(0, ...points.map((p) => p.value));
  const step = niceStep(maxV || 1, 4);
  const yMax = Math.max(step, Math.ceil((maxV * 1.12) / step) * step);
  const iw = W - PL - PR;
  const ih = H - PT - PB;
  const n = points.length;
  const xAt = (i: number) => (n === 1 ? PL + iw / 2 : PL + (iw * i) / (n - 1));
  const yAt = (v: number) => PT + ih * (1 - v / yMax);
  const ticks = Math.round(yMax / step);
  const pts = points.map((p, i) => ({ x: xAt(i), y: yAt(p.value), p }));
  let line = `M${pts[0]!.x.toFixed(1)},${pts[0]!.y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const cx = ((a.x + b.x) / 2).toFixed(1);
    line += ` C${cx},${a.y.toFixed(1)} ${cx},${b.y.toFixed(1)} ${b.x.toFixed(1)},${b.y.toFixed(1)}`;
  }
  const last = pts[pts.length - 1]!;
  const area = `${line} L${last.x.toFixed(1)},${PT + ih} L${pts[0]!.x.toFixed(1)},${PT + ih} Z`;
  return (
    <svg className="chart-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label="折线图">
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" className="cc-ch-g0" />
          <stop offset="100%" className="cc-ch-g1" />
        </linearGradient>
      </defs>
      {Array.from({ length: ticks + 1 }, (_, i) => {
        const v = step * i;
        const y = yAt(v);
        return (
          <g key={i}>
            <line x1={PL} y1={y.toFixed(1)} x2={W - PR} y2={y.toFixed(1)} className="cc-ch-grid" />
            <text x={PL - 9} y={(y + 3.5).toFixed(1)} textAnchor="end" fontSize="10" className="cc-ch-tick">
              {fmt(v)}
            </text>
          </g>
        );
      })}
      <path d={area} fill={`url(#${gid})`} />
      <path d={line} className="cc-ch-line" />
      {pts.map((pt, i) => (
        <circle key={`d${i}`} cx={pt.x.toFixed(1)} cy={pt.y.toFixed(1)} r="4.2" className="cc-ch-dot">
          <title>{`${pt.p.label}  ${fmt(pt.p.value)}`}</title>
        </circle>
      ))}
      {pts.map((pt, i) => (
        <text key={`v${i}`} x={pt.x.toFixed(1)} y={(pt.y - 11).toFixed(1)} textAnchor="middle" fontSize="10.5" fontWeight="700" className="cc-ch-val">
          {fmt(pt.p.value)}
        </text>
      ))}
      {pts.map((pt, i) => (
        <g key={`x${i}`}>
          <text x={pt.x.toFixed(1)} y={H - 32} textAnchor="middle" fontSize="10.5" className="cc-ch-x">
            {pt.p.label}
          </text>
          {pt.p.delta !== null && Number.isFinite(pt.p.delta) ? (
            <text
              x={pt.x.toFixed(1)}
              y={H - 15}
              textAnchor="middle"
              fontSize="10"
              fontWeight="700"
              className={Math.abs(pt.p.delta) < 0.0001 ? 'cc-ch-flat' : pt.p.delta > 0 ? 'cc-ch-up' : 'cc-ch-down'}
            >
              {deltaText(pt.p.delta)}
            </text>
          ) : null}
        </g>
      ))}
    </svg>
  );
}
