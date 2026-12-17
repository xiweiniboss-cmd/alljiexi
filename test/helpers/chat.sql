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
-- Apply after live-chat. No rewrite of legacy messages or sessions.
CREATE TABLE IF NOT EXISTS chat_uploads (
  att_key TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','live','removing','confirm','done')),
  due INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_upload_due ON chat_uploads(due) WHERE state IN ('pending','removing','confirm');
CREATE INDEX IF NOT EXISTS idx_chat_attachment ON chat_messages(att_key) WHERE att_key <> '';

CREATE TABLE IF NOT EXISTS chat_receipts (
  operation TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  message_id INTEGER NOT NULL UNIQUE,
  fingerprint TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_receipt_session ON chat_receipts(session_id);

-- One D1 statement. RAISE(ABORT) also rolls back an ignored/zero-row write.
CREATE VIEW IF NOT EXISTS chat_submit AS
  SELECT NULL AS operation, NULL AS fingerprint, NULL AS session_id, NULL AS site,
    NULL AS sender, NULL AS body, NULL AS preview, NULL AS att_key,
    NULL AS att_type, NULL AS att_name, NULL AS att_size, NULL AS created_at WHERE 0;

CREATE TRIGGER IF NOT EXISTS chat_submit_insert INSTEAD OF INSERT ON chat_submit
BEGIN
  UPDATE chat_uploads SET state='live',due=0
    WHERE att_key=NEW.att_key AND session_id=NEW.session_id AND state='pending';
  SELECT CASE WHEN NEW.att_key<>'' AND changes()<>1 THEN RAISE(ABORT,'inactive upload') END;

  INSERT INTO chat_messages(session_id,sender,body,att_key,att_type,att_name,att_size,created_at)
    VALUES(NEW.session_id,NEW.sender,NEW.body,NEW.att_key,NEW.att_type,NEW.att_name,NEW.att_size,NEW.created_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'missing message') END;
  INSERT INTO chat_receipts(operation,session_id,message_id,fingerprint)
    VALUES(NEW.operation,NEW.session_id,last_insert_rowid(),NEW.fingerprint);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'missing receipt') END;

  UPDATE chat_sessions SET status='open',
    unread_admin=CASE WHEN NEW.sender='user' THEN unread_admin+1 ELSE 0 END,
    unread_user=unread_user+(NEW.sender='admin'),
    last_msg=NEW.preview,last_sender=NEW.sender,last_msg_at=NEW.created_at,updated_at=NEW.created_at
    WHERE id=NEW.session_id AND site=NEW.site;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'missing session') END;
END;

-- Protect legacy insert paths too. Once claimed, a key cannot become live again.
CREATE TRIGGER IF NOT EXISTS chat_message_guard BEFORE INSERT ON chat_messages
WHEN NOT EXISTS (SELECT 1 FROM chat_sessions WHERE id=NEW.session_id)
  OR EXISTS (SELECT 1 FROM chat_uploads WHERE att_key=NEW.att_key
    AND (state<>'live' OR session_id<>NEW.session_id))
BEGIN
  SELECT RAISE(ABORT,'inactive chat or attachment');
END;

CREATE TRIGGER IF NOT EXISTS chat_remove_session AFTER DELETE ON chat_sessions
BEGIN
  -- Leave in-flight PUTs on their original grace period.
  INSERT INTO chat_uploads(att_key,session_id,state,due)
    SELECT att_key,OLD.id,'removing',0 FROM chat_messages
    WHERE session_id=OLD.id AND att_key<>'' AND instr(att_key,'chat/'||OLD.id||'/')=1
    ON CONFLICT(att_key) DO UPDATE SET state='removing',due=0,attempts=0
    WHERE session_id=OLD.id AND state='live';
  DELETE FROM chat_receipts WHERE session_id=OLD.id;
  DELETE FROM chat_messages WHERE session_id=OLD.id;
  SELECT CASE WHEN EXISTS(SELECT 1 FROM chat_messages WHERE session_id=OLD.id)
    THEN RAISE(ABORT,'incomplete deletion') END;
END;
