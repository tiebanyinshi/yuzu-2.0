-- 员工小程序：过渡期柚子饭堂的账号也能登录（店主 2026-11-29，docs/ACCOUNT_UNIFY.md 第 4 节，UA1）。
-- 还没有 WCP 账号（人事统一开账号以前）、或者饭堂密码不够 WCP 规则的人，用饭堂账号登录员工小程序时只发一个「饭堂身份」的会话：
-- 只能用吃饭（饭卡码、菜单、点赞；负责人扫码登记）和巡场，WCP 的接口一律进不来。
--   · 会话本身就是柚子饭堂原来的会话（canteen_sessions，30 天滑动；饭卡停用、改密码、重新开通时照饭堂原来的规矩失效）；
--   · 这张表只多记一笔「是员工小程序发的」：员工小程序端口只认这里有的饭堂令牌（饭堂网页的 Cookie 拿到这里不认），
--     饭堂会话删了这一行跟着删。
-- 只建新表，不改已有的表。回滚：docs/rollback/652_staffmp_canteen_sessions.down.sql。

CREATE TABLE staffmp_canteen_sessions (
  token_hash   text PRIMARY KEY REFERENCES canteen_sessions (token_hash) ON DELETE CASCADE,
  employee_id  bigint NOT NULL REFERENCES canteen_employees (id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE staffmp_canteen_sessions IS '员工小程序（docs/ACCOUNT_UNIFY.md 第 4 节）：过渡期用柚子饭堂账号登录员工小程序发的饭堂身份会话（canteen_sessions 的标记，删了跟着删）';
CREATE INDEX staffmp_canteen_sessions_employee_idx ON staffmp_canteen_sessions (employee_id);
