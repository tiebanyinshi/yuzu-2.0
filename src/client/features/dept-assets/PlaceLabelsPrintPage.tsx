// 位置的二维码（店主 2026-12-25，docs/DEPT_ASSETS.md 第 4 节）：贴在柜子、库房门上，手机扫了打开这个位置的东西（要登录）。

import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import type { DeptPlaces } from '@shared/dept-places';
import type { DeptStockMeta } from '@shared/inventory';
import { api, errorMessage } from '../../lib/api';
import { QrCode } from '../../canteen-kit/QrCode';
import { PrintFrame } from '../print/PrintFrame';

export function PlaceLabelsPrintPage() {
  const id = Number(useParams().dept);
  const q = useQuery({
    queryKey: ['dept', 'place-labels', id],
    queryFn: async () => {
      const [meta, places] = await Promise.all([api.get<DeptStockMeta>('/api/erp/dept-stock/meta'), api.get<DeptPlaces>(`/api/erp/dept-stock/${id}/places`)]);
      return { dept: meta.departments.find((d) => d.id === id)?.name ?? '', places: places.places.filter((p) => p.active) };
    },
  });
  const error = q.error ? errorMessage(q.error) : q.data?.places.length === 0 ? '还没有设位置' : null;
  return (
    <PrintFrame title="位置二维码" ready={q.isSuccess} error={error} paper="a4">
      <div className="grid grid-cols-3 gap-0" data-testid="place-labels">
        {q.data?.places.map((p) => (
          <div key={p.id} className="flex h-[62mm] break-inside-avoid flex-col items-center justify-center gap-[2mm] border border-dashed border-black/45 p-[3mm]" data-testid="place-label">
            <QrCode text={`${window.location.origin}/erp/dept-assets?dept=${id}&place=${p.id}`} className="size-[38mm]" color="black" eye="black" label={p.name} />
            <p className="max-w-full truncate text-[16px] leading-tight font-extrabold">{p.name}</p>
            <p className="max-w-full truncate text-[12px] text-black/75">{q.data.dept} · 扫码看这里有什么</p>
          </div>
        ))}
      </div>
    </PrintFrame>
  );
}
