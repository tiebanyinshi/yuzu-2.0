import { INSTANCE_LABELS, versionText, type InstanceKind } from '@shared/instance';
import { cn } from '../lib/utils';

// 实例标识与版本：登录页、导航栏常显，员工一眼分清正式服和「不作数」的测试服、影子库、演示库
const TONE: Record<InstanceKind, string> = {
  prod: 'bg-pine-soft text-pine',
  shadow: 'bg-ember text-white',
  test: 'bg-ember text-white',
  demo: 'bg-ember text-white',
  dev: 'bg-yuzu text-on-bright',
  trial: 'bg-yuzu text-on-bright',
  unset: 'bg-clay text-white',
};

// 前后端同一个镜像，不会出现未知的取值；万一出现也按「未设置」显示，不让页面出错
const labelOf = (instance: InstanceKind) => INSTANCE_LABELS[instance] ?? INSTANCE_LABELS.unset;
const toneOf = (instance: InstanceKind) => TONE[instance] ?? TONE.unset;

/** 登录页：一行标识 */
export function InstanceBadge({ instance, className }: { instance: InstanceKind; className?: string }) {
  return (
    // 不折行、不被挤窄：窄屏顶栏里被右边的按钮挤成一列一个字、压到标题上过（2026-12-14，ERP 顶栏 360 宽）；标识显示错是阻断项
    <span data-testid="instance-badge" className={cn('inline-flex h-6 shrink-0 items-center rounded-full px-2.5 text-[12.5px] leading-none font-bold whitespace-nowrap', toneOf(instance), className)}>
      {labelOf(instance)}
    </span>
  );
}

/**
 * 门店侧栏最下面「返回门户」下面只写版本号（店主 2026-11-24 定，docs/PORTAL.md PT5）：环境标识与提交 SHA 常显在门户页顶栏；
 * 悬停看完整的标识与「版本 + SHA」
 */
export function InstanceTone({ instance, version, commit }: { instance: InstanceKind; version: string; commit: string }) {
  return (
    <span data-testid="instance-tag" title={`${labelOf(instance)} · ${versionText(version, commit)}`} className="num w-full text-center text-[12px] leading-tight break-all text-paper/60">
      v{version}
    </span>
  );
}
