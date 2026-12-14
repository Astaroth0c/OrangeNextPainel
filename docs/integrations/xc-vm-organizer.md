# XC_VM Organizer ingestion API

## Existing behavior inspected

The panel's `/api/*` routes authenticate via `np_auth:user/1`; admin routes additionally check configured admin IP policy and group permissions. The existing `np_import` module imports another XC_VM/XUI database or backup over SSH. It is not an M3U playlist importer.

The panel already has category/stream resource handling, provider imports, action logging, cache invalidation and cluster control. The Organizer integration must use these domain paths rather than direct SQL.

## Dedicated integration API

Add `/api/admin/organizer/*` endpoints authenticated by a separate integration token. Do not accept a browser session cookie as the integration credential.

Required endpoints:
- `GET /api/admin/organizer/capabilities` — protocol version, batch limit and supported fields.
- `GET /api/admin/organizer/catalog` — paginated categories and live streams with Organizer source mappings.
- `POST /api/admin/organizer/preview` — validate a manifest and return create/update/unchanged/conflict counts without writes.
- `POST /api/admin/organizer/publish` — idempotent upsert; requires manifest hash and idempotency key.
- `GET /api/admin/organizer/publications/{id}` — resumable publication status and per-item outcomes.

## Data model

Persist integration source mappings in PostgreSQL: integration ID, stable Organizer source ID, local stream/category ID, last applied content hash, last publication ID and timestamp.

Unique constraint: (integration_id, source_id). A repeated request with the same idempotency key and manifest hash returns the prior result. A changed URL updates the mapped stream rather than creating a duplicate.

## Safety and consistency

- Use narrow permissions and admin-configured IP allowlist.
- Apply bounded batches and request body limits.
- Use existing domain services, action logs, cache bump and cluster propagation.
- Do not reuse `np_import` replace mode: it can delete customers and catalog content.
- Never delete destination streams merely because they disappeared from a source playlist.
- Failed batches must report item-level errors and be safely retryable.
- No line/customer operations or engine restart controls are part of this API.

## Test requirements

Test duplicate publication, URL changes, category remapping, partial batch failure/retry, invalid token, disallowed IP, oversized request, cache invalidation and cluster propagation. Run against disposable PostgreSQL and a test cluster before enabling on a real panel.
