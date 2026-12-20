/**
 * 店主 2026-12-11：开单时选了过夜，可以拍照上传「留夜确认单」——选填，不拍也能开单；开完单在房间详情里补传。
 * 服务端照福田店 FT-03（docs/FUTIAN_1126.md 第 3A 节）：照片在浏览器里压成 JPEG、经通用附件传上去，再挂到这位客人的登记单上
 * （POST /api/room-center/rooms/:id/overnight-photo）；开房 72 小时内能补传，一位最多 6 张，挂上的不删。
 * 开单时拍的先传成附件（还没挂，只有自己看得到；没开成单的 24 小时后清掉），开单成功以后按新登记单挂上；挂不上的不影响这一单，在详情里补传。
 * 用在康美养生「这一单」、「项目安排」每一列与房间详情里每位过夜的客人（docs/CRM_ROOM_FLOW.md 第 23 节）。
 */
import type { ImageRef } from '@shared/requests';
import { NIGHT_SLIP, NIGHT_SLIP_MAX, type RoomCenterBoard, type RoomOvernightPhoto } from '@shared/room-center';
import { api, errorMessage } from '../../lib/api';
import { ImagePicker, ImageThumbs } from '../../components/Images';
import { uploadPhoto } from '../oa/oaImage';
import { PrintButton } from '../print/PrintButton';
import { roomUrl } from './roomQueries';

/** 拍好（选好）的一张：压缩、传成通用附件，还没挂到登记单上。格子里看缩略图（自己传的，挂上之前只有自己看得到） */
export async function uploadNightSlip(file: File): Promise<ImageRef> {
  if (file.type && !file.type.startsWith('image/')) throw new Error(`${NIGHT_SLIP}要传照片`);
  const a = await uploadPhoto(file, `${NIGHT_SLIP}.jpg`);
  return { id: a.id, url: a.thumbUrl ?? a.url };
}

/** 挂一张到这位客人的登记单上，回最新的看板 */
export const attachNightSlip = (spaceId: number, registrationId: number, attachmentId: number) => api.post<RoomCenterBoard>(roomUrl(spaceId, 'overnight-photo'), { registrationId, attachmentId });

/** 看板上这间房里这位客人的登记单（开单成功以后按它挂照片） */
export const registrationOf = (board: RoomCenterBoard, spaceId: number, visitId: number): number | null =>
  board.rooms.find((r) => r.spaceId === spaceId)?.guests.find((g) => g.visitId === visitId)?.registrationId ?? null;

/**
 * 开单成功以后把开单时拍的挂上（一张一张挂，同一张再挂一次照样成功）。board 是开单回的看板，没有（查回的）就取一份。
 * 回挂完以后最新的看板（一张没挂上为 null）与没挂上的原因
 */
export async function bindNightSlips(spaceId: number, visitId: number, photos: readonly ImageRef[], board: RoomCenterBoard | null): Promise<{ board: RoomCenterBoard | null; error: string | null }> {
  if (!photos.length) return { board: null, error: null };
  let last: RoomCenterBoard | null = null;
  try {
    const reg = registrationOf(board ?? (await api.get<RoomCenterBoard>('/api/room-center')), spaceId, visitId);
    if (reg === null) return { board: null, error: '房间里没找到这位客人的登记' };
    for (const p of photos) last = await attachNightSlip(spaceId, reg, p.id);
    return { board: last, error: null };
  } catch (e) {
    return { board: last, error: errorMessage(e) };
  }
}

/** 开单时（这一单、项目安排的一列）：选了过夜才出来，拍了先列在这里（能删），开单成功以后挂上 */
export function NightSlipDraft({ photos, onChange, onBusyChange, testId }: { photos: ImageRef[]; onChange: (next: ImageRef[]) => void; onBusyChange?: (busy: boolean) => void; testId: string }) {
  return (
    <div className="grid gap-1" data-testid={testId}>
      <p className="text-[12px] text-ink-3">
        <span className="font-semibold text-ink-2">{NIGHT_SLIP}</span>（选填）{photos.length ? `已拍 ${photos.length} 张，开单以后挂上` : '：不拍也能开单，开完在房间详情里补传'}
      </p>
      <ImagePicker value={photos} onChange={onChange} max={NIGHT_SLIP_MAX} upload={uploadNightSlip} capture="environment" addLabel="拍照" onBusyChange={onBusyChange} testId={`${testId}-add`} />
    </div>
  );
}

/**
 * 房间详情里一位过夜的客人：已经传了的缩略图（点开看大图），能补传的有「拍照补传」。
 * onAdd 把传好的那张挂到登记单上（挂不上的原因写在格子下面，比如开房超过 72 小时）
 */
export function NightSlipLine({ photos, onAdd, printPath, testId }: { photos: readonly RoomOvernightPhoto[]; onAdd?: (photo: ImageRef) => Promise<void>; printPath?: string; testId: string }) {
  const left = NIGHT_SLIP_MAX - photos.length;
  return (
    <div className="mt-1.5 grid gap-1" data-testid={testId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12px] text-ink-3">
          <span className="font-semibold text-ink-2">{NIGHT_SLIP}</span>
          <span data-testid={`${testId}-state`}>{photos.length ? ` · 已传 ${photos.length} 张` : onAdd ? ' · 待补传（选填）' : ' · 没传'}</span>
        </p>
        {printPath && (
          <PrintButton path={printPath} size="sm" testId={`${testId}-print`}>
            打印确认单
          </PrintButton>
        )}
      </div>
      {(photos.length > 0 || (onAdd && left > 0)) && (
        <div className="flex flex-wrap items-start gap-1.5">
          <ImageThumbs images={photos.map((p) => ({ id: p.id, url: p.url, thumb: p.thumbUrl }))} size={56} />
          {onAdd && left > 0 && (
            <ImagePicker
              value={[]}
              onChange={() => undefined}
              max={left}
              upload={async (file) => {
                const photo = await uploadNightSlip(file);
                await onAdd(photo);
                return photo;
              }}
              capture="environment"
              addLabel={photos.length ? '再拍一张' : '拍照补传'}
              testId={`${testId}-add`}
            />
          )}
        </div>
      )}
    </div>
  );
}
