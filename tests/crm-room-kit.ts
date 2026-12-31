// CRM 房态流程用例（docs/CRM_ROOM_FLOW.md）共用的一套：导房间、备手牌与足疗项目、技师上牌，然后按房号开房、下钟、退房清台。

import { expect } from 'vitest';
import { api, type TestContext } from './helpers';
import { addItem, addTechnician, checkinTag, seqTag } from './desk-kit';
import { allowAllRoomMatrix, importSpaces, roomKit } from './room-kit';

const ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L3,合成SPA区,Sample SPA,合成样例'].join('\r\n');
const SPACE_HEAD = '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注';

/** 四间 SPA（两间双人、一间单人、一间没填容量）与一间按摩双人间 */
export const SPA_ROOMS = [
  'L3,S,S401,SPA,2,合成SPA 双人间,,合成 S401,',
  'L3,S,S402,SPA,2,合成SPA 双人间二,,合成 S402,',
  'L3,S,S403,SPA,1,合成SPA 单人间,,合成 S403,',
  'L3,S,S404,SPA,,合成SPA 没填容量,,合成 S404,',
  'L3,A,A401,按摩,2,合成按摩双人间,,合成 A401,',
];

/** 一个用例文件用的一套：tagPrefix 是这个文件的手牌前缀；先调 prepare 把数据备好 */
export function crmRoomKit(ctx: () => TestContext, tagPrefix: string) {
  const kit = roomKit(ctx);
  const tech: Record<string, number> = {};
  let foot = 0;
  let tagNo = 0;
  /** 导房间、备 tags 块女宾手牌、建一个 198 元的足疗、几位技师上牌；返回足疗的编号 */
  const prepare = async ({ rooms, tags, technicians }: { rooms: readonly string[]; tags: number; technicians: readonly string[] }) => {
    const c = ctx();
    Object.assign(kit.spaceId, await importSpaces(c, { zones: ZONES_CSV, spaces: [SPACE_HEAD, ...rooms].join('\r\n') }));
    expect((await api(c.app, c.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: tagPrefix, from: 1, to: tags, width: 3, zone: 'female' })).status).toBe(200);
    foot = await addItem(c, { name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
    for (const no of technicians) tech[no] = await addTechnician(c, { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
    expect((await api(c.app, c.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
    for (const no of technicians) expect((await api(c.app, c.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
    // 开房即上钟：到房核对先关掉（核对另见 room-center-v8237.test.ts）
    await kit.roomRules({ tagCheck: false });
    await allowAllRoomMatrix(c);
    return foot;
  };
  const enter = () => checkinTag(ctx(), seqTag(tagPrefix, ++tagNo), { zone: 'female' });
  const register = (code: string, body: Record<string, unknown>) => kit.registerRoom(code, { itemId: foot, expectedTotal: 19800, ...body });
  const finish = (sessionId: number) => api(ctx().app, ctx().clerk, 'POST', `/api/clockroom/sessions/${sessionId}/finish`);
  /** 房里的钟都下钟，退房、清好，这间又空出来 */
  const release = async (code: string) => {
    await kit.finishAll(code);
    const p = await kit.preview(code);
    expect((await kit.act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true })).status).toBe(200);
    expect((await kit.act(code, 'cleaned')).status).toBe(200);
  };
  return { ...kit, tech, prepare, enter, register, finish, release };
}
