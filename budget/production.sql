-- Mandatory after schema.sql in the dedicated shared production D1.
-- Only install while disabled. A second existing open permit aborts installation.
-- The unresolved attempt itself is the global interlock. No clock or lease expiry.
CREATE UNIQUE INDEX IF NOT EXISTS rf_one_unresolved
 ON rf_attempt((1)) WHERE upstream_http IS NULL AND actual IS NULL;

-- A paid path needs an explicit per-request receipt contract. The administrator's
-- balance endpoint may be estimate-only when its price is verified to be zero.
CREATE TRIGGER IF NOT EXISTS rf_require_contract BEFORE INSERT ON rf_attempt
 WHEN NOT EXISTS (
   SELECT 1 FROM rf_price p WHERE p.path=NEW.path AND p.points=NEW.estimated
   AND ((p.points BETWEEN 1 AND 9007199254740991
     AND length(trim(p.receipt_field))>0 AND p.receipt_scale BETWEEN 1 AND 9007199254740991)
     OR (p.path='/story/web/points/api-key/balance' AND p.points=0 AND p.receipt_field IS NULL))
 )
 BEGIN
   SELECT RAISE(IGNORE);
 END;

-- Atomic even if an older writer confirms a malformed paid receipt without
-- separately closing rf_control. A rolled back UPDATE leaves the index occupied.
CREATE TRIGGER IF NOT EXISTS rf_unknown_cost AFTER UPDATE OF upstream_http ON rf_attempt
 WHEN NEW.estimated>0 AND NEW.upstream_http IS NOT NULL AND NEW.actual IS NULL
 BEGIN
   UPDATE rf_control SET enabled=0 WHERE id=1;
 END;
