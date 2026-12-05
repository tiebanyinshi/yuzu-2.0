// 审批模板的图标（8.3.63，docs/OA_APPROVAL_V2.md 第 2 节）：模板里存名字，这里对成 lucide 图标；没对上的用文件图标。
// 设计器里可选的就是这一份。
import type { LucideIcon } from 'lucide-react';
import {
  Award,
  BadgeCheck,
  CalendarOff,
  Clock,
  Fingerprint,
  MessageSquareWarning,
  Banknote,
  Car,
  Check,
  ClipboardList,
  FileText,
  Hammer,
  Package,
  Receipt,
  ScrollText,
  Send,
  Shuffle,
  Stamp,
  UserMinus,
  UserPlus,
  Wallet,
  Wrench,
} from 'lucide-react';

export const APPROVAL_ICONS: Record<string, LucideIcon> = {
  'file-text': FileText,
  clipboard: ClipboardList,
  send: Send,
  check: Check,
  wrench: Wrench,
  hammer: Hammer,
  car: Car,
  stamp: Stamp,
  package: Package,
  'user-plus': UserPlus,
  'user-minus': UserMinus,
  'badge-check': BadgeCheck,
  shuffle: Shuffle,
  banknote: Banknote,
  wallet: Wallet,
  receipt: Receipt,
  award: Award,
  scroll: ScrollText,
};

/** 内置模板没设图标时按模板编码给一个（8.3.63 之前的模板没有图标） */
const BUILTIN_ICONS: Record<string, LucideIcon> = {
  leave: CalendarOff,
  overtime: Clock,
  trip: Send,
  expense: Receipt,
  makeup: Fingerprint,
  payslip_objection: MessageSquareWarning,
  seal: Stamp,
  general: ClipboardList,
};

export function ApprovalIcon({ name, code, className }: { name: string; code?: string; className?: string }) {
  const Icon = APPROVAL_ICONS[name] ?? (code ? BUILTIN_ICONS[code] : undefined) ?? FileText;
  return <Icon className={className} aria-hidden />;
}
