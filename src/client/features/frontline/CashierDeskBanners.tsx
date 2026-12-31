/**
 * 收银台（CashierDeskPage）页头下面那一格横幅：都是柚子原来的部件，这里只摆在一起。
 * 班次跨营业日（同旧版收银台的一行轻提示）、补录纸质单条（同旧版收银台顶上的补录条）、扫码收了钱没入账、验过券没结账，
 * 以及收银台改版 CX23 的「团队预授权」（登记着还没做单的，快到期的标出来）。
 * 8.3.39 加的「团队待结」（有人先离场、还没一起结账的团）12-13 按店主去掉了（CX93）：一天十几个团在店时一长串，太占地方；
 * 团里谁走了看左栏那一组（「牌已收回，可再发」），主手牌结账时已走的自动带上。
 * 现场办卡没收到结果的也在这里查回（relay3-3，cashierDeskWallet.tsx 的 NewCardPending）。
 * 都没有要说的时候整格不占高度（外层 empty:hidden，几个部件没事时都不画东西）。
 */
import { BackfillBar, type useBackfill } from '../frontdesk/backfill';
import { UnsettledPayBanner } from '../pay/ScanPay';
import { UnusedVerificationsBanner } from '../pay/VoucherVerify';
import { CrossDayShiftNotice } from '../shift/ShiftGate';
import type { TeamPreauth } from '@shared/team-preauth';
import { TeamPreauthBanner } from './cashierDeskTeamPreauth';
import { NewCardPending } from './cashierDeskWallet';

export function CashierDeskBanners({
  backfill,
  onPreauth,
}: {
  backfill: ReturnType<typeof useBackfill>;
  /** CX23：预授权做单、撤销（useTeamLeave 的 preauthAct）；不给就不画预授权横幅 */
  onPreauth?: (p: TeamPreauth, action: 'complete' | 'void') => void;
}) {
  return (
    <div className="shrink-0 space-y-2 px-4 empty:hidden lg:px-6">
      <CrossDayShiftNotice slim />
      {/* 补录条要敲纸质单号、选时间：标 data-no-swipe，认刷卡（deskCard）不收这一块的按键 */}
      {backfill.state.active && (
        <div data-no-swipe data-testid="cashier-backfill">
          <BackfillBar />
          {backfill.state.mode !== 'supplement' && (
            // 发卡台不补「补录纸质单」（店主 2026-12-02），8.3.23 起旧版发卡台也删了（QM9）：接待照此刻登记
            <p className="mt-1 px-1 text-[12px] text-ink-3">在这里补单、加项目、结账按纸质单上的时间登记；发卡台的接待不按纸质单时间登记，照此刻登记。</p>
          )}
        </div>
      )}
      <NewCardPending />
      <UnsettledPayBanner />
      {/* 柚子原有：「N 张券验过没结账」的提醒，可以撤销核销 */}
      <UnusedVerificationsBanner />
      {onPreauth && <TeamPreauthBanner onAct={onPreauth} />}
    </div>
  );
}
