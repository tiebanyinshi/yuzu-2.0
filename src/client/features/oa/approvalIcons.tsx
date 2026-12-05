// 审批模板的图标（8.3.61，docs/OA_APPROVAL_V2.md 第 2 节）：模板里存名字，这里对成 lucide 图标；没对上的用文件图标。
// 设计器里可选的就是这一份。
import type { LucideIcon } from 'lucide-react';
import { Award, BadgeCheck, Banknote, Car, Check, ClipboardList, FileText, Hammer, Package, Receipt, ScrollText, Send, Shuffle, Stamp, UserMinus, UserPlus, Wallet, Wrench } from 'lucide-react';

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

export function ApprovalIcon({ name, className }: { name: string; className?: string }) {
  const Icon = APPROVAL_ICONS[name] ?? FileText;
  return <Icon className={className} aria-hidden />;
}
