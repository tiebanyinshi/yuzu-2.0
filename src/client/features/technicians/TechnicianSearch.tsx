import { Search } from 'lucide-react';
import { cn } from '../../lib/utils';
import { Input } from '../../components/ui';

/** 找技师的框（名册、业绩、离职三页共用）：姓名、工号、花名、拼音首字母都行，比对用 matchesTechnician */
export function TechnicianSearch({
  value,
  onChange,
  placeholder = '搜姓名、工号、花名，或拼音首字母',
  label = '搜索技师',
  className,
  testId,
}: {
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  label?: string;
  className?: string;
  testId: string;
}) {
  return (
    <div className={cn('relative', className)}>
      <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={label} className="pl-10" maxLength={20} inputMode="search" data-testid={testId} />
    </div>
  );
}
