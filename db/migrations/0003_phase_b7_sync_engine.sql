-- =============================================================================
-- App-Agri-tech Central Backend — Phase B7 Migration (UP)
-- Offline Synchronization, Idempotency, Monotonic Pull Cursors & Conflicts
--
-- Infrastructure: Self-hosted PostgreSQL. Zero Google Cloud and zero Firebase.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Idempotency & Operation Ledger (One row per accepted client operation)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sync_operations (
    operation_id            TEXT PRIMARY KEY,
    queue_id                TEXT NOT NULL,
    idempotency_key         TEXT NOT NULL,
    actor_user_id           UUID NOT NULL,
    installation_id         UUID,
    entity_type             TEXT NOT NULL CHECK (
                                entity_type IN (
                                    'FARM',
                                    'FARM_BOUNDARY',
                                    'AFFECTED_AREA',
                                    'VISIT',
                                    'VISIT_SYMPTOM',
                                    'REVIEW_REQUEST_RESPONSE',
                                    'TREATMENT',
                                    'TREATMENT_FOLLOWUP'
                                )
                            ),
    operation_name          TEXT NOT NULL CHECK (
                                operation_name IN (
                                    'CREATE_FARM',
                                    'UPDATE_FARM',
                                    'CREATE_FARM_BOUNDARY',
                                    'CREATE_AFFECTED_AREA',
                                    'CREATE_VISIT',
                                    'UPDATE_VISIT',
                                    'CREATE_VISIT_SYMPTOM',
                                    'SUBMIT_REVIEW_REQUEST_RESPONSE',
                                    'CREATE_TREATMENT',
                                    'UPDATE_TREATMENT',
                                    'CREATE_TREATMENT_FOLLOWUP'
                                )
                            ),
    entity_id               UUID NOT NULL,
    payload_sha256          TEXT NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
    schema_version          INTEGER NOT NULL DEFAULT 1,
    client_sent_at          TIMESTAMPTZ,
    status                  TEXT NOT NULL CHECK (
                                status IN ('ACCEPTED', 'REJECTED', 'CONFLICT')
                            ),
    http_status             INTEGER NOT NULL,
    remote_ref              TEXT,
    entity_version          INTEGER,
    error_code              TEXT,
    error_message           TEXT,
    server_received_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT sync_operations_actor_idem_uniq UNIQUE (actor_user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_sync_operations_entity
    ON sync_operations (entity_type, entity_id, server_received_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_operations_actor_time
    ON sync_operations (actor_user_id, server_received_at DESC);

-- -----------------------------------------------------------------------------
-- 2. Entity Version Tracking (Optimistic Concurrency Control)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sync_entity_versions (
    entity_type             TEXT NOT NULL,
    entity_id               UUID NOT NULL,
    farm_id                 UUID NOT NULL REFERENCES farms(farm_id) ON DELETE RESTRICT,
    version                 INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    last_modified_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_modified_by        UUID NOT NULL,
    PRIMARY KEY (entity_type, entity_id)
);

-- -----------------------------------------------------------------------------
-- 3. Monotonic Change Feed (Supports Deterministic Cursor-Based Pull Sync)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sync_change_feed (
    change_seq              BIGSERIAL PRIMARY KEY,
    entity_type             TEXT NOT NULL CHECK (
                                entity_type IN (
                                    'DIAGNOSIS',
                                    'EXPERT_REVIEW',
                                    'REVIEW_REQUEST',
                                    'TOMBSTONE'
                                )
                            ),
    entity_id               UUID NOT NULL,
    farm_id                 UUID NOT NULL,
    visit_id                UUID,
    operation               TEXT NOT NULL CHECK (operation IN ('UPSERT', 'DELETE')),
    version                 INTEGER NOT NULL DEFAULT 1,
    payload_json            JSONB NOT NULL,
    changed_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sync_change_feed_farm_seq
    ON sync_change_feed (farm_id, change_seq ASC);
CREATE INDEX IF NOT EXISTS idx_sync_change_feed_changed_at
    ON sync_change_feed (changed_at ASC, change_seq ASC);

-- -----------------------------------------------------------------------------
-- 4. Authorized Deletion Tombstones
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sync_tombstones (
    tombstone_id            UUID PRIMARY KEY,
    entity_type             TEXT NOT NULL,
    entity_id               UUID NOT NULL,
    farm_id                 UUID NOT NULL,
    deleted_by_user_id      UUID NOT NULL,
    reason                  TEXT,
    change_seq              BIGINT NOT NULL REFERENCES sync_change_feed(change_seq) ON DELETE RESTRICT,
    deleted_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sync_tombstones_farm
    ON sync_tombstones (farm_id, deleted_at DESC);

-- -----------------------------------------------------------------------------
-- 5. Per-Installation Pull Cursor Checkpoints (Recovery After Interruption)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sync_pull_checkpoints (
    actor_user_id           UUID NOT NULL,
    installation_id         TEXT NOT NULL,
    last_change_seq         BIGINT NOT NULL DEFAULT 0,
    last_cursor             TEXT,
    last_pull_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (actor_user_id, installation_id)
);

-- -----------------------------------------------------------------------------
-- 6. Review Request Response History (Prevents Silent Overwrites)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS review_request_response_history (
    response_id             UUID PRIMARY KEY,
    request_id              UUID NOT NULL,
    farm_id                 UUID NOT NULL REFERENCES farms(farm_id) ON DELETE RESTRICT,
    visit_id                UUID NOT NULL,
    responded_by_user_id    UUID NOT NULL,
    response_text           TEXT NOT NULL CHECK (char_length(btrim(response_text)) > 0),
    client_responded_at     TIMESTAMPTZ,
    server_received_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    operation_id            TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_review_req_resp_history_req
    ON review_request_response_history (request_id, server_received_at DESC);

-- -----------------------------------------------------------------------------
-- 7. Treatments & Follow-ups (Android Sync Targets)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS treatments (
    treatment_id            UUID PRIMARY KEY,
    farm_id                 UUID NOT NULL REFERENCES farms(farm_id) ON DELETE RESTRICT,
    visit_id                UUID,
    diagnosis_id            UUID,
    treatment_type          TEXT NOT NULL,
    status                  TEXT NOT NULL,
    source                  TEXT NOT NULL,
    product_name            TEXT,
    active_ingredient       TEXT,
    dosage                  DOUBLE PRECISION,
    dosage_unit             TEXT,
    application_method      TEXT,
    water_volume_liters     DOUBLE PRECISION,
    target_area_description TEXT,
    applied_by_name         TEXT,
    cost_sdg                DOUBLE PRECISION,
    weather_condition       TEXT,
    planned_at              TIMESTAMPTZ,
    applied_at              TIMESTAMPTZ,
    notes                   TEXT,
    version                 INTEGER NOT NULL DEFAULT 1,
    installation_id         UUID,
    created_by_user_id      UUID NOT NULL,
    updated_by_user_id      UUID NOT NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS treatment_followups (
    followup_id             UUID PRIMARY KEY,
    farm_id                 UUID NOT NULL REFERENCES farms(farm_id) ON DELETE RESTRICT,
    treatment_id            UUID NOT NULL REFERENCES treatments(treatment_id) ON DELETE RESTRICT,
    followed_up_at          TIMESTAMPTZ NOT NULL,
    outcome                 TEXT NOT NULL,
    symptom_status_after    TEXT,
    symptom_severity_after  TEXT,
    observations            TEXT,
    side_effects_observed   TEXT,
    next_followup_due_at    TIMESTAMPTZ,
    recorded_by_name        TEXT,
    installation_id         UUID,
    created_by_user_id      UUID NOT NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------------------------------------
-- 8. Sync Conflict Log (Observability & Manual Resolution Queue)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sync_conflicts (
    conflict_id             UUID PRIMARY KEY,
    operation_id            TEXT NOT NULL,
    queue_id                TEXT NOT NULL,
    actor_user_id           UUID NOT NULL,
    entity_type             TEXT NOT NULL,
    entity_id               UUID NOT NULL,
    conflict_type           TEXT NOT NULL,
    reason                  TEXT NOT NULL,
    client_payload_sha256   TEXT NOT NULL,
    server_version          INTEGER,
    resolution_status       TEXT NOT NULL DEFAULT 'OPEN' CHECK (
                                resolution_status IN ('OPEN', 'RESOLVED_SERVER', 'RESOLVED_CLIENT', 'DISMISSED')
                            ),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sync_conflicts_open
    ON sync_conflicts (resolution_status, created_at DESC);

COMMIT;
