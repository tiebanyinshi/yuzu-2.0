// 手牌板与后台手牌清单沿用同一个顺序。先分区和柜型，再按字母前缀、总长度及原牌号排。
// 只去掉 ASCII 数字，保留补零和两位字母的原始排序，避免每张手牌刷一次正则。
import type { Db } from '../../db';

export const tagOrder = (db: Db) => db`
  CASE t.zone WHEN 'male' THEN 0 WHEN 'female' THEN 1 ELSE 2 END, t.kind = 'vip', t.vip_level,
  translate(t.code, '0123456789', ''), length(t.code), t.code`;
