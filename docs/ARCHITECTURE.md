# Speed Express — Production Architecture Blueprint

Enhanced from the original Phase 1 Courier & Logistics SaaS PDF blueprint for a **decoupled two-repository production deployment**.

## Architectural Enhancements Added Beyond the PDF

| Area | Original PDF | Added Production Capability |
|---|---|---|
| **Caching & Speed** | Mentioned Redis briefly for future | Full `cacheStore` layer using `ioredis` with graceful in-memory fallback: caches rate quotes, seller KPI dashboards, and distributed counters |
| **Background Jobs** | Future BullMQ mention | Dedicated BullMQ queues (`sx-email`, `sx-sms`, `sx-notifications`) + standalone worker process (`src/queues/workers.ts`) with exponential backoff retries |
| **Rate Limiting & Anti-Abuse** | General requirement | Redis-backed sliding window limiter per IP/route (`global`, `auth`, `otp`, `track`) with `X-RateLimit-*` & `Retry-After` headers |
| **Auth & Security** | Opaque sessions + Argon2id + OTP | Timing-safe dummy Argon2id check (prevents email enumeration), CSRF Origin checks, Helmet headers, PII-redacted Pino logs, `X-Request-Id` tracing, single-use hashed password reset tokens |
| **Multi-Tenant Isolation** | Server-side `organizationId` | Enforced on every single read/write query via verified `Membership`; automated tests verify cross-tenant access denial |
| **Wallet & Finance** | Immutable ledger concept | Atomic MongoDB transaction ledger (`wallet_transactions`) with unique `(organizationId, idempotencyKey)` preventing double debits/credits and negative balances |
| **Shipment Lifecycle** | State machine listed | Strict `ALLOWED_TRANSITIONS` map enforced in domain service; auto-creates NDR cases on failed delivery and auto-refunds wallet on cancellation |
| **Webhooks** | Mentioned in decisions | HMAC-SHA256 signature verification (`X-SX-Signature`) + `webhook_events` deduplication table |
| **Deployment & Environments** | Single env notes | `main` → `preprod` → `production` Git branching, GitHub Actions CI, multi-stage Dockerfile, and Docker Compose with Redis + Worker |

## Git Branching Strategy

- `main`: Active integration branch
- `preprod`: Staging / QA verification branch (mirrors production with Redis & sandbox couriers)
- `production`: Live production release branch (protected; deploy only via PR from `preprod`)
