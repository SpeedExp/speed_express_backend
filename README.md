# Speed Express — Backend API

Production-grade multi-tenant courier & logistics SaaS API built with **Node.js, TypeScript, Express, Mongoose (MongoDB Atlas), Redis/BullMQ, Argon2id, Zod, and Pino**.

## Key Features
- **Multi-Tenant Isolation**: Every query scoped by server-verified `organizationId` from active `Membership`.
- **Auth & Security**: Opaque SHA-256 hashed DB sessions, Argon2id password hashing (timing-safe dummy check), HMAC-SHA256 6-digit OTPs, CSRF Origin verification, Helmet headers, PII-redacted structured logs.
- **Redis + BullMQ**: Distributed sliding-window rate limiting, cached courier rate quotes & dashboard KPIs, and async job queues (`sx-email`, `sx-sms`, `sx-notifications`) with automatic in-memory fallback when Redis is disabled locally.
- **Immutable Wallet Ledger**: Atomic MongoDB transaction ledger with unique `(organizationId, idempotencyKey)` preventing duplicate debits/credits.
- **Shipment State Machine**: Strictly validated transitions (`booked → pickup_scheduled → picked_up → in_transit → out_for_delivery → delivered`), auto-NDR creation, and auto-refund on cancel.
- **Signed Webhooks**: HMAC-SHA256 verified inbound courier webhook ingestion with deduplication.
- **Environments**: `main`, `preprod`, `production` branches + Docker Compose (API + Redis + Worker) + GitHub Actions CI.

## Quick Start
```bash
cp .env.example .env
npm install
npm run seed       # Seeds Super Admin + Demo Seller workspace + sample AWBs
npm run dev        # Starts API on http://localhost:5000
npm test           # Runs Vitest suite with in-memory MongoDB replica set
```

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the complete architecture blueprint.
