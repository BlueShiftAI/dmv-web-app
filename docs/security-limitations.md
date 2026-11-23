# Security Limitations

> **Educational prototype — IBM SkillsBuild AI Experiential Learning Lab.**
> Not affiliated with the SCDMV. All registration outcomes are simulated.
> This document lists known security limitations that must be addressed before
> any public-facing or production deployment.

---

## 1. JWT Secret Key

**Risk:** The default `SECRET_KEY` in [`backend/app/config.py`](../backend/app/config.py)
is a plaintext fallback (`"insecure-dev-secret-replace-in-production"`). Any JWT
signed with this key can be forged if the key is known.

**Required action before deployment:**
Generate a strong random key and set it in `.env`:
```bash
openssl rand -hex 32
```
Never commit `.env` to Git.

---

## 2. Authentication Model

**Risk:** The app uses email/password only. There is no:
- Multi-factor authentication (MFA)
- Account lockout after repeated failures
- Password reset flow
- Email verification on registration
- Session revocation (tokens are stateless JWTs with a fixed expiry)

**Required action before deployment:** Integrate a proper identity provider (IdP)
with MFA support. Do not expose this app to untrusted users without it.

---

## 3. No Rate Limiting

**Risk:** All API endpoints are unprotected against brute-force and enumeration
attacks. `/api/auth/login` can be called unlimited times.

**Required action before deployment:** Add rate limiting at the reverse-proxy or
application level (e.g. slowapi, nginx `limit_req`).

---

## 4. No CSRF Protection

**Risk:** The API uses bearer tokens (not cookies), so traditional CSRF is not
applicable, but the CORS policy (`allow_origins` from config) must be tightly
scoped in production. The development default allows `localhost:5173` and
`localhost:3000` only.

**Required action before deployment:** Set `CORS_ORIGINS` to the exact production
domain. Do not use `*`.

---

## 5. File Upload Security

**Risk:**
- Uploaded files are not scanned for malware or malicious content.
- MIME type is validated against both the `Content-Type` header and file magic
  bytes, but this is not a substitute for antivirus scanning.
- Files are stored at `UPLOAD_DIR` outside the web root, which is correct, but
  the storage path is derived from a UUID prefix — not a content hash — so
  storage path guessing is not easily possible but is also not impossible.

**Required action before deployment:** Integrate file scanning (e.g. ClamAV).
Consider storing files in an object store (S3, COS) with signed URLs.

---

## 6. Database TLS

**Risk:** PostgreSQL runs without TLS in the Docker Compose development
configuration. Credentials and query results travel in plaintext between the
backend container and the database container on the Docker network.

**Required action before deployment:** Enable TLS on PostgreSQL and set
`sslmode=require` in `DATABASE_URL`.

---

## 7. SSE Token in URL

**Risk:** The queue SSE stream (`/api/queue/{id}/stream`) accepts the JWT as a
`?token=` query parameter because the browser `EventSource` API cannot set
custom headers. Query parameters may appear in server logs, browser history,
and referrer headers.

**Acceptable for demo:** This is a well-known limitation of `EventSource`.
The fallback to polling means the token-in-URL path is only used when SSE is
actively connected.

**Required action before production over HTTP:** Use WebSockets instead of SSE,
or proxy the SSE connection through a backend component that strips the token
from the URL before logging.

---

## 8. Simulated Government Data

**Risk:** Tax records, ownership records, queue data, and appointment slots are
entirely synthetic. The app does not connect to any SCDMV or York County system.

**This is intentional by design** and is disclosed on every relevant response
via a `simulated: true` flag and a `disclaimer` field.

**Do not:**
- Present outputs of this prototype as authoritative government data.
- Use this prototype for legal vehicle registration or ownership transfer.
- Remove or suppress the `simulated` and `disclaimer` fields from API responses.

---

## 9. Case Lifecycle Is Simulated

**Risk:** The submit → review → approve/reject flow added in the case lifecycle
update does not integrate with any government system. An "approved" status in
this app has no legal meaning.

Every approval notification sent to users explicitly states:
> "This is a demo approval only — bring your documents to the Rock Hill SCDMV
> office to complete the official registration."

---

## 10. Partial Audit Log Enforcement

**Risk:** The `audit_events` table is written to for admin user-management actions
(`admin.create_staff`, `admin.activate_user`, `admin.deactivate_user`). Other
sensitive actions (login, document upload, case submission) are not yet audited.

**Partially addressed:** Per-document review decisions are recorded in the
`document_review_events` table (reviewer, timestamps, previous/new status, note),
providing a complete decision history for every document. This is separate from
the `audit_events` table but covers the highest-risk staff action.

**Required action before deployment:** Extend `audit_events` to login,
document upload, and case submission endpoints. Consider mirroring
document review events into `audit_events` for a unified audit trail.

---

## 12. Document Review Is Simulated

**Risk:** The per-document "Approved" status in this app means a staff member
accepted the document for this demonstration workflow. It does not verify:
- Document authenticity or forgery
- Identity of the person depicted
- Ownership of the vehicle
- Legal validity of any form or certificate

Every review response explicitly labels the outcome as a demo-only decision.
Staff and customer views both display: *"Approved means accepted for this
demonstration workflow only — not a verification of authenticity, identity,
or legal validity."*

---

## 11. Orchestrate API Key Scope

**Risk:** If `ORCHESTRATE_API_KEY` has broad IBM Cloud permissions, a backend
compromise could expose more than just this application's agent.

**Required action:** Use a minimally-scoped service credential that only grants
access to the specific Orchestrate agent used by this application.

---

## 13. Document File Access via Blob URLs

The staff portal fetches document files using authenticated `axios` requests and
constructs temporary `blob:` object URLs in the browser. This avoids the
alternative anti-pattern of embedding the JWT as a query parameter in `<a href>`.

**Remaining limitation:** Blob object URLs are stored in React component state
and revoked on unmount. If a tab crash or hard navigation prevents the unmount
callback from running, temporary blob URLs may persist in browser memory until
the tab is closed.

**Acceptable for demo.** A production deployment should serve files via
short-lived signed URLs (e.g. S3 presigned URLs or COS signed URLs) so that
no token is embedded in a URL and no client-side cleanup is required.

---

*Last updated: Case Review feature — staff read access, authenticated document
serve, per-document review, case status update, resubmit after rejection.*
*This document must be reviewed and updated before any deployment outside of a
local development environment.*
