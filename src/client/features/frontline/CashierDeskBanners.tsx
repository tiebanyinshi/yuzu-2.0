/**
 * 收银台（CashierDeskPage）页头下面那一格横幅：都是柚子原来的部件，这里只摆在一起。
 * 班次跨营业日（同旧版收银台的一行轻提示）、补录纸质单条（同旧版收银台顶上的补录条）、扫码收了钱没入账、验过券没结账。
 * 都没有要说的时候整格不占高度（外层 empty:hidden，几个部件没事时都不画东西）。
 */
import { NavLink } from 'react-router';
import { BackfillBar, type useBackfill } from '../frontdesk/backfill';
import { UnsettledPayBanner } from '../pay/ScanPay';
import { UnusedVerificationsBanner } from '../pay/VoucherVerify';
import { CrossDayShiftNotice } from '../shift/ShiftGate';
import { LEGACY_PATHS } from './frontlinePaths';

export function CashierDeskBanners({ backfill }: { backfill: ReturnType<typeof useBackfill> }) {
  return (
    <div className="shrink-0 space-y-2 px-4 empty:hidden lg:px-6">
      <CrossDayShiftNotice slim />
      {/* 补录条要敲纸质单号、选时间：标 data-no-swipe，认刷卡（deskCard）不收这一块的按键 */}
      {backfill.state.active && (
        <div data-no-swipe data-testid="cashier-backfill">
          <BackfillBar />
          {backfill.state.mode !== 'supplement' && (
            <p className="mt-1 px-1 text-[12px] text-ink-3">
              在这里补单、加项目、结账按纸质单上的时间登记；新版发卡台的接待不按纸质单时间登记，要补录接待请到
              <NavLink to={LEGACY_PATHS.frontdesk} className="font-semibold underline-offset-2 hover:underline">
                旧版发卡台
              </NavLink>
              。
            </p>
          )}
        </div>
      )}
      <UnsettledPayBanner />
      {/* 柚子原有：「N 张券验过没结账」的提醒，可以撤销核销 */}
      <UnusedVerificationsBanner />
    </div>
  );
}
