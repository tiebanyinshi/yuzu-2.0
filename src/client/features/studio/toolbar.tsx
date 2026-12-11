// UI 工作台顶栏上的小部件（从 StudioPage 里拆出来，那个文件已经很长）：按钮、宽屏才显示的字、「更多」，
// 以及 8.4.x 的目标设备与缩放（品牌部《电子菜单工作台需求汇总》第 1 条，docs/STUDIO_DEVICE.md）。

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Ellipsis, Maximize2, Minus, Plus } from 'lucide-react';
import { deviceLabel, deviceStage, EMENU_DEVICES, emenuDevice, type EmenuDevice } from '@shared/studio';
import { cn } from '../../lib/utils';
import { Select } from '../../components/ui';

export function ToolButton({ title, onClick, disabled, children, active, testId }: { title: string; onClick: () => void; disabled?: boolean; children: ReactNode; active?: boolean; testId?: string }) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'tap relative flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[12.5px] text-ink-2 hover:bg-paper-2 disabled:opacity-35',
        active && 'bg-pine-tint text-pine',
      )}
      data-testid={testId}
    >
      {children}
    </button>
  );
}

/** 顶栏上按钮的字：宽屏（1400 以上）才显示，窄一点只留图标（按钮有说明） */
export const Wide = ({ children }: { children: ReactNode }) => <span className="hidden min-[1400px]:inline">{children}</span>;

/** 顶栏的「更多」：不常用的几样收在这里（点外面或按 Esc 收起） */
export function MoreMenu({ items }: { items: { key: string; label: string; hint: string; icon: ReactNode; onClick: () => void }[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <ToolButton title="更多：中英文案、设计包" onClick={() => setOpen((o) => !o)} active={open} testId="studio-more">
        <Ellipsis className="size-4" /> <Wide>更多</Wide>
      </ToolButton>
      {open && (
        <div className="absolute right-0 top-9 z-40 w-64 rounded-lg border border-line bg-card p-1 shadow-lg" data-testid="studio-more-menu">
          {items.map((it) => (
            <button
              key={it.key}
              type="button"
              className="flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left hover:bg-paper-2"
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
              data-testid={`studio-open-${it.key}`}
            >
              <span className="mt-0.5 text-ink-3">{it.icon}</span>
              <span>
                <span className="block text-[13px] text-ink">{it.label}</span>
                <span className="block text-[12px] leading-snug text-ink-3">{it.hint}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5] as const;
/** 目标设备记在这台电脑上，下次打开还是这一台 */
const DEVICE_KEY = 'yuzu.studio.emenu.device';
const readDevice = (): EmenuDevice => {
  try {
    return emenuDevice(window.localStorage.getItem(DEVICE_KEY));
  } catch {
    return emenuDevice(null);
  }
};

/** 平板菜单按哪台目标设备画（默认 11 寸 2388 × 1668、264 ppi）与这台设备上舞台怎么摆 */
export function useTargetDevice() {
  const [device, setDeviceRaw] = useState(readDevice);
  const setDevice = (key: string) => {
    const d = emenuDevice(key);
    setDeviceRaw(d);
    try {
      window.localStorage.setItem(DEVICE_KEY, d.key);
    } catch {
      // 存不了（隐私模式）：这一次照样换
    }
  };
  const devStage = useMemo(() => deviceStage(device), [device]);
  return { device, setDevice, devStage };
}

/**
 * 顶栏的缩放：目标设备（平板菜单）、缩小、倍数、放大、适应窗口、1:1。
 * 缩放只改看的大小：版面里的位置、大小（设计稿坐标）与平板上的实际像素都不变。
 */
export function ZoomControls({
  zoom,
  scale,
  onZoom,
  device,
  onDevice,
  oneToOne,
}: {
  zoom: 'fit' | number;
  scale: number;
  onZoom: (z: 'fit' | number) => void;
  /** 平板菜单才有目标设备；手机界面给 null */
  device: EmenuDevice | null;
  onDevice: (key: string) => void;
  /** 1:1 时的倍数：屏幕上一个实际像素 = 目标平板上一个实际像素 */
  oneToOne: number;
}) {
  return (
    <>
      {device && (
        <Select
          fullWidth={false}
          className="ml-0.5 h-8 w-auto max-w-36 text-[12px]"
          value={device.key}
          onChange={(e) => onDevice(e.target.value)}
          title={`目标设备：画布按这台平板的整块屏幕画（${deviceLabel(device)}）。设计稿仍是 1024 × 768 的坐标，两边是这台平板多出来的部分；缩放只改看的大小，不改位置与实际像素`}
          data-testid="studio-device"
        >
          {EMENU_DEVICES.map((d) => (
            <option key={d.key} value={d.key}>
              {d.label} {d.px.w}×{d.px.h} · {d.ppi}ppi
            </option>
          ))}
        </Select>
      )}
      <ToolButton title="缩小" onClick={() => onZoom(ZOOMS.filter((z) => z < scale - 0.01).at(-1) ?? 0.5)}>
        <Minus className="size-4" />
      </ToolButton>
      <span className="w-11 text-center text-[12px] tabular-nums text-ink-3" data-testid="studio-zoom">
        {Math.round(scale * 100)}%
      </span>
      <ToolButton title="放大" onClick={() => onZoom(ZOOMS.find((z) => z > scale + 0.01) ?? 2.5)}>
        <Plus className="size-4" />
      </ToolButton>
      <ToolButton title="适应窗口" onClick={() => onZoom('fit')} active={zoom === 'fit'}>
        <Maximize2 className="size-4" />
      </ToolButton>
      {device && (
        <ToolButton
          title={`1:1 看：屏幕上一个像素就是${device.label}上一个像素（${device.px.w} × ${device.px.h}），字和图清不清楚照这个看`}
          onClick={() => onZoom(oneToOne)}
          active={zoom !== 'fit' && Math.abs(zoom - oneToOne) < 0.001}
          testId="studio-zoom-1to1"
        >
          1:1
        </ToolButton>
      )}
    </>
  );
}
