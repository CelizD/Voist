# Roadmap (Plan Maestro V2.0)

## F00 Fundación
- [x] F00.01 Monorepo
- [x] F00.02 App móvil: Flutter + Riverpod + GoRouter (esqueleto)
- [x] F00.03 Backend NestJS modular
- [x] F00.04 PostgreSQL + Prisma (esquema inicial)
- [ ] F00.05 Entornos dev/test/prod (flavors)
- [x] F00.06 CI (api + mobile)
- [ ] F00.07 Observabilidad (OpenTelemetry + Sentry)
- [x] F00.08 Docker: postgres, redis, minio
- [x] F00.09 Documentación

## F02 IAM (API)
- [x] F02.01 Registro por correo · F02.02 login/logout · F02.03 verificación de correo
- [x] F02.04 Recuperación de contraseña
- [x] F02.05 Access token (15 min) + refresh token con rotación y detección de reutilización
- [ ] F02.06 Google y Apple
- [x] F02.07 Listado de sesiones y cierre global · F02.08 Aceptación de términos
- [x] F02.09 Eliminación de cuenta (borrado lógico)
- [x] F02.10 Límite de intentos (throttler) · F02.11 Roles con jerarquía
- [ ] Pendiente: proveedor real de correo (hoy `MailService` solo registra en el log), pantallas de auth en Flutter, pruebas e2e contra PostgreSQL.

## F03 Perfiles y red social (API)
- [x] F03.01 Perfil y edición · F03.02 username único · F03.04 bio de texto
- [~] F03.03 foto y F03.05 bio de voz: el perfil guarda la clave del archivo; la subida llega con el almacenamiento (F04)
- [x] F03.06 seguir/dejar de seguir · F03.07 solicitudes · F03.08 perfiles públicos y privados
- [x] F03.09 listas de seguidores y seguidos (paginadas por cursor)
- [x] F03.10 bloqueo y silencio · F03.11 búsqueda · F03.12 sugerencias · F03.13 enlace compartible
- [ ] Pendiente: el silencio se aplicará en el feed (F07); la pantalla de perfil en Flutter.

## Siguiente
F04 Motor de audio (grabación, subida, worker FFmpeg) o cliente Flutter de auth y perfiles.

## Decisiones abiertas del plan
- Elegir nicho y región de lanzamiento antes de terminar la Fase 2.
- Validar versiones de dependencias Flutter con pruebas en dispositivo físico.
