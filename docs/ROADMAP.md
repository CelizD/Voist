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
- [x] F02.06 Google y Apple: `POST /v1/auth/google|apple` con `idToken` (firma/emisor/audiencia/exp verificados con JWKS). Requiere `GOOGLE_CLIENT_IDS` / `APPLE_CLIENT_IDS`; sin ellos responde 501. Vincula por correo solo si el proveedor lo verificó
- [x] F02.07 Listado de sesiones y cierre global · F02.08 Aceptación de términos
- [x] F02.09 Eliminación de cuenta (borrado lógico)
- [x] F02.10 Límite de intentos (throttler) · F02.11 Roles con jerarquía
- [x] Correo real con Resend (`RESEND_API_KEY`, `MAIL_FROM`); sin clave solo registra en el log. Pendiente: página/deep link que abra `/verify-email?token=` y `/reset-password?token=`.

## F03 Perfiles y red social (API)
- [x] F03.01 Perfil y edición · F03.02 username único · F03.04 bio de texto
- [~] F03.03 foto y F03.05 bio de voz: el perfil guarda la clave del archivo; la subida llega con el almacenamiento (F04)
- [x] F03.06 seguir/dejar de seguir · F03.07 solicitudes · F03.08 perfiles públicos y privados
- [x] F03.09 listas de seguidores y seguidos (paginadas por cursor)
- [x] F03.10 bloqueo y silencio · F03.11 búsqueda · F03.12 sugerencias · F03.13 enlace compartible
- [ ] Pendiente: el silencio se aplicará en el feed (F07); la pantalla de perfil en Flutter.

## F04 Motor de audio (backend)
Flujo: la app pide URL firmada (`POST /v1/audio/uploads`) → sube directo al bucket privado → `POST /v1/audio/uploads/:id/complete` → cola BullMQ → worker FFmpeg → `GET /v1/audio/:id` (estado, duración, waveform).
- [x] F04.09 compresión AAC mono 64 kbps · F04.11 validación con ffprobe/FFmpeg
- [x] F04.10 subida con URL firmada (tamaño exacto, un objeto) y reintentos de procesamiento (3, backoff)
- [x] F04.12 forma de onda (64 barras) · F04.13 normalización de volumen (loudnorm)
- [x] F04.14 almacenamiento privado (el original se borra siempre)
- [x] Límites del plan: post 5 min, respuesta 2, mensaje 5, bio de voz 30 s
- [ ] F04.01–.08, .15 (cliente Flutter: permisos, grabación con `record`, recorte, borradores en Drift, interrupciones, progreso de subida)
- [ ] Pendiente: probar el flujo completo contra MinIO y PostgreSQL reales; asociar `AudioAsset` a publicaciones (F05) y a `voiceBioKey` (F03.05).

## F05 Publicaciones de voz (API)
Se publica un `AudioAsset` ya procesado: `POST /v1/posts`. El cliente nunca recibe `audioKey`.
- [x] F05.01 crear · F05.02 título/descripción · F05.03 categorías (`GET /v1/posts/categories`)
- [x] F05.04 hashtags (explícitos + `#etiquetas` de la descripción) y `GET /v1/posts/hashtag/:tag`
- [x] F05.05 audiencia: PUBLIC, FOLLOWERS, CLOSE_CIRCLE (círculo cercano), PRIVATE; los bloqueos y las cuentas privadas se respetan
- [x] F05.06 modo de escucha UNLIMITED/ONE_LISTEN al publicar (inmutable después; se hace cumplir en F06)
- [x] F05.07 editar · F05.08 borrar (lógico) · F05.09 fijar (una por perfil) · F05.10 enlace (`shareUrl`)
- [x] F05.11 estados: solo se publica un audio READY · F05.12 contadores (plays/likes/replies; se incrementan en F06/F08)
- [x] Límite de 20 publicaciones diarias · listado paginado `GET /v1/users/:username/posts`
- [x] Corrección de F03: la bio de voz referencia un `AudioAsset` propio (`voiceBioAssetId`) y las respuestas ya no incluyen claves de S3

## CI
`api`: PostgreSQL real, `migrate deploy`, comprobación de que las migraciones coinciden con `schema.prisma`, unit + e2e. `audio-worker`: FFmpeg real. `mobile`: format, analyze, test.

## Cliente Flutter (apps/mobile)
- [x] Auth: login, registro (términos), sesión en Keychain/Keystore, refresh automático de una sola ejecución, redirección por sesión
- [x] Perfil propio y ajeno: seguir/solicitar, editar, publicaciones paginadas con onda
- [x] Grabadora (F04.01–.05, .07, .15 parcial): permiso, onda en vivo, pausa/reanudar, límite de 5 min, vista previa, repetir
- [x] Publicar (F05): título, descripción, categoría, audiencia, OneListen; subida con progreso, sondeo del procesamiento, reintento sin volver a subir
- [ ] Pendiente en el cliente: recorte de audio (F04.06), borradores locales con Drift (F04.08), botones de Google/Apple (requieren SDK nativo y tus credenciales), feed (F07), reproductor (F06)
- Android: minSdk 24; `http://10.0.2.2` solo en debug (cleartext). iOS: `NSMicrophoneUsageDescription`. **No se ha compilado un APK/IPA ni probado en un dispositivo** (el CI hace format/analyze/test).

## F06 Reproducción y OneListen (API + worker)
- [x] `POST /v1/posts/:id/play`: autoriza con la misma regla de visibilidad que el resto; modo ilimitado → URL firmada de 5 min y alta en el historial (el contador sube una vez por persona); el autor siempre escucha sin límite
- [x] OneListen impuesto en el servidor: máquina de estados ACTIVA ⇄ PAUSADA → CONSUMIDA | EXPIRADA, una sola sesión por (usuario, publicación) reservada con restricción única (10 peticiones simultáneas → 1 sesión); abrir la publicación no consume; el autoplay exige `confirmed`
- [x] Entrega por fragmentos: el worker corta en MPEG-TS/AAC de ~4 s; la API sirve una lista HLS «viva» y cada fragmento por su cuenta (nunca una URL de S3), con credencial temporal ligada a sesión + usuario + dispositivo (clave distinta de la de acceso)
- [x] Anti-descarga: se autoriza como máximo el fragmento en curso + 2 por delante del tiempo **medido por el servidor**; sin volver atrás; 429 `TOO_EARLY` si se adelanta
- [x] Pausa, latidos, interrupción de red (sin latidos → pausa sin contar el silencio), reanudación en la misma sesión incluso desde otro dispositivo (solo si el anterior está en pausa), caducidad a los 120 s en pausa; consumo automático al cubrir la duración
- [x] `GET /v1/posts/:id/listen-state`, `GET /v1/playback/history` (los consumidos conservan metadatos y salen `locked`)
- [x] Pruebas: reloj (unitarias), 13 e2e en PostgreSQL real (incluye concurrencia y mutaciones comprobadas) y una e2e con worker + MinIO que valida que los bytes son AAC reproducible
- [x] Reproductor Flutter (`features/playback`): `PostPlayer` en cada publicación del perfil; ilimitado con velocidad (1/1.25/1.5/2×) y saltos ±10 s; OneListen con latidos, sin buscar ni cambiar velocidad, pausa/continuación sobre la misma sesión y bloqueo al terminar; una sola publicación suena a la vez; el audio solo se carga tras el permiso del servidor; pausa automática por auriculares/Bluetooth desconectados o llamada (`audio_session`); corte de red → pausa lista para continuar (15 pruebas nuevas, 65 en total)
- [ ] Pendiente en el cliente: audio en segundo plano y controles de pantalla de bloqueo (`audio_service` + configuración nativa), cola/anterior-siguiente, modo manos libres con aviso hablado, pantalla de historial. Nada probado en un dispositivo real (HLS en ExoPlayer/AVPlayer, Bluetooth y llamadas solo están cubiertos a nivel de abstracción). Límite conocido: no se puede impedir la grabación externa del audio.
- [ ] Los audios publicados antes de F06 no tienen fragmentos (OneListen responde 422 `NOT_STREAMABLE`); no hay datos en producción todavía.

## F07 Feed e inicio
- [x] `GET /v1/feed/following` (requiere sesión): lo más reciente de quien sigo (solo follows aceptados), sin lo propio, sin cuentas silenciadas y con la misma regla de visibilidad que todo lo demás (bloqueos, cuentas privadas, audiencias); paginación por cursor
- [x] `GET /v1/feed/discover` («Para ti» / Explorar, también para anónimos): publicaciones de los últimos 14 días ordenadas por interacción con decaimiento por antigüedad (escucha 1, like 2, respuesta 3); filtro `?category=`; excluye lo propio, lo silenciado y los OneListen que ya no se pueden escuchar; el cursor fija el instante de cálculo para que la paginación no se reordene
- [x] Cada elemento con sesión lleva `viewer: {listened, locked}` (sin claves de almacenamiento ni sesiones)
- [x] Cliente: Inicio con pestañas Siguiendo / Para ti, Explorar con categorías, recarga por arrastre, paginación infinita sin repetidos, estados vacío/error/reintento, autor tocable, OneListen consumido bloqueado
- [x] Pruebas: 4 unitarias de ranking/cursor, 9 e2e en PostgreSQL real (mutaciones comprobadas en silencio y consumidos) y 9 de Flutter (74 en total)
- [ ] Limitaciones: el ranking es una heurística simple sobre 300 candidatos recientes (sin personalización por intereses ni tabla de tendencias); no hay feed en tiempo real ni indicador de «nuevos»; el feed no precarga audio (a propósito, por OneListen)
- [ ] Nota: no pude releer las páginas de F07 del Plan Maestro (el PDF ya no está en el entorno); el diseño sigue lo ya documentado (silencio en el feed, sin precarga, visibilidad única). Conviene revisarlo contra el plan.

## F08 Me gusta y respuestas de voz
- [x] `POST/DELETE /v1/posts/:id/like`: idempotente y seguro con dobles toques simultáneos (20 likes en paralelo cuentan 1); el contador solo cambia cuando el like se crea o se quita de verdad; solo sobre lo que se puede ver (privado, bloqueos y borrados → 404)
- [x] `GET /v1/users/me/likes` (paginado, solo lo aún visible) y `viewer.liked` en el detalle y en los feeds
- [x] Respuestas de voz: `POST/GET /v1/posts/:id/replies` (audio propio, propósito REPLY, ≤120 s, ya procesado, uso único; máx. 100/día); lista en orden cronológico con cursor, sin borradas y sin personas bloqueadas en ningún sentido; `DELETE /v1/replies/:id` (la autora o el autor del hilo; borrado lógico, el contador baja una vez); `POST /v1/replies/:id/play` → URL firmada de 5 min, solo si se ve la publicación
- [x] Las respuestas y los likes cuentan en el ranking de «Para ti»
- [x] Cliente: corazón optimista con reversión y sin duplicados, pantalla de respuestas (oír con URL pedida al tocar, borrar si procede) y grabadora de respuesta en hoja inferior (≤2 min) cuyo reintento no vuelve a subir el audio
- [x] Pruebas: 10 e2e nuevas en PostgreSQL real (mutaciones comprobadas en contador de likes y permiso de borrado) y 12 de Flutter (86 en total)
- [ ] Pendiente: hilos (respuestas a respuestas), likes en respuestas, notificaciones, límites anti-abuso más finos, reportar/moderar (F-moderación). Las respuestas son siempre de escucha ilimitada y se oyen con URL firmada (sin OneListen). No pude releer las páginas de F08 del plan: conviene revisarlo contra él.

## Siguiente
F09 según el plan (notificaciones / chats).
