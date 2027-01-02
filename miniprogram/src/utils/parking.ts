import type { MpBenefits } from '../../../src/shared/mp';
import { latestBindVersion, member } from './api';
import { benefitMeta } from './views';

export const parkingHelp = {
  title: '停车优惠',
  desc: '车牌登记暂未线上开放，请在离店前到前台办理。',
};

/** 只在打开停车说明时查询。旧版门店没有绑定版本，不能混用两次取到的会员资料。 */
export async function parkingStatus(version: number): Promise<string> {
  const benefits = await member<MpBenefits>('GET', '/v1/benefits').catch(() => null);
  if (!benefits || benefits.bindVersion !== version || latestBindVersion() > version) return '暂时查不到停车权益，请联系前台。';
  return benefits.items.filter((i) => i.parking).map(benefitMeta).join('；') || '当前会员权益中没有停车优惠。';
}
