# Arquitectura

Monolito modular (NestJS) + worker de audio separado. Sin microservicios hasta que el crecimiento lo justifique.

- Móvil: presentación (Riverpod) → dominio (entidades, casos de uso) → datos (Dio, Drift).
- API: módulos por dominio (iam, profiles, posts, feed, playback, chat, notifications, moderation).
- OneListen: la API emite sesiones de escucha temporales; el servidor es la fuente de verdad (ver `ListenSession` en Prisma, restricción única por usuario+post).
- Audio privado en S3 compatible (MinIO en local); el cliente nunca recibe URLs permanentes.
