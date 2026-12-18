# voist.

La red social que se escucha. Monorepo según el Plan Maestro V2.0.

```
apps/mobile    Flutter (Android + iOS), Clean Architecture + Feature First
apps/api       NestJS + Prisma (PostgreSQL), REST versionada /v1, Swagger en /docs
apps/admin     Next.js, panel de moderación (pendiente, F12)
workers/audio  BullMQ + FFmpeg: valida, normaliza, comprime y genera waveform
infra/         docker-compose: PostgreSQL, Redis, MinIO (S3 compatible)
docs/          decisiones de arquitectura
```

## Arranque rápido (API)
```bash
docker compose -f infra/docker-compose.yml up -d   # añade --profile worker para el worker de audio
cd apps/api && cp .env.example .env && npm install
npx prisma migrate dev && npm run start:dev
# http://localhost:3000/v1/health  ·  http://localhost:3000/docs
```

## App móvil
Requiere Flutter estable. Como el scaffold se escribió sin SDK, genera las carpetas nativas una vez:
```bash
cd apps/mobile && flutter create . --org app.voist --platforms android,ios && flutter pub get && flutter run
```

## Estado
F00 (fundación) en curso. Ver `docs/ROADMAP.md`.
