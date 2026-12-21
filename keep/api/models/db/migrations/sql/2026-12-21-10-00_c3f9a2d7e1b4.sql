-- c3f9a2d7e1b4: index workflow execution logs by execution and timestamp
--
-- get_workflow_execution_with_logs() filters by workflow_execution_id and
-- orders by timestamp. Without an index this full-scans millions of rows.
--
-- Applying: CONCURRENTLY cannot run inside a transaction block - run this
-- file with psql WITHOUT wrapping it in BEGIN/COMMIT. ON_ERROR_STOP makes psql
-- abort before the UPDATE below if any statement fails.

\set ON_ERROR_STOP on

-- Serialize concurrent runs (e.g. multiple API pods starting at once) across
-- the check, drop, create, validation and alembic_version update. Use a
-- non-blocking try so a waiting session never holds a snapshot that blocks the
-- holder's CREATE INDEX CONCURRENTLY. If another run holds the lock, exit
-- non-zero and let the caller retry. If any statement fails, psql exits and
-- the session-level lock is released.
SELECT pg_try_advisory_lock(3853196563404307551) AS lock_acquired \gset

\if :lock_acquired
-- A failed CONCURRENTLY build can leave an INVALID index behind and
-- IF NOT EXISTS would then silently skip it. Drop the invalid leftover first.
SELECT EXISTS (
    SELECT 1
    FROM pg_index i
    WHERE i.indexrelid = to_regclass('idx_workflowexecutionlog_execution_timestamp')
      AND i.indrelid = to_regclass('workflowexecutionlog')
      AND NOT i.indisvalid
) AS drop_invalid_index \gset

\if :drop_invalid_index
DROP INDEX CONCURRENTLY IF EXISTS idx_workflowexecutionlog_execution_timestamp;
\endif

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_workflowexecutionlog_execution_timestamp
    ON workflowexecutionlog (workflow_execution_id, timestamp);

-- Refuse to advance alembic_version unless the index exists and is valid.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        WHERE i.indexrelid = to_regclass('idx_workflowexecutionlog_execution_timestamp')
          AND i.indrelid = to_regclass('workflowexecutionlog')
          AND i.indisvalid
    ) THEN
        RAISE EXCEPTION 'idx_workflowexecutionlog_execution_timestamp is missing or invalid';
    END IF;
END
$$;

UPDATE alembic_version SET version_num='c3f9a2d7e1b4' WHERE alembic_version.version_num = '67ff7efffed4';

SELECT pg_advisory_unlock(3853196563404307551);
\else
\echo 'Could not acquire migration advisory lock; another migration is running. Retry later.'
DO $$
BEGIN
    RAISE EXCEPTION 'Could not acquire migration advisory lock 3853196563404307551';
END
$$;
\endif

-- Post-apply sanity check: indisvalid must be t.
-- SELECT i.indisvalid FROM pg_index i
--   WHERE i.indexrelid = to_regclass('idx_workflowexecutionlog_execution_timestamp')
--     AND i.indrelid = to_regclass('workflowexecutionlog');
--
-- Post-apply plan check: must NOT be "Seq Scan on workflowexecutionlog".
-- EXPLAIN (ANALYZE, BUFFERS) SELECT id, workflow_execution_id, timestamp, message, context
--   FROM workflowexecutionlog
--   WHERE workflow_execution_id = '<execution-id>'
--   ORDER BY timestamp ASC;
