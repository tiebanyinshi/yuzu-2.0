import type { useToast } from '../../components/Toast';
import type { Ask } from './cashierDeskModel';

/** 收银台问一句原因（会记进操作记录）：picks 是快选，也可以直接敲。取消返回空；不到 2 个字提示一句，也返回空 */
export async function askWhy(
  askFor: (a: Omit<Ask, 'resolve'>) => Promise<string | null>,
  toast: ReturnType<typeof useToast>,
  a: { title: string; prompt: string; placeholder: string; picks: readonly string[] },
): Promise<string> {
  const why =
    (await askFor({ title: a.title, prompt: a.prompt, placeholder: a.placeholder, options: a.picks.map((p) => ({ label: p, value: p })), tooShort: '原因写清楚一点，至少 2 个字' }))?.trim() ?? '';
  if (why.length >= 2) return why;
  if (why) toast({ tone: 'error', title: '原因写清楚一点', body: '至少 2 个字' });
  return '';
}
