# App-Agri-tech — التصميم المنطقي لقاعدة البيانات (المرحلة B1)

> **الوضع (Mode):** `DESIGN AND DOCUMENTATION ONLY — NO IMPLEMENTATION`  
> **المحرك المستهدف:** PostgreSQL 16 + PostGIS 3.4 (ذاتي الاستضافة بالكامل — بدون Google Cloud أو Firebase).  
> **المرجع المكاني:** `WGS84 / EPSG:4326` للهندسة المخزنة + حسابات المسافة/المساحة الدقيقة عبر `geography`.  
> **حالة التصميم:** جميع الجداول والحقول أدناه **`PROPOSED`** للتصميم المنطقي؛ الجداول الموجودة فعلياً كمسودات SQL في `db/migrations/0001..0004` مشار إليها بوسم **`VERIFIED` (كملفات نصية غير مُنفّذة على DB حية)**.

---

## 1. المبادئ العلمية وقواعد النزاهة العامة (`PROPOSED`)

1. **غياب التشخيص ≠ نبات سليم:** يُحظر تماماً استخدام قيمة افتراضية مثل `HEALTHY` عند غياب التشخيص؛ الحالة الابتدائية هي `UNEXAMINED`.
2. **غياب البيانات ≠ غياب المرض/الظاهرة:** الحقول الرقمية والمكانية والزمنية غير المتوفرة تبقى `NULL` ولا تُحوَّل إلى `0` أو `(0, 0)` أبداً.
3. **الحفاظ على التاريخ:** الزيارات، حدود المزرعة السابقة، ردود طلبات المراجعة، التشخيصات، الملاحظات العلمية، وسجلات التدقيق هي سجلات تاريخية غير قابلة للكتابة فوقها أو الحذف الفيزيائي.
4. **ثبات المفاتيح الأساسية:** معرّفات `UUID` (مع تفضيل UUID v7 للسجلات المولدة ميدانياً) لا يُعاد توليدها عند المزامنة. `short_code` فهرس **غير فريد**.
5. **الحذف والأرشفة:** الجداول العلمية والشخصية تعتمد `ON DELETE RESTRICT` مع حالة `status`/`is_active`/`archived_at` بدلاً من الحذف الفيزيائي؛ قرارات الحذف القانوني لحماية الخصوصية **`REQUIRES OWNER APPROVAL`**.
6. **توقيت مزدوج:** تخزين توقيت العميل/الملاحظة (`*_at`) وتوقيت استلام الخادم (`server_received_at`) بشكل منفصل دائماً.

---

## 2. الجداول الأساسية (22 جدولاً منطقياً على الأقل)

### 2.1 `users` — المستخدمون (`PROPOSED` | `UNRESOLVED`: لا توجد Migration SQL مستقلة لها محلياً)
- **الغرض:** حفظ حسابات جميع الفاعلين في النظام ودورة حياتهم.
- **الحقول:** `user_id (UUID)`, `email (TEXT)`, `phone (TEXT NULL)`, `full_name (TEXT)`, `password_hash (TEXT)`, `status (TEXT: PENDING_ACTIVATION|ACTIVE|SUSPENDED|DEACTIVATED)`, `token_version (INT)`, `last_login_at (TIMESTAMPTZ NULL)`, `suspended_at (TIMESTAMPTZ NULL)`, `deactivated_at (TIMESTAMPTZ NULL)`, `status_reason (TEXT NULL)`, `created_by_user_id (UUID NULL)`, `created_at (TIMESTAMPTZ)`, `updated_at (TIMESTAMPTZ)`.
- **PK:** `user_id`. **FK:** `created_by_user_id → users(user_id) ON DELETE RESTRICT`.
- **Constraints:** `UNIQUE (lower(email))`, `CHECK (token_version >= 1)`, `CHECK` على قيم `status`.
- **Indexes:** فهرس فريد على `lower(email)`، فهرس على `status`.
- **الاحتفاظ والحذف:** لا حذف فيزيائي؛ انتقال إلى `DEACTIVATED` مع حفظ `created_at`/`updated_at` وسجل التدقيق.

### 2.2 `roles`, `permissions`, `role_permissions`, `user_roles` — الأدوار والصلاحيات (`PROPOSED`)
- **الغرض:** فصل تعريف الأدوار (`FIELD_REPRESENTATIVE`, `AGRICULTURAL_EXPERT`, `ADMINISTRATOR`, وأي أدوار مستقبلية) عن الصلاحيات الدقيقة لإلغاء الصلابة البرمجية.
- **الحقول:**
  - `roles`: `role_id (UUID)`, `role_code (TEXT UNIQUE)`, `display_name_ar (TEXT)`, `description (TEXT NULL)`, `is_system (BOOLEAN)`, `created_at`.
  - `permissions`: `permission_id (UUID)`, `permission_code (TEXT UNIQUE)`, `resource (TEXT)`, `action (TEXT)`, `description (TEXT NULL)`.
  - `role_permissions`: `role_id (UUID)`, `permission_id (UUID)`, `granted_at`, `granted_by_user_id (UUID NULL)`.
  - `user_roles`: `user_id (UUID)`, `role_id (UUID)`, `assigned_at`, `assigned_by_user_id (UUID NULL)`, `revoked_at (TIMESTAMPTZ NULL)`.
- **PKs:** `role_id`, `permission_id`, `(role_id, permission_id)`, `(user_id, role_id, assigned_at)`.
- **Constraints / Indexes:** فهارس على `user_roles(user_id) WHERE revoked_at IS NULL` و`role_permissions(role_id)`.
- **الاحتفاظ:** إبطال عبر `revoked_at` بدلاً من الحذف للحفاظ على إمكانية إثبات من كان يملك صلاحية في تاريخ معين.

### 2.3 `expert_qualifications` — مؤهلات واعتماد الخبراء (`PROPOSED` | `REQUIRES OWNER APPROVAL`)
- **الغرض:** توثيق أهلية الخبير الزراعي وتخصصاته ونطاقه قبل السماح له باعتماد تشخيصات علمية.
- **الحقول:** `qualification_id (UUID)`, `user_id (UUID)`, `specialization (TEXT)`, `academic_degree (TEXT NULL)`, `institution (TEXT NULL)`, `license_reference (TEXT NULL)`, `disease_scope_tags (TEXT[])`, `verification_status (TEXT: PENDING|VERIFIED|EXPIRED|REVOKED)`, `verified_by_user_id (UUID NULL)`, `verified_at (TIMESTAMPTZ NULL)`, `valid_from (DATE NULL)`, `valid_until (DATE NULL)`, `notes (TEXT NULL)`, `created_at`, `updated_at`.
- **PK:** `qualification_id`. **FKs:** `user_id → users`, `verified_by_user_id → users`.
- **Constraints:** `CHECK (valid_until IS NULL OR valid_from IS NULL OR valid_until >= valid_from)`.
- **Indexes:** `(user_id, verification_status)`, `GIN (disease_scope_tags)`.
- **الاحتفاظ:** لا حذف فيزيائي؛ تغيير `verification_status` إلى `EXPIRED`/`REVOKED` لإثبات صلاحية التشخيصات التاريخية وقت صدورها.

### 2.4 `field_agents` — بيانات المندوبين الميدانيين (`PROPOSED`)
- **الغرض:** ربط حساب المستخدم المندوب بملف التشغيل الميداني والنطاق الجغرافي المُسند.
- **الحقول:** `agent_id (UUID)`, `user_id (UUID UNIQUE)`, `employee_code (TEXT NULL)`, `assigned_state (TEXT)`, `assigned_localities (TEXT[])`, `supervisor_user_id (UUID NULL)`, `assignment_status (TEXT: ACTIVE|ON_LEAVE|INACTIVE)`, `started_at (DATE NULL)`, `ended_at (DATE NULL)`, `created_at`, `updated_at`.
- **PK:** `agent_id`. **FKs:** `user_id → users`, `supervisor_user_id → users`.
- **Constraints:** `UNIQUE (user_id)`, `CHECK (ended_at IS NULL OR started_at IS NULL OR ended_at >= started_at)`. (يُحظر اعتماد `employee_code` كإثبات هوية).
- **Indexes:** `(assigned_state, assignment_status)`, `GIN (assigned_localities)`.
- **الاحتفاظ:** أرشفة عبر `assignment_status='INACTIVE'` و`ended_at`.

### 2.5 `installations` / `devices` و`sessions` و`refresh_tokens` — المنصات والأجهزة والجلسات (`PROPOSED`)
- **الغرض:** تتبع تطبيقات Android المثبتة والأجهزة المرتبطة بها وإدارة الجلسات وتدوير الرموز.
- **الحقول (`installations_devices`):** `installation_id (UUID)`, `user_id (UUID)`, `platform (TEXT: ANDROID|WEB|OTHER)`, `device_manufacturer (TEXT NULL)`, `device_model (TEXT NULL)`, `os_version (TEXT NULL)`, `app_version (TEXT NULL)`, `status (TEXT: ACTIVE|REVOKED)`, `registered_at`, `last_seen_at`, `revoked_at (TIMESTAMPTZ NULL)`, `revoked_by_user_id (UUID NULL)`, `revoke_reason (TEXT NULL)`.
- **الحقول (`auth_sessions`):** `session_id (UUID)`, `user_id (UUID)`, `installation_id (UUID NULL)`, `token_family_id (UUID)`, `status (TEXT: ACTIVE|REVOKED|EXPIRED)`, `ip_address (INET NULL)`, `user_agent (TEXT NULL)`, `created_at`, `last_used_at`, `expires_at`, `revoked_at (TIMESTAMPTZ NULL)`, `revoked_reason (TEXT NULL)`.
- **الحقول (`refresh_tokens`):** `token_id (UUID)`, `token_hash (TEXT UNIQUE — SHA-256 فقط)`, `family_id (UUID)`, `session_id (UUID)`, `user_id (UUID)`, `installation_id (UUID NULL)`, `issued_at`, `expires_at`, `rotated_at (TIMESTAMPTZ NULL)`, `replaced_by_token_id (UUID NULL)`, `revoked_at (TIMESTAMPTZ NULL)`, `revoked_reason (TEXT NULL)`.
- **FKs:** جميعها تشير إلى `users`/`installations_devices`/`auth_sessions` بـ `ON DELETE RESTRICT`.
- **Indexes:** `auth_sessions(user_id, status)`, `refresh_tokens(family_id)`, `refresh_tokens(expires_at)`.
- **الاحتفاظ:** الاحتفاظ بسجلات الأجهزة والجلسات للتدقيق؛ حذف/تطهير الرموز المنتهية فقط بعد نافذة التدقيق المعتمدة (`REQUIRES OWNER APPROVAL`).

### 2.6 `farms` — المزارع (`PROPOSED` | `VERIFIED` جزئياً في `0001_phase_b4_geospatial_domain.sql`)
- **الغرض:** السجل الأساسي للمزرعة مع الموقع الإداري والمرجع الجغرافي ومعلومات المحصول وحماية بيانات المزارع.
- **الحقول:** `farm_id (UUID)`, `short_code (TEXT — غير فريد)`, `farm_name_or_code (TEXT)`, `farmer_reference (TEXT NULL — PII محمي)`, `state (TEXT)`, `locality (TEXT)`, `area_name (TEXT NULL)`, `latitude (DOUBLE NULL)`, `longitude (DOUBLE NULL)`, `location_geom (geometry(Point,4326) NULL)`, `gps_accuracy_meters (DOUBLE NULL)`, `location_quality (TEXT NULL: EXACT|GOOD_APPROXIMATE|WEAK_APPROXIMATE|APPROXIMATE_ONLY)`, `location_captured_at (TIMESTAMPTZ NULL)`, `crop_type (TEXT NULL)`, `potato_variety (TEXT NULL)`, `planting_date (TIMESTAMPTZ NULL)`, `planting_date_precision (TEXT NULL)`, `planting_date_source (TEXT NULL)`, `farm_area_hectares (DOUBLE NULL)`, `notes (TEXT NULL)`, `diagnosis_summary_status (TEXT DEFAULT 'UNEXAMINED')`, `owner_user_id (UUID)`, `registered_at (TIMESTAMPTZ)`, `installation_id (UUID NULL)`, `row_version (INT DEFAULT 1)`, `archived_at (TIMESTAMPTZ NULL)`, `created_at`, `updated_at`, `created_by_user_id (UUID)`, `updated_by_user_id (UUID)`.
- **PK:** `farm_id`. **FKs:** `owner_user_id`, `created_by_user_id`, `updated_by_user_id → users`, `installation_id → installations_devices`.
- **Constraints:** `lat/lon/location_geom` متلازمة (إما جميعها `NULL` أو جميعها مضبوطة ضمن المدى `[-90,90]` و`[-180,180]`)، `SRID = 4326`، `farm_area_hectares > 0`، **`UNEXAMINED` افتراضياً وليس `HEALTHY`**.
- **Indexes:** `short_code` (غير فريد)، `(lower(state), lower(locality))`, `owner_user_id`, `GIN trgm` على الاسم، و`GIST` على `location_geom` و`location_geom::geography`.
- **العلاقات:** `1:N` مع `farm_boundaries`, `visits`, `review_requests`, `climate_observations`, `satellite_observations`، و`M:N` مع الخبراء عبر جدول `expert_farm_assignments` (`PROPOSED` بدلاً من مصفوفة UUID عند الحاجة لتدقيق الإسناد).
- **الاحتفاظ:** أرشفة عبر `archived_at`؛ لا حذف فيزيائي.

### 2.7 `farm_boundaries` — حدود المزرعة متعددة الإصدارات (`PROPOSED` | `VERIFIED` جزئياً في `0001`)
- **الغرض:** حفظ كل إصدارات الحدود الهندسية دون فقدان الهندسة الأصلية أو ترقية دقتها صمتاً.
- **الحقول:** `boundary_id (UUID)`, `farm_id (UUID)`, `version_number (INT)`, `label (TEXT NULL)`, `geometry_type (TEXT: POLYGON|MULTIPOLYGON)`, `raw_geojson (TEXT)`, `geom (geometry(Geometry,4326))`, `srid (INT = 4326)`, `is_geometry_valid (BOOLEAN)`, `geometry_validation_reason (TEXT NULL)`, `server_area_hectares (DOUBLE NULL)`, `client_area_hectares (DOUBLE NULL)`, `server_centroid_lat/lon (DOUBLE NULL)`, `boundary_source (TEXT: GPS_WALK|MANUAL_DRAW|IMPORTED_GEOJSON|SURVEY_DEVICE|SATELLITE_DIGITIZED|ESTIMATED)`, `boundary_quality (TEXT)`, `captured_at (TIMESTAMPTZ)`, `is_current (BOOLEAN)`, `notes (TEXT NULL)`, `installation_id (UUID NULL)`, `created_at`, `server_received_at`, `created_by_user_id (UUID)`.
- **PK:** `boundary_id`. **FKs:** `farm_id → farms ON DELETE RESTRICT`.
- **Constraints:** `UNIQUE (farm_id, version_number)`، فهرس فريد جزئي `WHERE is_current = TRUE` لكل `farm_id`، `ST_SRID(geom)=4326`، `GeometryType IN ('POLYGON','MULTIPOLYGON')`.
- **Indexes:** `GIST(geom)`, `GIST(geom::geography)`, `(farm_id, version_number DESC)`.
- **الاحتفاظ:** سجل تاريخي غير قابل للتعديل أو الحذف (يُسمح فقط بخفض `is_current` من `true` إلى `false`).

### 2.8 `visits` — الزيارات الميدانية (`PROPOSED` | `VERIFIED` جزئياً في `0001`)
- **الغرض:** سجل ميداني غير قابل للتغيير يلتقط حالة المحصول والأعراض في لحظة زمنية محددة.
- **الحقول:** `visit_id (UUID)`, `farm_id (UUID)`, `visited_at (TIMESTAMPTZ)`, `recorded_by_user_id (UUID)`, `recorded_by_name (TEXT)`, `latitude/longitude (DOUBLE NULL)`, `location_geom (geometry(Point,4326) NULL)`, `gps_accuracy_meters (DOUBLE NULL)`, `location_quality (TEXT NULL)`, `location_captured_at (TIMESTAMPTZ NULL)`, `growth_stage (TEXT)`, `symptom_status (TEXT: NO_SYMPTOMS_OBSERVED|SYMPTOMS_PRESENT|UNCERTAIN)`, `symptom_severity (TEXT)`, `first_symptom_observed_at (TIMESTAMPTZ NULL)`, `observation_source (TEXT)`, `field_notes (TEXT NULL)`, `expert_review_status (TEXT)`, `installation_id (UUID NULL)`, `client_clock_skew_warning (BOOLEAN DEFAULT FALSE)`, `server_received_at (TIMESTAMPTZ)`, `created_at`.
- **PK:** `visit_id`. **FKs:** `farm_id → farms`, `recorded_by_user_id → users`.
- **Constraints:** `UNIQUE (visit_id, farm_id)` لدعم مفاتيح خارجية مركبة، `lat/lon` متلازمة أو `NULL`، فصل تام بين `symptom_status` و`diagnosis_status`.
- **Indexes:** `(farm_id, visited_at DESC)`, `recorded_by_user_id`, `expert_review_status`, `GIST(location_geom)`.
- **الاحتفاظ:** **غير قابل للاستبدال أو التعديل العلمي أو الحذف**. تغييرات حالة المراجعة تُخزن كأحداث إلحاقية (`visit_review_status_events`).

### 2.9 `visit_photos` — صور الزيارات (`PROPOSED` | مدمجة منطقياً حالياً في `media_objects` ضمن `0002`)
- **الغرض:** جدول مخصص (أو عرض متخصص فوق `media_objects`) يربط صور الزيارة بخانة الصورة والميتاداتا العلمية.
- **الحقول:** `photo_id (UUID)`, `media_object_id (UUID UNIQUE)`, `farm_id (UUID)`, `visit_id (UUID)`, `photo_slot_type (TEXT)`, `captured_at (TIMESTAMPTZ NULL)`, `latitude/longitude (DOUBLE NULL)`, `gps_accuracy_meters (DOUBLE NULL)`, `location_quality (TEXT NULL)`, `notes (TEXT NULL)`, `uploaded_by_user_id (UUID)`, `is_active (BOOLEAN DEFAULT TRUE)`, `replaced_by_photo_id (UUID NULL)`, `created_at`.
- **PK:** `photo_id`. **FKs:** مركب `(visit_id, farm_id) → visits(visit_id, farm_id) ON DELETE RESTRICT`, `media_object_id → media_objects`.
- **Indexes:** `(visit_id, photo_slot_type)`, `(farm_id, is_active)`.
- **الاحتفاظ:** لا حذف فيزيائي للصور المرفوعة؛ التعطيل عبر `is_active = FALSE` وربط `replaced_by_photo_id`.

### 2.10 `symptoms` (`visit_symptoms`) — الأعراض (`PROPOSED` | `VERIFIED` في `0001`)
- **الغرض:** تفصيل عدة أعراض مرصودة في الزيارة الواحدة.
- **الحقول:** `symptom_id (UUID)`, `visit_id (UUID)`, `farm_id (UUID)`, `symptom_category (TEXT)`, `plant_part (TEXT NULL)`, `severity (TEXT)`, `incidence_percent (DOUBLE NULL CHECK 0..100)`, `notes (TEXT NULL)`, `recorded_at (TIMESTAMPTZ)`, `recorded_by_user_id (UUID)`, `created_at`.
- **PK:** `symptom_id`. **FK:** مركب `(visit_id, farm_id) → visits`.
- **Indexes:** `(visit_id, symptom_category)`, `farm_id`.
- **الاحتفاظ:** سجل إلحاقي تاريخي.

### 2.11 `affected_areas` — المناطق المتأثرة (`PROPOSED` | `VERIFIED` في `0001`)
- **الغرض:** حفظ عدة بؤر/مناطق متأثرة جغرافياً داخل كل زيارة.
- **الحقول:** `area_id (UUID)`, `farm_id (UUID)`, `visit_id (UUID)`, `area_type (TEXT)`, `geometry_type (TEXT: POINT|POLYGON|MULTIPOLYGON)`, `raw_geojson (TEXT)`, `geom (geometry(Geometry,4326))`, `is_geometry_valid (BOOLEAN)`, `geometry_quality (TEXT)`, `server_area_hectares (DOUBLE NULL)`, `captured_at (TIMESTAMPTZ)`, `notes (TEXT NULL)`, `created_by_user_id (UUID)`, `created_at`, `server_received_at`.
- **PK:** `area_id`. **FK:** مركب `(visit_id, farm_id) → visits ON DELETE RESTRICT`.
- **Constraints:** `ST_SRID(geom)=4326`، عدم تحويل الجودة التقريبية إلى `EXACT`.
- **Indexes:** `GIST(geom)`, `GIST(geom::geography)`, `(visit_id, area_type)`.
- **الاحتفاظ:** غير قابل للحذف الفيزيائي.

### 2.12 `review_requests` — طلبات المراجعة (`PROPOSED` | `UNRESOLVED`: لا توجد Migration SQL مستقلة كاملة بعد)
- **الغرض:** إدارة طلبات الخبير الزراعي للحصول على معلومات أو صور إضافية من المندوب.
- **الحقول:** `request_id (UUID)`, `request_number (TEXT UNIQUE)`, `farm_id (UUID)`, `visit_id (UUID)`, `requested_by_expert_user_id (UUID)`, `requested_details (TEXT)`, `status (TEXT: OPEN_AWAITING_REP|RESPONDED_PENDING_SYNC|SENT_TO_EXPERT|CLOSED)`, `latest_response_id (UUID NULL)`, `closed_at (TIMESTAMPTZ NULL)`, `closed_by_user_id (UUID NULL)`, `row_version (INT DEFAULT 1)`, `created_at`, `updated_at`.
- **PK:** `request_id`. **FKs:** `(visit_id, farm_id) → visits`, `requested_by_expert_user_id → users`, `closed_by_user_id → users`.
- **Indexes:** `(farm_id, status)`, `(requested_by_expert_user_id, status)`, `(visit_id)`.
- **الاحتفاظ:** لا حذف فيزيائي؛ تُغلق بـ `status='CLOSED'`.

### 2.13 `review_responses` — سجل ردود طلبات المراجعة (`PROPOSED` | `VERIFIED` جزئياً كـ `review_request_response_history` في `0003`)
- **الغرض:** حفظ كل رد أو توضيح متسلسل من المندوب دون الكتابة فوق الردود السابقة.
- **الحقول:** `response_id (UUID)`, `request_id (UUID)`, `farm_id (UUID)`, `visit_id (UUID)`, `responded_by_user_id (UUID)`, `response_text (TEXT)`, `installation_id (UUID NULL)`, `client_responded_at (TIMESTAMPTZ NULL)`, `server_received_at (TIMESTAMPTZ)`.
- **PK:** `response_id`. **FKs:** `request_id → review_requests`, `responded_by_user_id → users`.
- **Indexes:** `(request_id, server_received_at ASC)`.
- **الاحتفاظ:** إلحاقي فقط (`append-only`).

### 2.14 `diagnoses` — التشخيصات العلمية (`PROPOSED` | `UNRESOLVED`: لا توجد Migration SQL مستقلة كاملة بعد)
- **الغرض:** تخزين التشخيصات العلمية المعتمدة أو المشتبه بها أو المستبعدة الصادرة حصراً عن الخبراء الزراعيين.
- **الحقول:** `diagnosis_id (UUID)`, `farm_id (UUID)`, `visit_id (UUID)`, `expert_user_id (UUID)`, `expert_qualification_id (UUID NULL)`, `diagnosis_status (TEXT: PENDING_REVIEW|SUSPECTED|CONFIRMED|RULED_OUT|INCONCLUSIVE)`, `condition_category (TEXT)`, `disease_or_stress_name (TEXT NULL)`, `confidence_level (TEXT NULL: LOW|MEDIUM|HIGH)`, `evidence_basis (TEXT NULL)`, `expert_notes (TEXT NULL)`, `expert_examined_at (TIMESTAMPTZ NULL)`, `diagnosis_confirmed_at (TIMESTAMPTZ NULL)`, `superseded_by_diagnosis_id (UUID NULL)`, `created_at`, `server_received_at`.
- **PK:** `diagnosis_id`. **FKs:** `(visit_id, farm_id) → visits`, `expert_user_id → users`, `expert_qualification_id → expert_qualifications`.
- **Constraints:** `CHECK (diagnosis_status <> 'CONFIRMED' OR diagnosis_confirmed_at IS NOT NULL)`؛ **لا توجد قيمة `HEALTHY` افتراضية ولا يُفترض خلو المرض من غياب صف التشخيص**.
- **Indexes:** `(visit_id, created_at DESC)`, `(farm_id, diagnosis_status)`, `expert_user_id`.
- **الاحتفاظ:** غير قابل للتعديل أو الحذف؛ التصحيح يتم بصف تشخيص جديد وربط `superseded_by_diagnosis_id`.

### 2.15 `treatments` — العلاجات (`PROPOSED` | `VERIFIED` جزئياً في `0003`)
- **الغرض:** تسجيل التدخلات العلاجية أو الوقائية المرتبطة بزيارة (مع إبقاء الحقول الاختيارية `NULL` عند عدم معرفتها).
- **الحقول:** `treatment_id (UUID)`, `farm_id (UUID)`, `visit_id (UUID)`, `diagnosis_id (UUID NULL)`, `treatment_type (TEXT)`, `product_or_method_name (TEXT NULL)`, `active_ingredient (TEXT NULL)`, `dosage (TEXT NULL)`, `application_method (TEXT NULL)`, `applied_at (TIMESTAMPTZ NULL)`, `cost_amount (NUMERIC NULL)`, `cost_currency (TEXT NULL)`, `notes (TEXT NULL)`, `status (TEXT: PLANNED|APPLIED|CANCELLED)`, `version (INT DEFAULT 1)`, `created_by_user_id (UUID)`, `updated_by_user_id (UUID)`, `created_at`, `updated_at`.
- **PK:** `treatment_id`. **FKs:** `(visit_id, farm_id) → visits`, `diagnosis_id → diagnoses`.
- **Constraints:** `cost_amount IS NULL OR cost_amount >= 0`، `version >= 1`.
- **Indexes:** `(farm_id, visit_id)`, `diagnosis_id`.
- **الاحتفاظ:** لا حذف فيزيائي؛ الإلغاء عبر `status='CANCELLED'`.

### 2.16 `treatment_followups` — متابعات العلاجات (`PROPOSED` | `VERIFIED` جزئياً في `0003`)
- **الغرض:** تتبع الاستجابة الميدانية بعد العلاج دون استنتاج القضاء التام على المرض تلقائياً.
- **الحقول:** `followup_id (UUID)`, `treatment_id (UUID)`, `farm_id (UUID)`, `visit_id (UUID NULL)`, `observed_at (TIMESTAMPTZ)`, `outcome (TEXT: NO_CHANGE|APPARENT_IMPROVEMENT|WORSENED|UNCERTAIN|FOLLOWUP_NEEDED)`, `notes (TEXT NULL)`, `recorded_by_user_id (UUID)`, `created_at`, `server_received_at`.
- **PK:** `followup_id`. **FKs:** `treatment_id → treatments`, `farm_id → farms`, `visit_id → visits`, `recorded_by_user_id → users`.
- **Indexes:** `(treatment_id, observed_at DESC)`, `farm_id`.
- **الاحتفاظ:** سجل إلحاقي تاريخي.

### 2.17 `attachments` (و`media_objects`) — المرفقات والتخزين (`PROPOSED` | `VERIFIED` كـ `media_objects` في `0002`)
- **الغرض:** إدارة جميع الملفات والمرفقات (صور زيارات، مرفقات طلبات، صور متابعة، فئات مستقبلية) وتخزين مراجع التخزين وبصمات السلامة فقط.
- **الحقول:** `media_id (UUID)`, `client_entity_id (UUID)`, `media_category (TEXT FK → media_categories)`, `farm_id (UUID)`, `visit_id (UUID NULL)`, `request_id (UUID NULL)`, `treatment_id (UUID NULL)`, `followup_id (UUID NULL)`, `declared_mime_type (TEXT)`, `detected_mime_type (TEXT)`, `file_size_bytes (BIGINT)`, `original_file_size_bytes (BIGINT NULL)`, `content_sha256 (CHAR(64))`, `original_sha256 (CHAR(64) NULL)`, `is_compressed (BOOLEAN)`, `storage_provider (TEXT)`, `bucket_name (TEXT)`, `object_key (TEXT)`, `storage_ref (TEXT UNIQUE)`, `etag (TEXT NULL)`, `uploaded_by_user_id (UUID)`, `installation_id (UUID NULL)`, `idempotency_key (TEXT NULL)`, `captured_at (TIMESTAMPTZ NULL)`, `latitude/longitude/gps_accuracy_meters (DOUBLE NULL)`, `status (TEXT: ACTIVE|QUARANTINED|ARCHIVED)`, `created_at`, `server_received_at`.
- **PK:** `media_id`. **Constraints:** `content_sha256 ~ '^[0-9a-f]{64}$'`، `UNIQUE (uploaded_by_user_id, idempotency_key)` عند وجود المفتاح.
- **Indexes:** `(farm_id, media_category)`, `visit_id`, `request_id`, `followup_id`, `content_sha256`.
- **الاحتفاظ:** لا حذف فيزيائي للملفات العلمية؛ حفظ سجل إخفاقات الرفع مع `retain_local_copy = TRUE`.

### 2.18 `sync_operations` — عمليات المزامنة (`PROPOSED` | `VERIFIED` في `0003`)
- **الغرض:** سجل تدقيق وتشغيل لكل عملية دفع/سحب، بما في ذلك المرفوضة والمتعارضة.
- **الحقول:** `operation_id (TEXT)`, `queue_id (TEXT)`, `actor_user_id (UUID)`, `installation_id (UUID NULL)`, `entity_type (TEXT)`, `operation_name (TEXT)`, `entity_id (UUID)`, `payload_sha256 (CHAR(64))`, `schema_version (INT)`, `client_sent_at (TIMESTAMPTZ NULL)`, `status (TEXT: ACCEPTED|REJECTED|CONFLICT)`, `http_status (INT)`, `remote_ref (TEXT NULL)`, `entity_version (INT NULL)`, `error_code (TEXT NULL)`, `error_message (TEXT NULL)`, `server_received_at`.
- **PK:** `operation_id`. **Indexes:** `(entity_type, entity_id, server_received_at DESC)`, `(actor_user_id, server_received_at DESC)`.
- **الجداول المساندة المقترحة:** `sync_change_feed (change_seq BIGSERIAL)`, `sync_tombstones`, `sync_pull_checkpoints`, `sync_conflicts`.

### 2.19 `idempotency_records` — سجلات التكرار الآمن (`PROPOSED` | مدمج حالياً مع `sync_operations` في `0003`)
- **الغرض:** فصل منطق منع التكرار (يمكن استخدامه لكل APIs الدفع والكتابة، وليس المزامنة فقط) بضمان ذرية المعاملة.
- **الحقول:** `idempotency_record_id (UUID)`, `scope_key (TEXT — actor_user_id أو installation_id)`, `idempotency_key (TEXT)`, `http_method (TEXT)`, `endpoint_path (TEXT)`, `request_payload_sha256 (CHAR(64))`, `response_status (INT)`, `response_body_json (JSONB)`, `expires_at (TIMESTAMPTZ — سياسة مقترحة 180–365 يوماً)`, `created_at`.
- **PK:** `idempotency_record_id`. **Constraints:** `UNIQUE (scope_key, idempotency_key, endpoint_path)`، يُحظر حفظ ردود `401`/`403`/`408`/`429`/`5xx`.
- **Indexes:** `expires_at` للتنظيف الآمن بعد انتهاء مدة الاحتفاظ (`REQUIRES OWNER APPROVAL`).

### 2.20 `audit_logs` — سجلات التدقيق (`PROPOSED` | `UNRESOLVED`: لا توجد Migration SQL مستقلة لها بعد)
- **الغرض:** سجل غير قابل للتلاعب لجميع الإجراءات الأمنية والإدارية والعلمية.
- **الحقول:** `audit_id (UUID)`, `occurred_at (TIMESTAMPTZ)`, `action (TEXT)`, `actor_user_id (UUID NULL)`, `actor_role (TEXT NULL)`, `installation_id (UUID NULL)`, `target_type (TEXT NULL)`, `target_id (TEXT NULL)`, `outcome (TEXT: ALLOWED|DENIED|FAILED)`, `reason_code (TEXT NULL)`, `request_id (UUID NULL)`, `ip_address (INET NULL)`, `user_agent (TEXT NULL)`, `details_json (JSONB — محجوب الأسرار)`.
- **PK:** `audit_id`. **Indexes:** `(occurred_at DESC)`, `(actor_user_id, occurred_at DESC)`, `(target_type, target_id)`, `(action, outcome)`.
- **الاحتفاظ:** إلحاقي فقط (`append-only` مع Trigger يمنع `UPDATE`/`DELETE`). مدة الأرشفة/التدوير **`REQUIRES OWNER APPROVAL`**.

### 2.21 `climate_observations` — الملاحظات المناخية (`PROPOSED` | `VERIFIED` في `0004`)
- **الغرض:** تخزين المتغيرات المناخية المستقبلية مع النسب العلمي الكامل.
- **الحقول:** `observation_id (UUID)`, `farm_id (UUID NULL)`, `grid_cell_id (UUID NULL)`, `observed_at (TIMESTAMPTZ NULL)`, `interval_start/interval_end (TIMESTAMPTZ NULL)`, `variable_name (TEXT: AIR_TEMPERATURE|RELATIVE_HUMIDITY|RAINFALL|WIND_SPEED|SOLAR_RADIATION|VAPOR_PRESSURE_DEFICIT|SOIL_MOISTURE)`, `value (DOUBLE NULL)`, `unit (TEXT)`, `data_tier (TEXT: RAW|DERIVED|INTERPOLATED)`, `interpolation_method (TEXT NULL)`, `parent_observation_ids (UUID[])`, `source_name (TEXT)`, `source_dataset_version (TEXT)`, `soil_depth_cm_min/max (DOUBLE NULL)`, `original_spatial_resolution_meters (DOUBLE)`, `claimed_spatial_resolution_meters (DOUBLE NULL)`, `original_temporal_resolution (TEXT)`, `quality_flag (TEXT)`, `quality_details (JSONB)`, `missing_data_status (TEXT)`, `processing_version_id (TEXT NULL)`, `formula_applied (TEXT NULL)`, `ingested_at`, `superseded_by_observation_id (UUID NULL)`.
- **Constraints:** وجود `farm_id` أو `grid_cell_id`، `missing_data_status = 'PRESENT' ⇔ value IS NOT NULL`، **`INTERPOLATED` يلزم وجود `interpolation_method`**، **`claimed >= original` للدقة المكانية**.
- **الاحتفاظ:** غير قابل للتعديل أو الحذف (تصحيح عبر صف جديد و`superseded_by_observation_id`).

### 2.22 `satellite_observations` (مع `satellite_scenes` و`scientific_grid_cells`) — ملاحظات الأقمار الصناعية (`PROPOSED` | `VERIFIED` في `0004`)
- **الغرض:** تخزين نطاقات `Sentinel-2` والمؤشرات الطيفية (`NDVI`, `NDRE`, `NDWI_MCFEETERS`, `NDWI_GAO`, `MNDWI_XU`, `MSAVI`, `EVI`, `CI_RED_EDGE`) ونطاقات `Sentinel-1` (`VV`, `VH`) والمؤشرات الرادارية المشتقة.
- **الحقول:** `observation_id (UUID)`, `scene_id (UUID FK → satellite_scenes)`, `farm_id (UUID NULL)`, `grid_cell_id (UUID NULL)`, `sensor (TEXT: SENTINEL_2_MSI|SENTINEL_1_SAR)`, `acquisition_at (TIMESTAMPTZ)`, `band_or_index (TEXT — يُمنع الاسم الغامض NDWI)`, `data_tier (TEXT: RAW|DERIVED|INTERPOLATED)`, `value (DOUBLE NULL)`, `unit (TEXT)`, `aggregation_stat (TEXT)`, `spatial_resolution_meters (DOUBLE)`, `claimed_spatial_resolution_meters (DOUBLE NULL)`, `cloud_coverage_percent (DOUBLE NULL — إلزامي NULL لـ Sentinel-1)`, `valid_pixel_ratio (DOUBLE NULL)`, `quality_mask_ref (TEXT NULL)`, `quality_mask_summary (JSONB)`, `missing_data_mask_ref (TEXT NULL)`, `missing_data_status (TEXT)`, `interpolation_method (TEXT NULL)`, `source_scene_identifier (TEXT)`, `processing_version_id (TEXT)`, `formula_applied (TEXT NULL)`, `original_source_provenance (JSONB)`, `ingested_at`, `superseded_by_observation_id (UUID NULL)`.
- **Indexes:** `(farm_id, band_or_index, acquisition_at DESC)`, `(grid_cell_id, band_or_index, acquisition_at DESC)`, `(scene_id, band_or_index)` + فهرس `GIST` على `satellite_scenes.footprint_geom` و`scientific_grid_cells.geom`.
- **الاحتفاظ:** غير قابل للتعديل أو الحذف؛ الخام والمشتق منفصلان دائماً.

---

## 3. ملخص العلاقات الرئيسية (Logical ERD Summary)

- `users (1) ──< (N) user_roles >── (1) roles (1) ──< (N) role_permissions >── (1) permissions`
- `users (1) ──< (N) expert_qualifications`, `users (1) ── (0..1) field_agents`, `users (1) ──< (N) installations_devices ──< (N) auth_sessions ──< (N) refresh_tokens`
- `farms (1) ──< (N) farm_boundaries` *(إصدار واحد `is_current=true`)*
- `farms (1) ──< (N) visits (1) ──< (N) { visit_photos, symptoms, affected_areas, review_requests, diagnoses, treatments }`
- `review_requests (1) ──< (N) review_responses`
- `treatments (1) ──< (N) treatment_followups`
- `media_objects / attachments` مرتبطة بـ `farm_id` و(زيارة / طلب / علاج / متابعة)
- `farms / scientific_grid_cells (1) ──< (N) { climate_observations, satellite_observations }`
- `satellite_scenes (1) ──< (N) satellite_observations`

---

## 4. فجوات مقارنةً بملفات SQL المحلية الحالية (`VERIFIED`)

| العنصر | الحالة المحلية الحالية | الإجراء المطلوب قبل التنفيذ |
| --- | --- | --- |
| `users`, `roles`, `permissions`, `role_permissions`, `user_roles`, `expert_qualifications`, `field_agents`, `installations_devices`, `auth_sessions`, `refresh_tokens`, `audit_logs` | غير موجودة كملف Migration SQL | إنشاء تصميم Migration معتمد بعد موافقة صاحب المشروع |
| `review_requests`, `diagnoses` | غير موجودة كجداول SQL كاملة (توجد مراجع منطقية في `0003`) | توحيدها في Migration معتمدة قبل ربط PostgreSQL |
| `visit_photos` / `attachments` | مدمجة في `media_objects` داخل `0002` | التأكيد هل تبقى موحدة أم تُضاف View/جداول متخصصة |
| `idempotency_records` | مدمجة حالياً في `sync_operations` داخل `0003` | القرار بين جدول مستقل أم الإبقاء عليها مدمجة |
| `0001..0004` | موجودة نصياً لكن **لم تُختبر على PostgreSQL حية** | اختبار فعلي بعد توفير بيئة PostgreSQL/PostGIS |
