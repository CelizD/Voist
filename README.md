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
cd apps/api && cp .env.example .env && npm install   # en Windows: copy .env.example .env (sin .env la API dice «JWT_SECRET no definido»)
npx prisma migrate deploy && npx prisma generate && npm run start:dev
# http://localhost:3000/v1/health  ·  http://localhost:3000/docs
```

## App móvil
Requiere Flutter estable reciente (Dart ≥ 3.13, Flutter ≥ 3.47); con uno más viejo ejecuta `flutter upgrade`.
```bash
cd apps/mobile && flutter pub get && flutter run --flavor dev --dart-define-from-file=env/dev.json   # entornos: env/*.json
```

## Estado
F00 (fundación) en curso. Ver `docs/ROADMAP.md`.
