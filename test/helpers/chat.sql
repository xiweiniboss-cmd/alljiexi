-- 2026-12-06 在线对话功能（D1 parse_log）
-- 会话表：每个访客开启一次对话生成一条记录；token_hash 存访客随机令牌的 SHA-256 十六进制，用于鉴权。
CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  site TEXT NOT NULL,
  page TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  device_id TEXT NOT NULL DEFAULT '',
  ua TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  unread_admin INTEGER NOT NULL DEFAULT 0,
  unread_user INTEGER NOT NULL DEFAULT 0,
  last_msg TEXT NOT NULL DEFAULT '',
  last_sender TEXT NOT NULL DEFAULT '',
  last_msg_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_cs_updated ON chat_sessions(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_cs_site_upd ON chat_sessions(site, updated_at DESC);

-- 消息表：仅支持文本与图片附件（R2 键 chat/<session_id>/...）
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  sender TEXT NOT NULL CHECK (sender IN ('user', 'admin')),
  body TEXT NOT NULL DEFAULT '',
  att_key TEXT NOT NULL DEFAULT '',
  att_type TEXT NOT NULL DEFAULT '',
  att_name TEXT NOT NULL DEFAULT '',
  att_size INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cm_sess_id ON chat_messages(session_id, id);

-- 管理员在线心跳（单行 k = 'admin'）
CREATE TABLE IF NOT EXISTS chat_presence (
  k TEXT PRIMARY KEY,
  last_seen INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
