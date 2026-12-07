/** 收银台快捷键表（CX59 G5）：按「?」打开；「打印」在新窗口打开 /print/cashier-keys，贴在收银机旁 */
import { Dialog } from '../../components/Overlay';
import { Kbd } from '../../components/ui';
import { PrintButton } from '../print/PrintButton';
import { CASHIER_KEY_GROUPS } from './cashierDeskKeys';

export function CashierDeskKeys({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="收银台快捷键"
      description="F 键跟着命令走；在「F10 布局」里调了位置，键不变"
      width="max-w-2xl"
      footer={
        <PrintButton path="/print/cashier-keys" testId="keys-print" paper="a4">
          打印贴在收银机旁
        </PrintButton>
      }
    >
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2" data-testid="cashier-keys">
        {CASHIER_KEY_GROUPS.map((g) => (
          <section key={g.title}>
            <h3 className="mb-1 text-[13px] font-bold text-ink-3">{g.title}</h3>
            <dl className="space-y-1 text-[13px]">
              {g.rows.map((r) => (
                <div key={r.keys} className="flex items-baseline gap-2">
                  <dt className="w-24 shrink-0">
                    <Kbd>{r.keys}</Kbd>
                  </dt>
                  <dd className="text-ink-2">{r.does}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
