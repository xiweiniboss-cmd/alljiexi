-- Apply only to the dedicated shared D1. No production defaults or resets.
CREATE TABLE IF NOT EXISTS rf_day (
 day TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 network_limit INTEGER NOT NULL DEFAULT 30 CHECK(network_limit >= 0),
 daily_points INTEGER NOT NULL CHECK(daily_points >= 0),
 opening_points INTEGER NOT NULL CHECK(opening_points >= 0),
 reserve INTEGER NOT NULL CHECK(reserve >= 0)
) STRICT;
CREATE TABLE IF NOT EXISTS rf_price (
 path TEXT PRIMARY KEY, points INTEGER NOT NULL CHECK(points >= 0),
 receipt_field TEXT, receipt_scale INTEGER NOT NULL DEFAULT 1 CHECK(receipt_scale > 0)
) STRICT;
CREATE TABLE IF NOT EXISTS rf_attempt (
 request_id TEXT NOT NULL, owner TEXT NOT NULL, ordinal INTEGER NOT NULL,
 candidate TEXT NOT NULL, day TEXT NOT NULL, network TEXT NOT NULL,
 site TEXT NOT NULL, path TEXT NOT NULL, estimated INTEGER NOT NULL,
 upstream_http INTEGER, actual INTEGER CHECK(actual IS NULL OR actual >= 0), PRIMARY KEY(request_id, ordinal), UNIQUE(request_id,candidate)
) STRICT;
CREATE INDEX IF NOT EXISTS rf_network ON rf_attempt(day,network);
CREATE INDEX IF NOT EXISTS rf_spend ON rf_attempt(day,estimated);

CREATE TABLE IF NOT EXISTS rf_control (
 id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
) STRICT;
INSERT INTO rf_control(id,enabled) VALUES(1,0) ON CONFLICT DO NOTHING;

-- A receipt above the configured maximum invalidates the price assumption.
CREATE TRIGGER IF NOT EXISTS rf_underpriced AFTER UPDATE OF actual ON rf_attempt
WHEN NEW.actual > NEW.estimated BEGIN
 UPDATE rf_control SET enabled=0 WHERE id=1;
END;
