// 收银台快捷键表的打印页（CX59 G5）：A4 一张，贴在收银机旁；内容同收银台按「?」打开的那一张
import { CASHIER_KEY_GROUPS } from '../frontline/cashierDeskKeys';
import { PrintFrame } from './PrintFrame';

export function CashierKeysPrintPage() {
  return (
    <PrintFrame title="收银台快捷键" ready error={null} paper="a4">
      <div data-testid="print-cashier-keys">
        <h1 className="text-[22px] font-bold">收银台快捷键</h1>
        {CASHIER_KEY_GROUPS.map((g) => (
          <section key={g.title} className="mt-3">
            <h2 className="border-b border-black text-[15px] font-bold">{g.title}</h2>
            <table className="mt-1 w-full text-[14px]">
              <tbody>
                {g.rows.map((r) => (
                  <tr key={r.keys}>
                    <td className="w-28 py-0.5 font-bold">{r.keys}</td>
                    <td className="py-0.5">{r.does}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
      </div>
    </PrintFrame>
  );
}
