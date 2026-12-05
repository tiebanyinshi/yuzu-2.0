// 培训内容在库里、库外之间搬（QM14 S2 兼容入口；S6 起通用搬运器统一收口到 blob-moves.ts）

import type { Sql } from '../db';
import type { BlobStore } from '../lib/blob-store';
import { backfillDomainBlobs, pullBackDomainBlobs, type BlobMoveOptions, type BlobMoveReport } from './blob-moves';

export type { BlobMoveReport };

export function backfillTrainingBlobs(sql: Sql, store: BlobStore, opts: BlobMoveOptions): Promise<BlobMoveReport> {
  return backfillDomainBlobs(sql, store, 'training', opts);
}

export function pullBackTrainingBlobs(sql: Sql, store: BlobStore | null, opts: BlobMoveOptions): Promise<BlobMoveReport> {
  return pullBackDomainBlobs(sql, store, 'training', opts);
}
