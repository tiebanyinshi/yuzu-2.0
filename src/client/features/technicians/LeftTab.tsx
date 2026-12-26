// 技师管理 · 离职（第一份技师需求第 4 条，店主 2026-12-13，docs/TECH_1213.md 第 5 节）：离职的技师归档在这里，名册只列在职的。
// 搜姓名、工号、花名、拼音首字母；「复职」打开编辑对话框（原来的个人信息与岗位照原样带出来、状态放成在职），改好保存就回到名册。
// 离职不删除：工号不变，历史明细、提成照常显示。

import { useState } from 'react';
import { UserRoundCheck } from 'lucide-react';
import { normalizeQuery } from '@shared/pinyin-initials';
import { matchesTechnician, type RosterTechnician, type TechnicianAdminView } from '@shared/technician-admin';
import { gradeName } from '@shared/technicians';
import { EmptyState } from '../../components/EmptyState';
import { Badge, Button, Card } from '../../components/ui';
import { TechnicianDialog } from './TechnicianDialog';
import { TechnicianSearch } from './TechnicianSearch';

export function LeftTab({ view }: { view: TechnicianAdminView }) {
  const [text, setText] = useState('');
  const [rehiring, setRehiring] = useState<RosterTechnician | null>(null);
  const query = normalizeQuery(text);
  const left = view.technicians.filter((t) => !t.active).sort((a, b) => (b.leftOn ?? '').localeCompare(a.leftOn ?? '') || a.techNo.localeCompare(b.techNo));
  const list = left.filter((t) => matchesTechnician(query, t));

  return (
    <Card className="p-5" data-testid="tech-left">
      <TechnicianSearch value={text} onChange={setText} placeholder="搜离职的技师：姓名、工号、花名，或拼音首字母" label="搜索离职的技师" testId="tech-left-search" />
      {left.length === 0 ? (
        <EmptyState art="leaf" title="没有离职的技师" description="在名册里编辑技师、状态选「离职」后归档到这里。" />
      ) : list.length === 0 ? (
        <EmptyState art="search" title="没有符合条件的离职技师" description="换个搜索词试试。" />
      ) : (
        <ul className="mt-3 divide-y divide-line/70 rounded-lg border border-line" data-testid="tech-left-list">
          {list.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5" data-testid={`tech-left-${t.techNo}`}>
              <span className="num w-12 text-[18px] font-bold">{t.techNo}</span>
              <span className="min-w-0 flex-1 basis-40 text-[15px] font-bold">
                {t.name}
                {t.nickname && <span className="ml-1 text-[13px] font-semibold text-ink-3">「{t.nickname}」</span>}
                <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12.5px] font-normal text-ink-3">
                  {t.kind && <Badge tone="lake">{t.kind}</Badge>}
                  <Badge>{gradeName(t.grade)}</Badge>
                  <span>原组别 {t.groupName ?? '未分组'}</span>
                </span>
              </span>
              <span className="num text-[13px] text-ink-2">
                入职 {t.hiredOn ?? '没填'} · <span className="font-semibold text-clay">离职 {t.leftOn ?? '没记'}</span>
              </span>
              {view.canManage && (
                <Button size="sm" variant="secondary" icon={<UserRoundCheck className="size-4" />} onClick={() => setRehiring(t)} data-testid={`tech-left-rehire-${t.techNo}`}>
                  复职
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-[12.5px] text-ink-3">复职后回到技师名册，原来的类型、等级、组别与能做的项目照原样；要重新上牌、排班。</p>
      <TechnicianDialog target={rehiring} rehire skillOptions={view.skillOptions} tierByGrade={view.tierByGrade} kinds={view.kinds} onClose={() => setRehiring(null)} />
    </Card>
  );
}
