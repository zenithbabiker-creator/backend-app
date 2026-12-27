# App-Agri-tech — عقد API REST المقترح (المرحلة B1)

> **الوضع (Mode):** `DESIGN AND DOCUMENTATION ONLY — NO IMPLEMENTATION`  
> **الحالة العامة للعقد:** **`PROPOSED`** — **لم يُتفق عليه رسمياً بعد** من قِبَل فرق Android أو Dashboard.  
> **تحذير التحقق:** لم يتم فحص مستودع Android أو Dashboard مباشرة في هذه المهمة. أي إشارات إلى حالة Android الحالية (مثل عدم اكتمال نظام تسجيل الدخول، الحاجة إلى عقد Metadata واضح لرفع الصور، وحاجة السحب إلى Pagination) مأخوذة من **وثائق محلية سابقة فقط** وتُعامَل باعتبارها نقاطاً **`UNRESOLVED`** تتطلب تحققاً ومراجعة مباشرة من فريق Android قبل اعتمادها.  
> **قيد بنية تحتية:** صفر Google Cloud، صفر Firebase/Firestore. جميع الـ Endpoints مبنية على REST/HTTPS ذاتي الاستضافة.

---

## 1. الاتفاقيات العامة للعقد (`PROPOSED`)

- **Base URL:** `https://<backend-host>/api/v1` (TLS 1.2+ إلزامي في الإنتاج).
- **التنسيق:** JSON UTF-8 (`Content-Type: application/json`)، ما عدا رفع الملفات الثنائية.
- **التوقيت:** ISO-8601 UTC (`2026-12-26T12:00:00Z`)؛ دعم التحويل الاختياري إلى `Africa/Khartoum` في التصديرات (`UNRESOLVED` — توحيد epoch ms مقابل ISO-8601 مع Android).
- **رؤوس الطلب الشائعة:**
  - `Authorization: Bearer <access_token>` (إلزامي لكل المسارات غير العامة).
  - `Idempotency-Key: <uuid>` (إلزامي لعمليات الدفع/الإنشاء التي يعيد العميل محاولتها).
  - `X-Installation-Id: <uuid-v4>` (مُعرّف التثبيت — يُتحقق منه مقابل الجلسة ولا يُستخدم وحده كمصادقة).
  - `X-Client-Version`, `X-Schema-Version` (اختياريان لمتابعة توافق الإصدارات).
- **مغلف الخطأ الموحد (Error Envelope):**
```json
{
  "accepted": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "وصف واضح بدون تسريب تفاصيل داخلية أو stack trace",
    "requestId": "uuid",
    "timestamp": "2026-12-26T12:00:00.000Z",
    "retryAfterSeconds": 60
  }
}
```
  *(قاعدة صارمة: أي عملية مرفوضة أو متعارضة تعيد **HTTP 4xx/5xx** مع `accepted: false` — يُحظر إعادة `200 OK` مع `accepted: false`.)*
- **أكواد الخطأ القياسية:** `400 VALIDATION_ERROR`, `401 AUTH_REQUIRED|TOKEN_EXPIRED|INVALID_CREDENTIALS|SESSION_REVOKED|DEVICE_REVOKED`, `403 FORBIDDEN|RESOURCE_OUT_OF_SCOPE|ACCOUNT_INACTIVE`, `404 NOT_FOUND`, `409 CONFLICT|IDEMPOTENCY_PAYLOAD_MISMATCH|IMMUTABLE_RECORD|CLOSED_REQUEST`, `413 PAYLOAD_TOO_LARGE`, `415 UNSUPPORTED_MEDIA_TYPE`, `422 INTEGRITY_CHECK_FAILED`, `429 RATE_LIMITED` (مع `Retry-After`), `500 INTERNAL_ERROR`, `503 SERVICE_UNAVAILABLE`.
- **الترقيم القياسي (Pagination):** مؤشر معتم ثابت (`?cursor=<opaque>&limit=100` حيث `limit <= 500`) مع استجابة `{ items, nextCursor, hasMore }`.

---

## 2. المصادقة وإدارة الجلسات (`Authentication`) — **`PROPOSED` | `UNRESOLVED` توافق Android**

| Method | Path | Auth | Permission | Request Schema | Response Schema | Validation / Errors | Idempotency | Pagination | Offline Behavior |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `POST` | `/auth/login` | Public | — | `{ email, password, device?: { installationId, platform, model, appVersion } }` | `200 { accessToken, refreshToken, expiresInSeconds, user, sessionId, installationId }` | تحقق كلمة المرور (constant-time)، حالة `ACTIVE`، قفل تدريجي. أخطاء: `400`, `401`, `403`, `429`. | لا (ينشئ جلسة جديدة) | لا | يتطلب اتصالاً؛ يُحفظ الرمز مشفراً محلياً فقط |
| `POST` | `/auth/refresh` | Refresh Token | — | `{ refreshToken, installationId? }` | `200 { accessToken, refreshToken, expiresInSeconds }` | تدوير الرمز؛ كشف إعادة الاستخدام يُبطل العائلة. أخطاء: `401`, `429`. | غير قابل للتكرار الآمن بعد التدوير (استخدام واحد) | لا | يُنفذ قبل طابور المزامنة عند `401` |
| `POST` | `/auth/logout` | Bearer أو Refresh | ذاتي | `{ refreshToken? }` | `204 No Content` | إبطال الجلسة والرموز المرتبطة. أخطاء: `401`. | آمن عند الإعادة | لا | يمسح الرموز المحلية دائماً حتى لو فشل الاتصال |
| `POST` | `/auth/logout-all` | Bearer | ذاتي | `{}` | `204 No Content` | رفع `tokenVersion` وإبطال جميع الجلسات. | آمن عند الإعادة | لا | يتطلب اتصالاً |
| `GET` | `/auth/me` | Bearer | ذاتي | — | `200 { user, roles, permissions, sessionId, installationId }` | لا يُرجع `passwordHash` أو رموز. | آمن (`GET`) | لا | يُخزن محلياً للعرض فقط دون اعتباره صلاحية خادم |
| `POST` | `/auth/change-password` | Bearer | ذاتي | `{ currentPassword, newPassword }` | `204 No Content` | سياسة قوة كلمة المرور + إبطال جميع الجلسات الأخرى. أخطاء: `400`, `401`, `429`. | لا | لا | يتطلب اتصالاً |
| `GET` | `/auth/sessions` | Bearer | ذاتي | — | `200 { items: PublicSessionDto[] }` | إرجاع جلسات المستخدم فقط. | آمن | اختياري | يتطلب اتصالاً |
| `DELETE` | `/auth/sessions/:sessionId` | Bearer | ذاتي | — | `204 No Content` | `403` إذا كانت الجلسة لمستخدم آخر. | آمن | لا | يتطلب اتصالاً |
| `POST` | `/devices/register` | Bearer | ذاتي | `{ installationId, platform, manufacturer, model, osVersion, appVersion }` | `200/201 { device }` | `installationId` UUID v4؛ منع الاستيلاء على جهاز مستخدم آخر أو فك حظر `REVOKED` (`403`/`409`). | Upsert آمن لنفس المالك | لا | يُرسل عند أول تسجيل دخول أو تحديث التطبيق |
| `POST` | `/devices/:installationId/revoke` | Bearer | مالك الجهاز أو Admin | `{ reason? }` | `200 { device }` | إبطال فوري للجلسات المرتبطة. | آمن | لا | يتطلب اتصالاً |

---

## 3. إدارة المستخدمين والأدوار والصلاحيات (`User & Role Management`) — **`PROPOSED`**

| Method | Path | Auth | Permission | Request Schema | Response Schema | Validation / Errors | Idempotency | Pagination | Offline Behavior |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `GET` | `/admin/users` | Bearer | `users:read` | Query: `role`, `status`, `q` | `200 { items, nextCursor, hasMore }` | منع كشف `passwordHash`. `403` لغير الإداري. | آمن | Cursor (`limit<=100`) | Dashboard فقط |
| `POST` | `/admin/users` | Bearer | `users:write` | `{ email, fullName, roleCode, temporaryPassword, assignedStates?, phone? }` | `201 { user }` | بريد فريد (`409`)، كلمة مرور مؤقتة قوية (`400`). | `Idempotency-Key` موصى به | لا | Dashboard فقط |
| `GET` | `/admin/users/:userId` | Bearer | `users:read` | — | `200 { user, fieldAgent?, qualifications? }` | `404` إن لم يوجد. | آمن | لا | Dashboard فقط |
| `PATCH` | `/admin/users/:userId` | Bearer | `users:write` | `{ fullName?, phone?, roleCode?, assignedStates? }` | `200 { user }` | منع خفض صلاحية آخر `ADMINISTRATOR` نشط (`409`). | `expectedVersion` اختياري | لا | Dashboard فقط |
| `POST` | `/admin/users/:userId/status` | Bearer | `users:manage_status` | `{ status: ACTIVE|SUSPENDED|DEACTIVATED, reason }` | `200 { user }` | منع تعليق/تعطيل الحساب الذاتي أو آخر إداري (`409`). | آمن للحالة نفسها | لا | Dashboard فقط |
| `GET` | `/admin/roles` | Bearer | `roles:read` | — | `200 { items: RoleWithPermissions[] }` | قراءة فقط ما لم يُعتمد إنشاء أدوار مخصصة. | آمن | لا | Dashboard فقط |
| `PUT` | `/admin/users/:userId/expert-qualifications` | Bearer | `experts:verify` | `{ specialization, academicDegree?, licenseRef?, diseaseScopeTags[], validFrom?, validUntil?, verificationStatus }` | `200 { qualification }` | التحقق من النطاق الزمني. `REQUIRES OWNER APPROVAL` لشروط الاعتماد. | `Idempotency-Key` | لا | Dashboard فقط |
| `POST` | `/admin/assignments/expert` | Bearer | `assignments:write` | `{ expertUserId, farmIds?, states? }` | `200 { assignment }` | التحقق أن المستخدم يحمل دور `AGRICULTURAL_EXPERT`. | آمن (Upsert) | لا | Dashboard فقط |

---

## 4. إدارة المزارع (`Farm Management`) — **`PROPOSED`**

| Method | Path | Auth | Permission | Request Schema | Response Schema | Validation / Errors | Idempotency | Pagination | Offline Behavior |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `POST` | `/farms` | Bearer | `farms:create` | `{ farmId, farmNameOrCode, farmerReference?, state, locality, areaName?, latitude?, longitude?, gpsAccuracyMeters?, locationQuality?, cropType?, potatoVariety?, plantingDate?, plantingDatePrecision?, farmAreaHectares?, notes? }` | `201 { farm, version, duplicateCandidates[] }` | `ownerUserId` يُشتق من الرمز فقط؛ `diagnosisSummaryStatus` يُضبط `UNEXAMINED` من الخادم؛ إقران `lat/lon` أو `NULL`. | `Idempotency-Key` + نفس `farmId`/hash ← `200 replayed`؛ اختلاف ← `409`. | لا | قابل للتخزين المحلي ثم الدفع |
| `GET` | `/farms` | Bearer | `farms:read` | Query: `state`, `locality`, `status`, `updatedSince` | `200 { items, nextCursor, hasMore }` | نطاق الملكية/الإسناد؛ إخفاء `farmerReference` حسب الدور. | آمن | Cursor | يُدعم التخزين المحلي |
| `GET` | `/farms/:farmId` | Bearer | `farms:read` | — | `200 { farm, currentBoundary?, version }` | `403` خارج النطاق، `404` غير موجود. | آمن | لا | يُقرأ محلياً/مزامنة |
| `PATCH` | `/farms/:farmId` | Bearer | `farms:update` | `{ expectedVersion, farmNameOrCode?, potatoVariety?, notes?, ... }` | `200 { farm, version }` | منع تعديل `farmId`, `ownerUserId`, `diagnosisSummaryStatus`. تعارض إصدار ← `409`. | `Idempotency-Key` | لا | تعارض الإصدار لا يُحل بالكتابة العمياء |
| `POST` | `/farms/duplicate-candidates` | Bearer | `farms:read` | `{ name?, state, locality, latitude?, longitude?, radiusMeters? }` | `200 { candidates[], autoMerged: false }` | كشف فقط دون دمج المعرفات الأصلية. | آمن | `limit<=50` | اختياري عند الاتصال |

---

## 5. إدارة حدود المزرعة (`Farm Boundary Management`) — **`PROPOSED`**

| Method | Path | Auth | Permission | Request Schema | Response Schema | Validation / Errors | Idempotency | Pagination | Offline Behavior |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `POST` | `/farms/:farmId/boundaries` | Bearer | `boundaries:create` | `{ boundaryId, geometryGeoJson, boundarySource, boundaryQuality, capturedAt, notes?, clientAreaHectares? }` | `201 { boundary, versionNumber, validationWarnings[] }` | `EPSG:4326` فقط؛ `Polygon`/`MultiPolygon` فقط؛ حفظ `rawGeoJson`؛ عدم ترقية الدقة التقريبية؛ خفض `isCurrent` للإصدار السابق ذرياً. | `Idempotency-Key` | لا | قابل للدفع غير المتصل بعد وجود المزرعة |
| `GET` | `/farms/:farmId/boundaries` | Bearer | `farms:read` | — | `200 { items: BoundaryVersion[] }` | مرتبة `versionNumber DESC`. | آمن | Cursor | قراءة تاريخية |
| `GET` | `/farms/:farmId/boundaries/current` | Bearer | `farms:read` | — | `200 { boundary }` | `404` إن لم توجد حدود. | آمن | لا | يُخزن محلياً |

---

## 6. إدارة الزيارات (`Visit Management`) — **`PROPOSED`**

| Method | Path | Auth | Permission | Request Schema | Response Schema | Validation / Errors | Idempotency | Pagination | Offline Behavior |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `POST` | `/farms/:farmId/visits` | Bearer | `visits:create` | `{ visitId, visitedAt, latitude?, longitude?, gpsAccuracyMeters?, locationQuality?, growthStage, symptomStatus, symptomSeverity, firstSymptomObservedAt?, observationSource, fieldNotes? }` | `201 { visit }` | وجود `farmId` (أب)؛ عدم الكتابة فوق زيارة موجودة (`409 IMMUTABLE_RECORD`)؛ التحقق من enum؛ تسجيل تحذير الانحراف الزمني دون رفض السجل. | `Idempotency-Key` (نفس المفتاح/hash ← replay) | لا | قابل للدفع بعد `CREATE_FARM` |
| `GET` | `/farms/:farmId/visits` | Bearer | `visits:read` | — | `200 { items, nextCursor, hasMore }` | نطاق المزرعة فقط. | آمن | Cursor | قراءة محلية/مزامنة |
| `GET` | `/visits/:visitId` | Bearer | `visits:read` | — | `200 { visit, symptoms[], affectedAreas[], photos[], diagnoses[], reviewStatusEvents[] }` | `403` خارج النطاق. | آمن | لا | قراءة |
| `PUT/PATCH` | `/visits/:visitId` | Bearer | — | — | **`409 IMMUTABLE_RECORD`** | **ممنوع تعديل الزيارات العلمية التاريخية.** | — | — | — |
| `DELETE` | `/visits/:visitId` | Bearer | — | — | **`405 METHOD_NOT_ALLOWED`** | **ممنوع حذف الزيارات التاريخية.** | — | — | — |

---

## 7. رفع الصور والملفات (`Photo & Media Upload`) — **`PROPOSED` | `UNRESOLVED` عقد Metadata مع Android**

| Method | Path | Auth | Permission | Request Schema | Response Schema | Validation / Errors | Idempotency | Pagination | Offline Behavior |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `POST` | `/media` *(و `/field/media/upload`)* | Bearer | `media:upload` | Binary body + `X-Metadata-Json` (`mediaCategory`, `clientEntityId`, `farmId`, `visitId?`, `requestId?`, `treatmentId?`, `followUpId?`, `photoSlotType?`, `capturedAt?`, `latitude?`, `longitude?`, `gpsAccuracyMeters?`, `notes?`) + `X-Content-SHA256` + `X-Original-SHA256?` | `201/200 { accepted: true, mediaId, storageRef, replayed, isCompressed }` | التحقق من Magic Bytes، تطابق MIME، حدود الحجم (`413`)، `SHA-256` (`422`)، ونوع الفئة (`415`). لا تُحذف النسخة المحلية عند الفشل. | `Idempotency-Key` + `contentSha256` (اختلاف ← `409`). | لا | يُحتفظ بالنسخة المحلية حتى `2xx` و`accepted: true` |
| `POST` | `/media/uploads` | Bearer | `media:upload` | `{ ...metadata, totalSizeBytes, contentSha256, originalSha256?, expectedParts }` | `201 { session: { uploadId, mediaId, partSizeBytes, expiresAt } }` | فحص الصلاحية والحدود والفئة. | `Idempotency-Key` | لا | الأفضل للإنترنت المتقطع |
| `PUT` | `/media/uploads/:uploadId/parts/:partNumber` | Bearer | مالك الجلسة | Raw chunk + `X-Part-SHA256` | `200 { session }` | تحقق رقم الجزء والحجم (`413`) والتجزئة (`422`). | إعادة نفس الجزء لنفس الـ SHA-256 آمنة | لا | قابل للاستئناف بعد الانقطاع |
| `POST` | `/media/uploads/:uploadId/complete` | Bearer | مالك الجلسة | `{}` | `201/200 { accepted: true, mediaId, storageRef }` | دمج الأجزاء والتحقق من `contentSha256` النهائي. | آمن عند الإعادة | لا | يغلق الجلسة نهائياً |
| `DELETE` | `/media/uploads/:uploadId` | Bearer | مالك الجلسة | — | `204 No Content` | تنظيف الأجزاء المؤقتة فقط (لا يمس ملفات مكتملة). | آمن | لا | عند إلغاء الرفع المحلي |
| `GET` | `/media/:mediaId/download` | Bearer | `farms:read` | — | `200 Binary Stream` (`nosniff`, `private, no-store`, `X-Content-SHA256`) | تحقق ملكية/إسناد المزرعة (`403`). لا تُكشف مفاتيح S3. | آمن | لا | تنزيل عند الطلب |

---

## 8. الأعراض والمناطق المتأثرة (`Symptoms & Affected Areas`) — **`PROPOSED`**

| Method | Path | Auth | Permission | Request Schema | Response Schema | Validation / Errors | Idempotency | Pagination | Offline Behavior |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `POST` | `/visits/:visitId/symptoms` | Bearer | `visits:write_child` | `{ symptomId, symptomCategory, plantPart?, severity, incidencePercent?, notes?, recordedAt }` | `201 { symptom }` | `incidencePercent` في `[0,100]`، وجود `visitId`. | `Idempotency-Key` | لا | دفع بعد `CREATE_VISIT` |
| `GET` | `/visits/:visitId/symptoms` | Bearer | `visits:read` | — | `200 { items }` | نطاق الزيارة. | آمن | Cursor | قراءة |
| `POST` | `/visits/:visitId/affected-areas` | Bearer | `visits:write_child` | `{ areaId, areaType, geometryGeoJson, geometryQuality, capturedAt, notes? }` | `201 { affectedArea }` | `Point`/`Polygon`/`MultiPolygon` في `EPSG:4326`، عدم ترقية الجودة. | `Idempotency-Key` | لا | دفع بعد `CREATE_VISIT` |
| `GET` | `/visits/:visitId/affected-areas` | Bearer | `visits:read` | — | `200 { items }` | نطاق الزيارة. | آمن | Cursor | قراءة |

---

## 9. المراجعة المختصة والتشخيص (`Expert Review & Diagnosis`) — **`PROPOSED`**

| Method | Path | Auth | Permission | Request Schema | Response Schema | Validation / Errors | Idempotency | Pagination | Offline Behavior |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `GET` | `/expert/cases` | Bearer | `expert:cases_read` | Query: `status`, `state`, `severity` | `200 { items, nextCursor, hasMore }` | مقتصر على الحالات المُسندة فقط؛ إخفاء PII غير المصرح. | آمن | Cursor | تطبيق الخبير |
| `POST` | `/expert/cases/:farmId/visits/:visitId/review-requests` | Bearer | `review_requests:create` | `{ requestId, requestedDetails }` | `201 { reviewRequest }` | للخبير المُسند فقط (`403` لغيره). | `Idempotency-Key` | لا | غالباً متصل |
| `POST` | `/field/review-requests/:requestId/respond` | Bearer | `review_requests:respond` | `{ responseId, responseText, clientRespondedAt? }` | `201 { response, status }` | `409` إذا كان الطلب `CLOSED`؛ حفظ الرد إلحاقياً وعدم الكتابة فوق السابق. | `Idempotency-Key` | لا | قابل للدفع غير المتصل |
| `POST` | `/expert/review-requests/:requestId/close` | Bearer | `review_requests:close` | `{ closeReason? }` | `200 { reviewRequest }` | للخبير المُسند فقط. | آمن | لا | غالباً متصل |
| `POST` | `/expert/cases/:farmId/visits/:visitId/diagnoses` | Bearer | `diagnoses:create` | `{ diagnosisId, diagnosisStatus, conditionCategory, diseaseOrStressName?, confidenceLevel?, evidenceBasis?, expertNotes?, expertExaminedAt?, diagnosisConfirmedAt? }` | `201 { diagnosis }` | للخبير المؤهل والمُسند فقط (`403` للمندوب والإداري)؛ `CONFIRMED` يتطلب `diagnosisConfirmedAt`؛ لا يُنشئ `HEALTHY` تلقائياً. | `Idempotency-Key` | لا | غالباً متصل |
| `GET` | `/visits/:visitId/diagnoses` | Bearer | `visits:read` | — | `200 { items }` | سجل تاريخي كامل. | آمن | Cursor | متاح عبر Pull |

---

## 10. العلاجات والمتابعات (`Treatments & Follow-ups`) — **`PROPOSED`**

| Method | Path | Auth | Permission | Request Schema | Response Schema | Validation / Errors | Idempotency | Pagination | Offline Behavior |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `POST` | `/visits/:visitId/treatments` | Bearer | `treatments:create` | `{ treatmentId, diagnosisId?, treatmentType, productOrMethodName?, activeIngredient?, dosage?, applicationMethod?, appliedAt?, costAmount?, notes? }` | `201 { treatment, version }` | الحقول الاختيارية تبقى `NULL`؛ `costAmount >= 0`. | `Idempotency-Key` | لا | دفع غير متصل بعد الزيارة |
| `PATCH` | `/treatments/:treatmentId` | Bearer | `treatments:update` | `{ expectedVersion, status?, notes?, ... }` | `200 { treatment, version }` | تحقق تفاؤلي بالإصدار (`409` عند التعارض). | `Idempotency-Key` | لا | يتطلب مراجعة عند `409` |
| `POST` | `/treatments/:treatmentId/followups` | Bearer | `followups:create` | `{ followUpId, observedAt, outcome, notes? }` | `201 { followUp }` | `outcome` وصفي فقط ولا يغلق التشخيص تلقائياً. | `Idempotency-Key` | لا | دفع غير متصل |
| `GET` | `/treatments/:treatmentId/followups` | Bearer | `visits:read` | — | `200 { items }` | نطاق المزرعة. | آمن | Cursor | قراءة |

---

## 11. المزامنة وحل التعارضات (`Sync & Conflict Resolution`) — **`PROPOSED` | `UNRESOLVED` مع Android**

| Method | Path | Auth | Permission | Request Schema | Response Schema | Validation / Errors | Idempotency | Pagination | Offline Behavior |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `POST` | `/field/sync/push` | Bearer | `sync:push` | `{ queueId, entityType, entityId, operation, installationId, payloadJson, sentAtEpochMs }` | `200 { accepted: true, remoteRef, entityVersion?, replayed?, warnings? }` | التحقق من أسماء العمليات المعتمدة، الحجم، الآباء الموجودين، رفض عمليات الوسائط الثنائية (`400`)، وإرجاع `4xx/5xx` مع `accepted: false` لأي رفض. | `Idempotency-Key` + `payloadSha256` | لا | حجر الأساس للمزامنة غير المتصلة |
| `POST` | `/field/sync/push/batch` | Bearer | `sync:push` | `{ operations: SyncPushEnvelope[] }` (حد أقصى 50) | `200` أو `207 Multi-Status` `{ allAccepted, results[] }` | حالة صريحة لكل عنصر؛ لا يُخفى أي رفض. | لكل عنصر مستقل | لا | دفع دفعات عند عودة الشبكة |
| `GET` | `/sync/pull` *(و `/field/reviews/pull`)* | Bearer | `sync:pull` | Query: `cursor?`, `limit?`, `installationId?`, *(انتقالي: `since?`)* | `200 { schemaVersion, serverTimeEpochMs, nextCursor, hasMore, diagnoses[], expertReviews[], reviewRequests[], tombstones[] }` | مؤشر مرتبط بهوية المستخدم (`403` عند إعادة استخدام مؤشر مستخدم آخر). | آمن | Cursor إجباري | لا يُقدم العميل المؤشر عند فشل الحفظ المحلي |
| `GET` | `/sync/checkpoints/:installationId` | Bearer | مالك الجهاز أو Admin | — | `200 { checkpoint }` | استرداد آخر مؤشر ناجح بعد انقطاع الشبكة. | آمن | لا | استئناف السحب |
| `GET` | `/admin/sync/conflicts` | Bearer | `sync:conflicts_read` | Query: `status`, `conflictCode` | `200 { items, nextCursor, hasMore }` | عرض التعارضات للبت فيها. | آمن | Cursor | Dashboard فقط |
| `POST` | `/admin/sync/conflicts/:conflictId/resolve` | Bearer | `sync:conflicts_resolve` | `{ resolution: ACCEPT_SERVER|CREATE_CORRECTION|ESCALATE_TO_EXPERT, notes }` | `200 { conflict }` | **ممنوع** استبدال تشخيص خبير أو زيارة تاريخية بصمت. `REQUIRES OWNER APPROVAL` لصلاحية الحل. | `Idempotency-Key` | لا | Dashboard فقط |

---

## 12. العمليات الإدارية والرقابية (`Administrative Operations`) — **`PROPOSED`**

| Method | Path | Auth | Permission | Request Schema | Response Schema | Validation / Errors | Idempotency | Pagination | Offline Behavior |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `GET` | `/admin/audit-logs` | Bearer | `audit:read` | Query: `actorUserId`, `action`, `outcome`, `from`, `to` | `200 { items, nextCursor, hasMore }` | إخفاء أي أسرار تلقائياً. | آمن | Cursor | Dashboard فقط |
| `GET` | `/admin/media/upload-failures` | Bearer | `media:audit` | Query: `reasonCode`, `farmId` | `200 { items, nextCursor, hasMore }` | تتبع أعطال الرفع مع بقاء النسخ المحلية لدى العملاء. | آمن | Cursor | Dashboard فقط |
| `POST` | `/admin/sync/tombstones` | Bearer | `tombstones:create` | `{ entityType, entityId, farmId, reason }` | `201 { tombstone }` | التحقق من صحة الحذف/الأرشفة المصرح بها فقط. | `Idempotency-Key` | لا | Dashboard فقط |
| `GET` | `/admin/exports/scientific-dataset` | Bearer | `exports:scientific` | Query: `format (CSV|GEOJSON|MANIFEST)`, `includeSuspected?`, `splitSeed?` | `200` (ملف أو Manifest) | لا تُصنّف `UNEXAMINED` كسليمة؛ تحييد صيغ CSV؛ إخفاء PII وفق السياسة المعتمدة. | آمن | Stream / Async Job | Dashboard فقط |

---

## 13. البيانات المناخية والاستشعار عن بُعد (`Climate & Satellite Data`) — **`PROPOSED`** (جاهزية للقراءة/التكامل المستقبلي فقط)

| Method | Path | Auth | Permission | Request Schema | Response Schema | Validation / Errors | Idempotency | Pagination | Offline Behavior |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `GET` | `/scientific/farms/:farmId/climate` | Bearer | `scientific:read` | Query: `variable?`, `from`, `to`, `dataTier?` | `200 { items, nextCursor, hasMore }` | يرجع `value: null` + `missingDataStatus` للبيانات المفقودة، والدقة المكانية/الزمنية الأصلية. | آمن | Cursor | Dashboard / بحث |
| `GET` | `/scientific/farms/:farmId/satellite` | Bearer | `scientific:read` | Query: `sensor?`, `bandOrIndex?`, `from`, `to` | `200 { items, nextCursor, hasMore }` | يرفض الاسم الغامض `NDWI`؛ يطلب `NDWI_MCFEETERS`, `NDWI_GAO`, أو `MNDWI_XU`؛ `cloudCoveragePercent = null` لـ Sentinel-1. | آمن | Cursor | Dashboard / بحث |
| `GET` | `/scientific/processing-versions` | Bearer | `scientific:read` | — | `200 { items: FormulaDefinition[] }` | شفافية كاملة للصيغ الرياضية والإصدارات والمراجع العلمية. | آمن | لا | Dashboard / بحث |

> **ملاحظة نطاق:** لم تُدرج أي Endpoints للاستدلال بالذكاء الاصطناعي (AI Inference) أو تشغيل سحب الأقمار الصناعية الآلي في المرحلة B1 التزاماً بحدود المشروع.
