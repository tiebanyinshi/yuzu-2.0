import { useSession } from '../../lib/session';
import { Button, Input } from '../../components/ui';

export interface DateRange {
  from: string;
  to: string;
}

/** 从哪天到哪天（到今天为止）与几个「从那天到今天」的快捷：券的统计、使用率两张卡共用 */
export function CouponRange({
  range,
  onChange,
  fromLabel,
  quick,
  testId,
}: {
  range: DateRange;
  onChange: (patch: Partial<DateRange>) => void;
  fromLabel: string;
  quick: { key: string; label: string; from: string }[];
  testId: string;
}) {
  const { today } = useSession();
  const field = (label: string, key: keyof DateRange, limits: { min?: string; max: string }) => (
    <label className="flex flex-col gap-1 text-[12.5px] font-semibold text-ink-3">
      {label}
      <Input type="date" fullWidth={false} value={range[key]} {...limits} onChange={(e) => onChange({ [key]: e.target.value })} className="w-40" data-testid={`${testId}-${key}`} />
    </label>
  );
  return (
    <>
      {field(fromLabel, 'from', { max: range.to || today })}
      {field('到', 'to', { min: range.from || undefined, max: today })}
      <div className="flex gap-1.5">
        {quick.map((q) => {
          const on = range.from === q.from && range.to === today;
          return (
            <Button key={q.key} size="sm" variant={on ? 'quiet' : 'ghost'} onClick={() => onChange({ from: q.from, to: today })} aria-pressed={on} data-testid={`${testId}-${q.key}`}>
              {q.label}
            </Button>
          );
        })}
      </div>
    </>
  );
}
