-- =============================================================================
-- App-Agri-tech Central Backend — Phase B5 Migration (UP)
-- Media Storage, Integrity Verification, Resumable Uploads & Failure Logging
--
-- Infrastructure: Self-hosted PostgreSQL + S3-compatible Object Storage (MinIO,
-- Ceph RGW, Garage, SeaweedFS, etc.). Zero Google Cloud and zero Firebase.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Extensible Media Category Registry (supports future categories cleanly)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS media_categories (
    category_code          TEXT PRIMARY KEY CHECK (category_code ~ '^[A-Z][A-Z0-9_]{2,63}$'),
    display_name           TEXT NOT NULL,
    allowed_mime_types     TEXT[] NOT NULL,
    max_file_size_bytes    BIGINT NOT NULL CHECK (max_file_size_bytes > 0),
    requires_visit         BOOLEAN NOT NULL DEFAULT FALSE,
    requires_review_req    BOOLEAN NOT NULL DEFAULT FALSE,
    requires_followup      BOOLEAN NOT NULL DEFAULT FALSE,
    is_active              BOOLEAN NOT NULL DEFAULT TRUE,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO media_categories (
    category_code, display_name, allowed_mime_types, max_file_size_bytes,
    requires_visit, requires_review_req, requires_followup
) VALUES
    (
        'VISIT_PHOTO',
        'Visit Field Photo',
        ARRAY['image/jpeg', 'image/png', 'image/webp'],
        10485760,
        TRUE, FALSE, FALSE
    ),
    (
        'REQUEST_ATTACHMENT',
        'Expert Review Request Attachment',
        ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
        20971520,
        FALSE, TRUE, FALSE
    ),
    (
        'FOLLOWUP_PHOTO',
        'Treatment Follow-up Photo',
        ARRAY['image/jpeg', 'image/png', 'image/webp'],
        10485760,
        FALSE, FALSE, TRUE
    )
ON CONFLICT (category_code) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 2. Media Objects Metadata (Binaries live in S3-compatible object storage)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS media_objects (
    media_id                  UUID PRIMARY KEY,
    -- Client-generated UUID (e.g. Android photoId / attachmentId) kept separate
    client_entity_id          UUID,
    media_category            TEXT NOT NULL REFERENCES media_categories(category_code) ON DELETE RESTRICT,
    storage_ref               TEXT NOT NULL UNIQUE,

    -- Relational links (farm_id required; others scoped by category)
    farm_id                   UUID NOT NULL REFERENCES farms(farm_id) ON DELETE RESTRICT,
    visit_id                  UUID,
    treatment_id              UUID,
    followup_id               UUID,
    request_id                UUID,

    -- Visit photo standardized slot (nullable for non-visit-photo categories)
    photo_slot_type           TEXT CHECK (
                                  photo_slot_type IS NULL OR photo_slot_type IN (
                                      'FIELD_OVERVIEW',
                                      'WHOLE_PLANT',
                                      'LEAF',
                                      'STEM',
                                      'TUBER',
                                      'ADDITIONAL_DETAIL'
                                  )
                              ),

    -- Scientific capture metadata preserved separately from server receive time
    captured_at               TIMESTAMPTZ,
    latitude                  DOUBLE PRECISION CHECK (latitude IS NULL OR (latitude >= -90.0 AND latitude <= 90.0)),
    longitude                 DOUBLE PRECISION CHECK (longitude IS NULL OR (longitude >= -180.0 AND longitude <= 180.0)),
    gps_accuracy_meters       DOUBLE PRECISION CHECK (gps_accuracy_meters IS NULL OR gps_accuracy_meters >= 0.0),
    location_quality          TEXT CHECK (
                                  location_quality IS NULL OR location_quality IN (
                                      'EXACT',
                                      'GOOD_APPROXIMATE',
                                      'WEAK_APPROXIMATE',
                                      'APPROXIMATE_ONLY'
                                  )
                              ),
    notes                     TEXT,

    -- Uploader & device identity derived from validated server auth context
    uploaded_by_user_id       UUID NOT NULL,
    installation_id           UUID,

    -- File integrity & MIME verification (original vs uploaded/compressed distinguished)
    declared_mime_type        TEXT NOT NULL,
    detected_mime_type        TEXT NOT NULL,
    file_size_bytes           BIGINT NOT NULL CHECK (file_size_bytes > 0),
    original_file_size_bytes  BIGINT CHECK (original_file_size_bytes IS NULL OR original_file_size_bytes > 0),
    content_sha256            TEXT NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
    original_sha256           TEXT CHECK (original_sha256 IS NULL OR original_sha256 ~ '^[0-9a-f]{64}$'),
    is_compressed             BOOLEAN NOT NULL DEFAULT FALSE,

    -- Opaque server-controlled S3 object reference (NO credentials stored here)
    storage_provider          TEXT NOT NULL DEFAULT 'S3_COMPATIBLE',
    bucket_name               TEXT NOT NULL,
    object_key                TEXT NOT NULL UNIQUE,
    etag                      TEXT,

    idempotency_key           TEXT,
    status                    TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (
                                  status IN ('ACTIVE', 'QUARANTINED', 'ARCHIVED')
                              ),
    created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    server_received_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT media_objects_lat_lon_pair_chk CHECK (
        (latitude IS NULL AND longitude IS NULL) OR
        (latitude IS NOT NULL AND longitude IS NOT NULL)
    ),
    CONSTRAINT media_objects_visit_farm_fk
        FOREIGN KEY (visit_id, farm_id) REFERENCES visits(visit_id, farm_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_media_objects_idempotency
    ON media_objects (uploaded_by_user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_media_objects_client_entity_hash
    ON media_objects (uploaded_by_user_id, client_entity_id, content_sha256)
    WHERE client_entity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_media_objects_farm ON media_objects (farm_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_media_objects_visit ON media_objects (visit_id) WHERE visit_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_media_objects_request ON media_objects (request_id) WHERE request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_media_objects_treatment ON media_objects (treatment_id) WHERE treatment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_media_objects_followup ON media_objects (followup_id) WHERE followup_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_media_objects_content_sha256 ON media_objects (content_sha256);

-- -----------------------------------------------------------------------------
-- 3. Resumable / Chunked Upload Sessions
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS media_upload_sessions (
    upload_id                 UUID PRIMARY KEY,
    media_id                  UUID NOT NULL UNIQUE,
    client_entity_id          UUID,
    media_category            TEXT NOT NULL REFERENCES media_categories(category_code) ON DELETE RESTRICT,

    farm_id                   UUID NOT NULL REFERENCES farms(farm_id) ON DELETE RESTRICT,
    visit_id                  UUID,
    treatment_id              UUID,
    followup_id               UUID,
    request_id                UUID,
    photo_slot_type           TEXT CHECK (
                                  photo_slot_type IS NULL OR photo_slot_type IN (
                                      'FIELD_OVERVIEW',
                                      'WHOLE_PLANT',
                                      'LEAF',
                                      'STEM',
                                      'TUBER',
                                      'ADDITIONAL_DETAIL'
                                  )
                              ),
    captured_at               TIMESTAMPTZ,
    latitude                  DOUBLE PRECISION CHECK (latitude IS NULL OR (latitude >= -90.0 AND latitude <= 90.0)),
    longitude                 DOUBLE PRECISION CHECK (longitude IS NULL OR (longitude >= -180.0 AND longitude <= 180.0)),
    gps_accuracy_meters       DOUBLE PRECISION CHECK (gps_accuracy_meters IS NULL OR gps_accuracy_meters >= 0.0),
    location_quality          TEXT CHECK (
                                  location_quality IS NULL OR location_quality IN (
                                      'EXACT',
                                      'GOOD_APPROXIMATE',
                                      'WEAK_APPROXIMATE',
                                      'APPROXIMATE_ONLY'
                                  )
                              ),
    notes                     TEXT,

    uploaded_by_user_id       UUID NOT NULL,
    installation_id           UUID,

    expected_mime_type        TEXT NOT NULL,
    expected_size_bytes       BIGINT NOT NULL CHECK (expected_size_bytes > 0),
    original_file_size_bytes  BIGINT CHECK (original_file_size_bytes IS NULL OR original_file_size_bytes > 0),
    expected_content_sha256   TEXT NOT NULL CHECK (expected_content_sha256 ~ '^[0-9a-f]{64}$'),
    original_sha256           TEXT CHECK (original_sha256 IS NULL OR original_sha256 ~ '^[0-9a-f]{64}$'),
    idempotency_key           TEXT,

    bucket_name               TEXT NOT NULL,
    object_key                TEXT NOT NULL,
    s3_upload_id              TEXT,

    bytes_received            BIGINT NOT NULL DEFAULT 0 CHECK (bytes_received >= 0),
    status                    TEXT NOT NULL DEFAULT 'INITIATED' CHECK (
                                  status IN ('INITIATED', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'ABORTED', 'EXPIRED')
                              ),
    failure_reason            TEXT,
    created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at                TIMESTAMPTZ NOT NULL,
    completed_at              TIMESTAMPTZ,

    CONSTRAINT media_upload_sessions_lat_lon_pair_chk CHECK (
        (latitude IS NULL AND longitude IS NULL) OR
        (latitude IS NOT NULL AND longitude IS NOT NULL)
    ),
    CONSTRAINT media_upload_sessions_visit_farm_fk
        FOREIGN KEY (visit_id, farm_id) REFERENCES visits(visit_id, farm_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS media_upload_parts (
    upload_id                 UUID NOT NULL REFERENCES media_upload_sessions(upload_id) ON DELETE CASCADE,
    part_number               INTEGER NOT NULL CHECK (part_number >= 1 AND part_number <= 10000),
    byte_length               BIGINT NOT NULL CHECK (byte_length > 0),
    part_sha256               TEXT NOT NULL CHECK (part_sha256 ~ '^[0-9a-f]{64}$'),
    part_etag                 TEXT NOT NULL,
    uploaded_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (upload_id, part_number)
);

CREATE INDEX IF NOT EXISTS idx_media_upload_sessions_owner_status
    ON media_upload_sessions (uploaded_by_user_id, status, expires_at);

-- -----------------------------------------------------------------------------
-- 4. Append-Only Upload Failure Log (retain_local_copy is ALWAYS TRUE)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS media_upload_failures (
    failure_id                UUID PRIMARY KEY,
    request_id                TEXT,
    upload_id                 UUID,
    actor_user_id             UUID,
    installation_id           UUID,
    media_category            TEXT,
    client_entity_id          UUID,
    idempotency_key           TEXT,
    farm_id                   UUID,
    reason_code               TEXT NOT NULL,
    message                   TEXT NOT NULL,
    retain_local_copy         BOOLEAN NOT NULL DEFAULT TRUE CHECK (retain_local_copy = TRUE),
    created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_media_upload_failures_created
    ON media_upload_failures (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_media_upload_failures_actor
    ON media_upload_failures (actor_user_id, created_at DESC);

COMMIT;
