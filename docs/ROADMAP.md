# Roadmap (Plan Maestro V2.0)

## F00 Fundación
- [x] F00.01 Monorepo
- [x] F00.02 App móvil: Flutter + Riverpod + GoRouter (esqueleto)
- [x] F00.03 Backend NestJS modular
- [x] F00.04 PostgreSQL + Prisma (esquema inicial)
- [x] F00.05 Entornos dev/test/prod (flavors) — parcial: Android y Dart; **iOS pendiente**
  - Dart: `APP_ENV` (`dev|staging|prod`) + `API_BASE_URL`, con `--dart-define-from-file=env/<entorno>.json`; en staging/prod la URL es obligatoria y https (arranque falla si no), cinta DEV/TEST (nada en prod). Pruebas en `test/env_test.dart`
  - Android: `productFlavors` dev/staging/prod (`app.voist.voist.dev|.staging|` sin sufijo en prod, nombre «voist dev»/«voist test»/«voist»): `flutter run --flavor dev --dart-define-from-file=env/dev.json`. **No pude compilarlo** (sin Android SDK): hay que probar `flutter build apk --flavor dev` una vez. Cada applicationId necesita sus propias huellas SHA-1/IDs de cliente de Google
  - Las URL de `env/staging.json` y `env/prod.json` (`api-staging.voist.app`, `api.voist.app`) son **marcadores**: cámbialas por las reales
  - Pendiente: iOS (esquemas y configuraciones de Xcode con `.xcconfig`, Bundle ID por entorno), firma de release real
- [x] F00.06 CI (api + mobile)
- [x] F00.07 Observabilidad (OpenTelemetry + Sentry)
  - API: `x-request-id` en cada respuesta (respeta el de un proxy si es válido) y una línea JSON de acceso por petición (sin query string: los enlaces de correo llevan tokens; el health check no se registra). Los 5xx/errores inesperados se registran con el id y se envían a Sentry (los 4xx no). Eventos sin cabeceras de credenciales, cuerpo, query, cookies ni correo/IP
  - Se activan solo con configuración: `SENTRY_DSN` (+ `SENTRY_TRACES_SAMPLE_RATE`, `APP_RELEASE`, `APP_ENV`) y `OTEL_EXPORTER_OTLP_ENDPOINT` (+ `OTEL_SERVICE_NAME`; trazas HTTP/Express por OTLP/HTTP). Sin ellas no hace nada. Comprobado contra un receptor local: llegan el sobre de Sentry y las trazas OTLP
  - Móvil: paquete Dart `sentry` (sin código nativo) con `--dart-define=SENTRY_DSN=…`; engancha `FlutterError.onError` y `PlatformDispatcher.onError`, no reporta errores esperados (`ApiException`, fallos de red) ni envía usuario ni petición
  - Pendiente: no se ha probado contra un Sentry ni un colector reales (sin DSN/endpoint); fallos nativos de Android/iOS (exigiría `sentry_flutter` y compilar nativo); métricas OTel y trazas de Prisma/Redis/BullMQ; propagar el `traceparent` del móvil; el worker de audio no está instrumentado; alertas y paneles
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
- [x] Correo real con Resend (`RESEND_API_KEY`, `MAIL_FROM`); sin clave solo registra en el log. Los enlaces `APP_URL/verify-email?token=` y `/reset-password?token=` abren páginas servidas por la propia API (`web.controller.ts`): un GET no gasta el token (los antivirus abren los enlaces), hay que pulsar el botón; el token se quita de la URL y la CSP no admite nada externo. `APP_URL` debe apuntar a la API (o a un proxy que sirva esas rutas). Pendiente: deep link para abrirlos directamente en la app (requiere dominio y `assetlinks.json`/`apple-app-site-association`).

## F03 Perfiles y red social (API)
- [x] F03.01 Perfil y edición · F03.02 username único · F03.04 bio de texto
- [~] F03.03 foto y F03.05 bio de voz: el perfil guarda la clave del archivo; la subida llega con el almacenamiento (F04)
- [x] F03.06 seguir/dejar de seguir · F03.07 solicitudes · F03.08 perfiles públicos y privados
- [x] F03.09 listas de seguidores y seguidos (paginadas por cursor)
- [x] F03.10 bloqueo y silencio · F03.11 búsqueda · F03.12 sugerencias · F03.13 enlace compartible
- [x] El silencio se aplica en el feed (F07) y la pantalla de perfil en Flutter está hecha.

## F04 Motor de audio (backend)
Flujo: la app pide URL firmada (`POST /v1/audio/uploads`) → sube directo al bucket privado → `POST /v1/audio/uploads/:id/complete` → cola BullMQ → worker FFmpeg → `GET /v1/audio/:id` (estado, duración, waveform).
- [x] F04.09 compresión AAC mono 64 kbps · F04.11 validación con ffprobe/FFmpeg
- [x] F04.10 subida con URL firmada (tamaño exacto, un objeto) y reintentos de procesamiento (3, backoff)
- [x] F04.12 forma de onda (64 barras) · F04.13 normalización de volumen (loudnorm)
- [x] F04.14 almacenamiento privado (el original se borra siempre)
- [x] Límites del plan: post 5 min, respuesta 2, mensaje 5, bio de voz 30 s
- [x] F04.06 recorte y F04.08 borradores (ver «Recorte y borradores» abajo); el resto del cliente de F04 ya estaba hecho
- [x] Flujo completo probado contra S3 (MinIO en CI) y PostgreSQL reales (`pipeline`); los audios ya se asocian a publicaciones (F05) y a la bio de voz (F03.05).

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
- [x] Cliente: feed (F07), reproductor (F06) y botones de Google/Apple hechos (estos últimos necesitan tus credenciales; ver «Google y Apple en el cliente»).
- Android: minSdk 24; `http://10.0.2.2` solo en debug (cleartext). iOS: `NSMicrophoneUsageDescription`. **No se ha compilado un APK/IPA ni probado en un dispositivo** (el CI hace format/analyze/test).

## Recorte y borradores (F04.06 / F04.08)
- [x] Recorte: la hoja de recorte (RangeSlider, mínimo 1 s, «escuchar selección» que salta al inicio y para al final) se abre desde la vista previa; el tramo viaja en la creación de la subida (`trimStartMs`/`trimEndMs`) y **lo aplica el worker con FFmpeg** al procesar. El servidor valida de entrada (par completo, ≥1 s, ≤ límite del propósito) y el worker vuelve a validar contra la duración real (la app no es de fiar); el límite de duración se aplica al audio ya recortado; un recorte fuera del audio deja el audio en FAILED. Migración `0008_trim`
- [x] Borradores: se guardan desde «Publicar» (audio copiado a la carpeta de la app + JSON con título, descripción, categoría, audiencia, OneListen y recorte), lista en `/drafts` (botón en la grabadora), abrir rellena el formulario, borrar con confirmación, y se borran solos al publicar; si publicar falla se conservan. Escritura atómica y listado que ignora JSON dañado o sin audio
- [x] Pruebas: 3 unitarias en la API, 2 en el worker (FFmpeg real), 1 e2e con worker + MinIO, y 18 de Flutter (104 en total; E/S de archivos reales en las del almacén)
- [ ] Desviación del plan: los borradores usan un archivo JSON por borrador y no Drift/SQLite (pocos registros, sin consultas; evita generación de código). Si el plan exige Drift, se migra el almacén (la interfaz `DraftStore` ya lo aísla)
- [ ] El recorte se aplica en el servidor: se sube el audio completo y el original no se conserva; no hay recorte de forma de onda ni zoom, y el audio de una respuesta (REPLY) aún no se puede recortar desde la app

## F06 Reproducción y OneListen (API + worker)
- [x] `POST /v1/posts/:id/play`: autoriza con la misma regla de visibilidad que el resto; modo ilimitado → URL firmada de 5 min y alta en el historial (el contador sube una vez por persona); el autor siempre escucha sin límite
- [x] OneListen impuesto en el servidor: máquina de estados ACTIVA ⇄ PAUSADA → CONSUMIDA | EXPIRADA, una sola sesión por (usuario, publicación) reservada con restricción única (10 peticiones simultáneas → 1 sesión); abrir la publicación no consume; el autoplay exige `confirmed`
- [x] Entrega por fragmentos: el worker corta en MPEG-TS/AAC de ~4 s; la API sirve una lista HLS «viva» y cada fragmento por su cuenta (nunca una URL de S3), con credencial temporal ligada a sesión + usuario + dispositivo (clave distinta de la de acceso)
- [x] Anti-descarga: se autoriza como máximo el fragmento en curso + 2 por delante del tiempo **medido por el servidor**; sin volver atrás; 429 `TOO_EARLY` si se adelanta
- [x] Pausa, latidos, interrupción de red (sin latidos → pausa sin contar el silencio), reanudación en la misma sesión incluso desde otro dispositivo (solo si el anterior está en pausa), caducidad a los 120 s en pausa; consumo automático al cubrir la duración
- [x] `GET /v1/posts/:id/listen-state`, `GET /v1/playback/history` (los consumidos conservan metadatos y salen `locked`)
- [x] Pruebas: reloj (unitarias), 13 e2e en PostgreSQL real (incluye concurrencia y mutaciones comprobadas) y una e2e con worker + MinIO que valida que los bytes son AAC reproducible
- [x] Reproductor Flutter (`features/playback`): `PostPlayer` en cada publicación del perfil; ilimitado con velocidad (1/1.25/1.5/2×) y saltos ±10 s; OneListen con latidos, sin buscar ni cambiar velocidad, pausa/continuación sobre la misma sesión y bloqueo al terminar; una sola publicación suena a la vez; el audio solo se carga tras el permiso del servidor; pausa automática por auriculares/Bluetooth desconectados o llamada (`audio_session`); corte de red → pausa lista para continuar (15 pruebas nuevas, 65 en total)
- [x] Cliente: audio en segundo plano, cola anterior/siguiente, manos libres e historial hechos (ver sus secciones). [ ] Pendiente: nada probado en un dispositivo real (HLS en ExoPlayer/AVPlayer, Bluetooth y llamadas solo están cubiertos a nivel de abstracción). Límite conocido: no se puede impedir la grabación externa del audio.
- [ ] Los audios publicados antes de F06 no tienen fragmentos (OneListen responde 422 `NOT_STREAMABLE`); no hay datos en producción todavía.

## F07 Feed e inicio
- [x] `GET /v1/feed/following` (requiere sesión): lo más reciente de quien sigo (solo follows aceptados), sin lo propio, sin cuentas silenciadas y con la misma regla de visibilidad que todo lo demás (bloqueos, cuentas privadas, audiencias); paginación por cursor
- [x] `GET /v1/feed/discover` («Para ti» / Explorar, también para anónimos): publicaciones de los últimos 14 días ordenadas por interacción con decaimiento por antigüedad (escucha 1, like 2, respuesta 3); filtro `?category=`; excluye lo propio, lo silenciado y los OneListen que ya no se pueden escuchar; el cursor fija el instante de cálculo para que la paginación no se reordene
- [x] Cada elemento con sesión lleva `viewer: {listened, locked}` (sin claves de almacenamiento ni sesiones)
- [x] Cliente: Inicio con pestañas Siguiendo / Para ti, Explorar con categorías, recarga por arrastre, paginación infinita sin repetidos, estados vacío/error/reintento, autor tocable, OneListen consumido bloqueado
- [x] Pruebas: 4 unitarias de ranking/cursor, 9 e2e en PostgreSQL real (mutaciones comprobadas en silencio y consumidos) y 9 de Flutter (74 en total)
- [ ] Limitaciones: el ranking es una heurística simple sobre 300 candidatos recientes (sin personalización por intereses ni tabla de tendencias); no hay feed en tiempo real ni indicador de «nuevos»; el feed no precarga audio (a propósito, por OneListen)
- [ ] Nota: no pude releer las páginas de F07 del Plan Maestro (el PDF ya no está en el entorno); el diseño sigue lo ya documentado (silencio en el feed, sin precarga, visibilidad única). Conviene revisarlo contra el plan.

## Audio en segundo plano (cliente)

- [x] `VoistAudioHandler` (audio_service) es el dueño único del reproductor: notificación de medios y pantalla de bloqueo con título/autor; `BackgroundAudioEngine` toma y suelta ese reproductor (solo el dueño recibe eventos).
- [x] Los botones del sistema (notificación, bloqueo, auriculares) no tocan el reproductor: llegan al `PlayerController` como `RemoteCommand`. Así continuar un OneListen vuelve a pedir permiso al servidor y no se salta la sesión. OneListen solo muestra reproducir/pausar (sin ±10 s, sin barra); los ilimitados añaden ±10 s.
- [x] Mientras suena o carga, el controlador queda vivo (`keepAlive`) aunque se salga de la pantalla; al pausar, terminar o fallar se libera y se apaga la notificación.
- [x] Config nativa: permisos y servicio `mediaPlayback` + `MediaButtonReceiver` en Android, `MainActivity` → `AudioServiceActivity`, `UIBackgroundModes: audio` en iOS.
- [ ] Pendiente: **no está verificado en dispositivo** (no hay Android SDK/Xcode en el entorno; el CI solo ejecuta format/analyze/test). Falta pedir el permiso de notificaciones en Android 13+ en tiempo de ejecución, y probar HLS, Bluetooth y llamadas en un teléfono real.

## Cola anterior/siguiente (cliente)

- [x] La lista desde la que se toca reproducir (feed Siguiendo/Para ti, Explorar, perfil) pasa a ser la cola (`PlayQueue`). Botones anterior/siguiente en la publicación que suena, y también en la notificación/pantalla de bloqueo/auriculares.
- [x] Al terminar un audio sigue el siguiente (no se detiene en el último). Se saltan los OneListen ya escuchados (`viewer.locked`) y los que el servidor rechaza al pedir permiso.
- [x] Anterior/siguiente empiezan desde el principio; un OneListen en pausa continúa su sesión (vuelve a pedir permiso al servidor). Cambiar de audio pausa el actual (y avisa al servidor si era OneListen).
- [ ] Pendiente: la cola no pide más páginas al llegar al final de lo cargado; no hay cola editable ni «reproducir a continuación»; sin probar en dispositivo.

## Manos libres e historial (cliente)

- [x] Manos libres (icono de auricular en Inicio): sigue la cola solo y, antes de cada audio, dice «De <autor>: <título>» con la voz del sistema (`flutter_tts`); al llegar al final dice «Fin de la lista». Anterior/siguiente pausan lo que suena antes de hablar.
- [x] Un OneListen **nunca** empieza solo: la cola lo lanza con `autoplay` y el servidor exige confirmación (`CONFIRMATION_REQUIRED`); queda a la espera con aviso (en manos libres, hablado) y empieza al pulsar reproducir (pantalla, notificación o auricular). Esto también corrige el avance automático de la cola, que antes pedía el permiso sin `autoplay`.
- [x] Las órdenes del sistema se enrutan a la publicación activa de la cola (no al motor de audio), así funcionan aunque el reproductor del audio terminado ya se liberó.
- [x] `QueueNavigator` vive a nivel de app: el reproductor que pide avanzar se libera al terminar y ya no se usa su `ref` después.
- [x] Historial (`/history`, icono en Inicio): `GET /playback/history`, estado (completo / dónde te quedaste / OneListen ya escuchado), «hace 3 h», veces; se puede volver a oír (los OneListen consumidos salen bloqueados) y la lista funciona como cola.
- [ ] Pendiente: manos libres no tiene comandos de voz (solo avisos hablados) ni se guarda entre sesiones; el historial no pagina (últimos 50) ni permite borrar; sin probar en dispositivo (voz, idioma instalado, foco de audio entre aviso y audio). El servicio de TTS en `<queries>` de Android no está verificado en un build.

## Foto de perfil y bio de voz (F03)

- [x] API: `POST /users/me/avatar/upload-url` (JPEG/PNG/WebP, ≤ 2 MB, URL firmada de un solo objeto) → `POST /users/me/avatar/complete` (comprueba que la clave sea del usuario, el tamaño y los **bytes reales** de la imagen; si no es imagen, la borra) → `DELETE /users/me/avatar`. Reemplazar o quitar borra el objeto anterior.
- [x] El perfil devuelve `avatarUrl` y `voiceBio {url, durationMs, waveform}` como URL firmadas de 1 h (nunca claves de almacenamiento); la bio de voz ya se fijaba con `voiceBioAssetId`.
- [x] Cliente: tocar la foto propia → elegir de la galería (se reduce a 512 px en el dispositivo) o quitar; pantalla «Bio de voz» (grabar hasta 30 s, escuchar, repetir, guardar; si fijar la bio falla el reintento no vuelve a subir); la bio se escucha en el perfil de cualquiera y se puede quitar.
- [x] Probado contra almacenamiento S3 real (moto en local, MinIO en CI): PUT firmado → complete → descarga de la imagen, borrado de la anterior, rechazo de archivos que no son imagen, y bio de voz procesada por el worker y descargable.
- [ ] Pendiente: foto de otras personas en feeds, listas y comentarios (los listados siguen sin `avatarUrl`); recorte/encuadre de la foto; cámara; la URL firmada de la foto caduca en 1 h (se vuelve a pedir al refrescar el perfil); la bio de voz suena por el motor de audio compartido, así que los botones de la notificación no la controlan (igual que las respuestas); sin probar en dispositivo (galería, permisos de fotos en iOS).

## Google y Apple en el cliente (F02.06)

- [x] Botones «Continuar con Google / Apple» en inicio de sesión y registro. Solo aparecen los proveedores **configurados** en ese dispositivo (sin configuración no hay botones muertos). La app obtiene el `id_token` (`google_sign_in` 7, `sign_in_with_apple`) y el servidor lo verifica (`POST /auth/google|apple`).
- [x] Cuenta nueva: el servidor responde `TERMS_REQUIRED` y la app pide aceptar los términos antes de reintentar con `acceptTerms`; cancelar en el proveedor no hace nada; 501 (servidor sin el proveedor) muestra un mensaje claro.
- [ ] **Falta configurar, y no se puede hacer desde el repo** (necesita tus cuentas de Google Cloud y Apple Developer):
  - Google: crear un ID de cliente **web** (el que va en `GOOGLE_CLIENT_IDS` del servidor) y uno de Android (paquete `app.voist.voist` + huella SHA-1) y uno de iOS. Compilar con `--dart-define=GOOGLE_SERVER_CLIENT_ID=<web>` y, en iOS, `--dart-define=GOOGLE_IOS_CLIENT_ID=<ios>`; en iOS además añadir el esquema URL invertido del ID de cliente en `Info.plist` (`CFBundleURLTypes`).
  - Apple en iOS: activar la capacidad «Sign in with Apple» en Xcode (genera el `.entitlements`) y poner el Bundle ID en `APPLE_CLIENT_IDS`. Apple en Android: un Services ID + URL de retorno con dominio propio (`--dart-define=APPLE_SERVICE_ID=… --dart-define=APPLE_REDIRECT_URI=…`, y el Services ID también en `APPLE_CLIENT_IDS`).
- [ ] Pendiente: **nada de esto se ha probado con un proveedor real** (solo con proveedores simulados y con el verificador del servidor probado contra tokens firmados de prueba); el servidor no comprueba `nonce` (el token se acepta por firma, emisor, audiencia y caducidad); «Eliminar cuenta» y desvincular proveedor no existen.

## F08 Me gusta y respuestas de voz
- [x] `POST/DELETE /v1/posts/:id/like`: idempotente y seguro con dobles toques simultáneos (20 likes en paralelo cuentan 1); el contador solo cambia cuando el like se crea o se quita de verdad; solo sobre lo que se puede ver (privado, bloqueos y borrados → 404)
- [x] `GET /v1/users/me/likes` (paginado, solo lo aún visible) y `viewer.liked` en el detalle y en los feeds
- [x] Respuestas de voz: `POST/GET /v1/posts/:id/replies` (audio propio, propósito REPLY, ≤120 s, ya procesado, uso único; máx. 100/día); lista en orden cronológico con cursor, sin borradas y sin personas bloqueadas en ningún sentido; `DELETE /v1/replies/:id` (la autora o el autor del hilo; borrado lógico, el contador baja una vez); `POST /v1/replies/:id/play` → URL firmada de 5 min, solo si se ve la publicación
- [x] Las respuestas y los likes cuentan en el ranking de «Para ti»
- [x] Cliente: corazón optimista con reversión y sin duplicados, pantalla de respuestas (oír con URL pedida al tocar, borrar si procede) y grabadora de respuesta en hoja inferior (≤2 min) cuyo reintento no vuelve a subir el audio
- [x] Pruebas: 10 e2e nuevas en PostgreSQL real (mutaciones comprobadas en contador de likes y permiso de borrado) y 12 de Flutter (86 en total)
- [ ] Pendiente: hilos (respuestas a respuestas), likes en respuestas, notificaciones, límites anti-abuso más finos, reportar/moderar (F-moderación). Las respuestas son siempre de escucha ilimitada y se oyen con URL firmada (sin OneListen). No pude releer las páginas de F08 del plan: conviene revisarlo contra él.

## Hilos y me gusta en respuestas
- [x] Me gusta en respuestas: `POST/DELETE /v1/replies/:id/like` (idempotente, contador real, mismas reglas de visibilidad y bloqueo), `counts.likes` y `viewer.liked` en cada respuesta, aviso `REPLY_LIKE` una vez por persona y respuesta
- [x] Hilos **anidados** (hasta profundidad 4, `MAX_REPLY_DEPTH`; más abajo se contesta como hermana): `POST /v1/replies/:id/replies` y `GET /v1/replies/:id/replies` (hijas directas, paginado por cursor). La lista de la publicación solo trae principales (`counts.replies` = directas); `post.replyCount` cuenta todas. Borrar una respuesta se lleva todo su subárbol (consulta recursiva) y ajusta contadores. Migración 0012 (`depth`, con relleno de las existentes) Avisa a quien se contestó y, si es otra persona, al autor de la publicación
- [x] Cliente: corazón por respuesta (optimista, revierte), «Responder» (misma grabadora), hilo desplegable bajo cada respuesta y borrar en el hilo (autora o autor de la publicación)
- [x] Pruebas: 6 e2e nuevas (mutación comprobada en el filtro de principales) y 6 de Flutter; migración 0011
- [x] `GET /v1/posts/:id/replies?sort=top|oldest` (más gustadas primero, empate cronológico; por defecto cronológico) con selector en la pantalla de respuestas
- [x] `GET /v1/replies/:id` (la respuesta, a quién contestaba y la publicación) y pantalla `/replies/:id`: los avisos de respuesta y de me gusta en respuesta abren directamente la respuesta con su hilo desplegado y un botón a la publicación
- [x] Cliente: hilos recursivos con sangría limitada, «Ver más respuestas» (20 por página)
- [ ] Pendiente: el hilo de un aviso no hace scroll ni resalta la respuesta concreta dentro de un hilo largo; no hay «contraer todo»

## F09 Notificaciones
- [x] Modelo `Notification` (migración 0009) con clave de deduplicación: seguir, solicitud, solicitud aceptada, me gusta (una por persona y publicación) y respuesta; nunca a uno mismo, ni con bloqueos en ningún sentido, ni de personas silenciadas
- [x] `GET /v1/notifications` (cursor; oculta actores borrados/bloqueados y publicaciones que ya no se ven), `GET /unread-count`, `POST /read` (solo las propias), dispositivos push `POST/DELETE /notifications/devices` (máx. 10 por persona; un token cambia de dueño si otra cuenta inicia sesión en el mismo móvil)
- [x] Envío push por FCM HTTP v1 (`FCM_SERVICE_ACCOUNT_JSON`), con token cacheado y borrado de tokens inválidos; sin configurar no hace nada. Probado contra un servidor FCM simulado, no contra Google
- [x] Cliente: campana con insignia en Inicio (consulta cada minuto), pantalla de avisos (marca leído al abrir, paginada), toque → perfil o respuestas de la publicación (`GET /posts/:id`), registro/baja del token push según la sesión
- [ ] Pendiente: el origen real del token (`firebase_messaging`) necesita `google-services.json` / clave APNs que no tengo; hoy `NoPushTokenSource` no registra nada. Permiso POST_NOTIFICATIONS en Android 13+. Diseñado sin poder releer el PDF.

## F09 Chats de voz
- [x] Modelo `Conversation` (par ordenado, único) y `Message` (migración 0010); solo mensajes de voz (propósito MESSAGE, ≤ 300 s, ya procesado, de uso único), sin texto
- [x] `POST /v1/conversations` (abre o recupera; no con uno mismo; bloqueo en cualquier sentido → 404; máx. 20 nuevas/día), `GET /conversations` (solo con mensajes, por actividad, con cursor, último mensaje y no oídos; oculta bloqueados y cuentas eliminadas), `GET /conversations/unread-count`, `GET/POST /conversations/:id/messages` (más nuevos primero; máx. 300/día; bloqueado → 403), `POST /conversations/:id/read`, `DELETE /messages/:id` (solo quien lo envió; borrado lógico), `POST /messages/:id/play` (URL firmada de 5 min solo para las dos personas)
- [x] Push de «te envió un mensaje de voz» por el mismo FCM (sin fila en la bandeja de avisos; respeta bloqueos y silencios)
- [x] Cliente: pestaña Chats (lista con vista previa, no oídos e insignia en la barra inferior), pantalla de conversación (burbujas, play con URL pedida al tocar, borrar lo propio, grabadora hasta 5 min que reutiliza la de respuestas, refresco cada 15 s, marca leído al abrir) y botón «Enviar mensaje de voz» en perfiles ajenos
- [x] Pruebas: 9 e2e nuevas en PostgreSQL real (mutación comprobada en el bloqueo al enviar), 2 unitarias del push y 14 de Flutter
- [ ] Pendiente: tiempo real (hoy se consulta cada 15 s/1 min; WebSocket/SSE), chats de grupo, confirmaciones de entrega, (solicitudes de mensaje y reportes ya hechos, ver abajo), abrir el chat desde el push (el token real depende de Firebase). Diseñado sin poder releer el PDF: conviene revisarlo contra él.

## Moderación y reportes
- [x] `POST /v1/reports` (publicación, respuesta, mensaje de voz o persona; motivos SPAM/HARASSMENT/HATE/SEXUAL/VIOLENCE/SELF_HARM/ILLEGAL/OTHER y detalles ≤ 500). Solo se puede denunciar lo que se ve (un mensaje, solo en una conversación propia aunque haya bloqueo), no a uno mismo; repetir la misma denuncia devuelve la primera; máx. 20 al día (429). Migración 0013 (`Report`, `ModerationAction`, `User.suspendedAt/suspensionReason`)
- [x] Cola para el equipo (`/v1/admin/reports`, rol MODERATOR o más): abiertas primero por antigüedad, con cuántas más hay sobre lo mismo; detalle con URL firmada de 5 min para oír el audio. Acciones: DESCARTAR (cierra todas las abiertas sobre ese objetivo), RETIRAR CONTENIDO (borrado lógico; en respuestas se lleva el hilo y ajusta contadores) y SUSPENDER CUENTA (solo ADMIN; no a otro del equipo). Todo queda en `ModerationAction`. Reabrir una ya resuelta → 409
- [x] Suspensión: marca `suspendedAt` y `deletedAt` (desaparecen perfil y publicaciones), revoca los refresh tokens y cierra sus denuncias abiertas; el inicio de sesión responde 403 `ACCOUNT_SUSPENDED` (solo si la contraseña es correcta) y el registro con ese correo 409. `POST /v1/admin/users/:id/restore` (ADMIN) la levanta
- [x] Panel web mínimo en `/admin` (lo sirve la API; sesión solo en memoria, CSP estricta): cola, detalle con reproductor, acciones y restaurar. Comprobado con un navegador real (lista, detalle con audio, descartar y rechazo de cuentas sin rol)
- [x] Mensajes privados denunciados (Plan Maestro pág. 38: acceso autorizado, justificado y auditado): el detalle ya **no** entrega su audio; hay que pedirlo con `POST /v1/admin/reports/:id/access {justification ≥ 15 caracteres}`, solo con la denuncia abierta, y cada escucha queda en `ModerationAction` (`ACCESS_PRIVATE_CONTENT`, moderador, mensaje y justificación) antes de entregar la URL (5 min). El panel lo pide con un cuadro de texto. Migración 0014
- [x] `npm run user:role -- <correo|usuario> <USER|MODERATOR|ADMIN|SUPERADMIN>` para dar roles (hace falta `DATABASE_URL`)
- [x] Corregido de paso: `RolesGuard` ignoraba `@Roles` puesto en la clase (solo leía el del método); ahora lee ambos
- [x] Cliente: bandera para denunciar en publicaciones ajenas, respuestas ajenas, mensajes recibidos y perfiles ajenos (en la barra), con hoja de motivo + detalles y confirmación
- [ ] Pendiente (el ocultado automático, los avisos a la persona denunciada y las apelaciones se hicieron en «Cierre de F11»): no hay aviso a quien denuncia; el token de acceso de una cuenta suspendida (o de un moderador al que se le quita el rol) sigue valiendo hasta que caduca; el panel de `apps/admin` sigue sin existir (solo esta página mínima); el cliente no muestra un mensaje propio para `ACCOUNT_SUSPENDED` más allá del texto del servidor. Diseñado sin poder releer el PDF.

## F08: guardados, permisos para responder y menciones
- [x] **Guardados (F08.07):** `POST/DELETE /v1/posts/:id/save` (idempotentes; guardar exige poder ver la publicación, quitar no) y `GET /v1/users/me/saved` (cursor, última guardada primero, oculta lo que ya no se ve). `viewer.saved` en detalle, feed y listas. Cliente: marcador en cada publicación del perfil/guardados y pantalla `/saved` (icono en el perfil propio). Migración 0015 (`SavedPost`)
- [x] **Quién puede responder (F08.09):** `Post.replyPolicy` = `EVERYONE` | `FOLLOWERS` (seguimiento aceptado; uno pendiente no vale) | `NOBODY`; la autora siempre puede. Se elige al publicar (y se guarda en borradores) y se cambia con `PATCH`. Se aplica a respuestas a la publicación **y** a respuestas dentro de un hilo (403 con motivo). El detalle y el feed traen `viewer.canReply` y el cliente oculta «Responder» si no puede
- [x] **Menciones (F08.05):** los `@usuario` de la descripción (hasta 5, solo cuentas que existen) se guardan en `Post.mentions` y avisan a la persona (nuevo aviso `MENTION`, una vez por publicación) solo si puede ver la publicación y no hay bloqueo ni silencio; al editar solo se avisa de las nuevas. Tocar el aviso abre la publicación
- [x] Refactor necesario: la regla de visibilidad pasó a `posts/visibility.ts` (un import circular PostsService↔NotificationsService rompía la inyección)
- [x] Pruebas: 3 e2e nuevas (mutación comprobada en el permiso de responder en hilos y en la visibilidad de menciones), 4 unitarias y 11 de Flutter
- [ ] Pendiente: las menciones solo se detectan en la descripción (no hay selector de personas ni enlace tocable dentro del texto); no se pueden mencionar dentro de respuestas (son solo voz); la lista de guardados no tiene carpetas ni búsqueda; quién puede responder no se muestra en la tarjeta (solo se oculta el botón); `myLikes` no trae aún `viewer.saved/canReply`. Notificaciones de mención no tienen preferencia para silenciarlas (F10.09)

## Solicitudes de mensaje y preferencias de avisos (F09.02, F10.09, F10.10)
- [x] **Solicitudes de mensaje:** la primera vez que alguien escribe a quien *no le sigue* (seguimiento aceptado) la conversación queda `PENDING`. Quien la recibe no la ve en su lista ni suma a su contador, no suena su móvil (sin push), y la encuentra en **Solicitudes** (`GET /v1/conversations/requests`, `unread-count` trae `requests`). Puede oír los mensajes antes de decidir. Mientras no acepte, quien escribe puede mandar **3** (`MAX_REQUEST_MESSAGES`). `POST /conversations/:id/accept` (idempotente, solo quien recibe) o contestar = chat normal; `.../decline` = quien escribió no puede seguir (403) y **no se entera** (sigue viéndola «enviada»); si luego quien rechazó le escribe, se reabre. Si quien recibe ya sigue a quien escribe, no hay solicitud. Las conversaciones existentes no cambian. Migración 0016 (`Conversation.requestStatus/requesterId`)
- [x] Cliente: entrada «Solicitudes de mensaje» con contador en Chats, pantalla de solicitudes, y en la conversación aviso con Aceptar/Rechazar (recibida) o nota del límite (enviada); la insignia de la pestaña suma las solicitudes
- [x] **Preferencias de avisos** (`GET/PUT /v1/notifications/preferences`, parciales; sin fila = todo activo): seguidores, me gusta, respuestas, menciones y mensajes de voz se apagan por familia (apagada = **no se crea ni el aviso**, salvo mensajes, que solo callan el push), interruptor general de push y **horario de silencio** (hora local con desfase respecto a UTC, admite cruzar la medianoche): en silencio el aviso llega a la bandeja pero no suena. Cliente: pantalla desde el icono de ajustes en Avisos, cambios optimistas con vuelta atrás si falla
- [x] Pruebas: 10 e2e nuevas (mutaciones comprobadas: rechazo, horario de silencio y lista principal), 4 unitarias y 17 de Flutter; tras esto los tests antiguos de chat hacen que los usuarios se sigan entre sí
- [ ] Pendiente: el desfase horario se manda al guardar (si la persona viaja o cambia el horario de verano, el silencio se corre hasta que vuelva a guardar); no hay preferencias por persona ni «silenciar conversación» (F09.12), ni aviso en la bandeja de una solicitud nueva (solo la insignia); sin límite propio de solicitudes enviadas por día (rige el de 20 conversaciones nuevas); un mensaje de solicitud no se puede retirar de la bandeja del receptor salvo bloqueando. Agrupación de avisos (F10.13) y alertas de seguridad (F10.08) siguen sin hacerse

## Chats en tiempo real y estados (F09.05, F09.06, F09.07)

- [x] API: WebSocket en `/v1/chats/ws?access_token=<JWT>` (librería `ws`, sin Socket.IO). Eventos del servidor: `ready`, `message`, `conversation` (solicitud aceptada), `delivered`, `played`, `recording`. Los eventos no llevan contenido: el cliente vuelve a pedir lo que necesita a la API (que ya valida permisos). Límites: 5 conexiones por persona (429), 10 mensajes/s entrantes, 1 KB, latido cada 30 s; token inválido → 401.
- [x] Estados de mis mensajes (`status`: `SENT` → `DELIVERED` → `LISTENED`) con `Message.deliveredAt/playedAt` (migración 0017). Entregado = el destinatario estaba conectado o abrió la conversación; escuchado = reprodujo el audio (`play`).
- [x] «grabando…»: el cliente avisa al empezar/parar de grabar; el servidor solo lo reenvía si ambos son miembros, sin bloqueos y la otra persona vive; quien recibe una solicitud pendiente no puede emitirlo. Se apaga solo a los 6 s.
- [x] Cliente: `WsChatRealtime` con reconexión (1→30 s) y renovación de token tras un rechazo; un binder en el shell refresca insignia, bandeja, solicitudes y la conversación abierta; marcas ✓ / ✓✓ / «Escuchado» en las burbujas propias.
- [ ] Límites asumidos: el registro de conexiones vive en un solo proceso (con varias réplicas hace falta Redis pub/sub; el sondeo de 15 s/1 min queda como respaldo); la confirmación de escucha no se puede desactivar; en solicitudes pendientes no se muestra entregado/escuchado al solicitante; el token va en la query del WebSocket (el log de acceso debe recortarla); sin «escribiendo» (todo es voz) y los avisos de la pestaña Avisos siguen por sondeo.

## Echo: compartir con una reflexión de voz (F08.06)

- [x] API: `POST /v1/posts/:id/echo` (mismo cuerpo que publicar; la reflexión dura hasta 2 min) crea una publicación propia con `echoOfId` (migración 0018); `GET /v1/posts/:id/echoes` los lista. Todas las vistas (feed, perfil, guardados, me gusta, detalle) traen `counts.echoes` y, si es un Echo, la tarjeta `echoOf` (id, título, autor, duración, modo de escucha).
- [x] Reglas: solo se comparte lo público de cuentas públicas y visible para quien comparte (bloqueos y borrados → 404; no pública → 403); no se comparte un Echo (400, la cadena no crece); un Echo por persona y publicación (409; si lo borra puede volver a compartir); cuenta para el límite de 20 publicaciones al día. **OneListen:** el Echo no copia ni expone el audio del original; la tarjeta no tiene URL y para oírlo hay que abrir el original, así que compartir no devuelve ni reinicia el permiso de escucha de nadie. Si el original se borra o deja de verse, la tarjeta llega como `unavailable` sin contenido.
- [x] Aviso `ECHO` a la autora (familia «menciones» de las preferencias), deduplicado por Echo.
- [x] Cliente: botón ⟳ con contador en cada publicación pública (graba y comparte desde una hoja), tarjeta del original dentro del Echo (toca para abrir el original), aviso «compartió tu audio con una reflexión».
- [ ] Pendiente: compartir sin reflexión (reenviar) no existe a propósito; el enlace de la publicación (`shareUrl`) sigue sin botón de «copiar/compartir fuera de la app» en el cliente; un Echo no se actualiza si la autora cambia la audiencia del original (la tarjeta solo se oculta si ya no se ve); el contador cuenta Echos no borrados, no los que el espectador puede ver.

## Cierre de F09: responder, silenciar/archivar, consecutivos, sincronización e idempotencia (F09.08, .09, .12, .15, .16)

- [x] F09.09 **Responder a un mensaje concreto**: `replyToId` al enviar (debe ser un mensaje no borrado de la misma conversación, si no 400); el mensaje trae `replyTo` con tarjeta (`mine`, duración) o `unavailable` si el original se borró. Cliente: botón ↩ en cada burbuja, barra «Respondiendo a…» con cancelar y tarjeta «En respuesta a…» dentro de la burbuja.
- [x] F09.12 **Silenciar y archivar** (privado de cada persona, `ConversationUserState`, migración 0019): `PATCH /v1/conversations/:id/settings {muted?, archived?}`; `GET /v1/conversations?archived=true` lista las archivadas y la bandeja normal no las trae. Silenciada = sin push y fuera de la insignia (sigue marcada como no oída dentro de la bandeja). Archivada vuelve a la bandeja con un mensaje nuevo, salvo que también esté silenciada. Cliente: menú ⋮ por conversación, icono de silenciada y pantalla «Archivadas».
- [x] F09.16 **Envío seguro y sin duplicados**: `clientId` opcional (8-64 caracteres `[A-Za-z0-9_-]`), único por remitente; reintentar con el mismo devuelve el mensaje ya creado sin duplicar ni volver a avisar (también con envíos simultáneos); el mismo `clientId` en otra conversación es 409. El cliente genera uno por hoja de grabación y lo reutiliza en los reintentos.
- [x] F09.15 **Sincronización entre dispositivos**: un mensaje enviado, leído, borrado o un cambio de silencio/archivo avisa por WebSocket a todos los dispositivos de la persona (hasta 5 conexiones) para que refresquen insignia, bandeja y conversación; el estado vive en el servidor, no en el dispositivo.
- [x] F09.08 **Reproducción consecutiva**: al terminar un mensaje recibido suena solo el siguiente que aún no se haya oído (se salta lo ya oído y lo propio); parar o salir de la pantalla corta la cadena.
- [ ] Límites asumidos: sin selector de «reproducción consecutiva» en ajustes (siempre activa en el chat); sin sincronizar entre dispositivos qué mensaje se estaba oyendo ni borradores de mensajes; el `clientId` no caduca; silenciar no se puede programar por tiempo; no se puede responder tocando la tarjeta para saltar al original.

## Cierre de F10: agrupación, alertas de seguridad, enlaces profundos y reintentos (F10.08, .11, .12, .13)

- [x] F10.13 **Agrupación**: `GET /v1/notifications` junta en un solo aviso los «me gusta» de la misma publicación o respuesta y los nuevos seguidores (hasta 24 h de diferencia con el más reciente) dentro de la página: `count`, `actors` (hasta 3) e `ids`. Un grupo está leído solo si todos sus avisos lo están; el contador de no leídas sigue contando avisos, no grupos. Cliente: «A Ana y 2 más les gustó…», «Ana y 1 más empezaron a seguirte».
- [x] F10.08 **Alertas de seguridad** (`type: SECURITY`, sin actor, migración 0020): *dispositivo nuevo* (inicio de sesión con un `deviceId` que la cuenta no había usado; el primer dispositivo conocido y los inicios sin `deviceId` no avisan), *contraseña restablecida* y *sesiones cerradas por reutilizar un token de sesión*. No se pueden apagar por familia ni callan en el horario de silencio (solo el interruptor general de push las deja sin sonar); se guardan en la bandeja siempre. Sin actor ni enlace propio: se muestran con un escudo.
- [x] F10.11 **Enlaces profundos**: cada aviso y cada push (`data.link`) lleva una ruta de la app (`/p/<id>`, `/replies/<id>`, `/u/<usuario>`, `/chats/<id>`, `/notifications`), sin audio ni datos privados. El cliente la valida con `DeepLinks.resolve` (solo rutas conocidas con ids bien formados y el dominio `voist.app`; lo demás se ignora) y la pantalla de destino comprueba los permisos como siempre. Rutas `/p/:id` añadidas; filtro de intents de Android para `https://voist.app/p|u|chats/…`. Un `PushOpenSource` (hoy vacío) entrega los toques en notificaciones, con sesión iniciada.
- [x] F10.12 **Reintentos y duplicados**: el envío a FCM reintenta hasta 3 veces con espera creciente (500 ms, 1 s) los fallos pasajeros (red, 429, 5xx); un 4xx definitivo (`rejected`) o un token inválido no se reintentan. Cada push lleva una clave de colapso (hash de 40 caracteres) para que el aviso nuevo sustituya al anterior en el móvil. Los avisos duplicados ya se evitaban con `dedupeKey` único.
- [x] F10.07 los mensajes de voz nuevos avisan por push y se ven en la pestaña Chats (con su insignia); no crean fila en el centro de avisos a propósito.
- [ ] Pendiente (necesita cuentas que no tengo): el token real y los toques en notificaciones (`firebase_messaging`, `google-services.json`, clave APNs en Firebase, F10.01) y el permiso `POST_NOTIFICATIONS` de Android 13+; que Android abra `https://voist.app/...` sin preguntar exige el dominio y `/.well-known/assetlinks.json` (en iOS, `apple-app-site-association`). La agrupación es por página (un grupo puede partirse en el límite de la paginación); no hay agrupación de push en el móvil más allá de la clave de colapso; sin alerta por cambio de correo (no existe aún) ni por inicio desde otro país.

## Cierre de F11: severidad, sanciones, apelaciones, edad mínima y normas (F11.04, .15-.21)
- [x] **Severidad y plazos (Plan Maestro, «Moderación proactiva»):** cada denuncia lleva `severity` según el motivo (ILLEGAL/VIOLENCE/SELF_HARM → CRITICAL, 1 h; HARASSMENT/HATE/SEXUAL → HIGH, 12 h; SPAM → MEDIUM, 48 h; OTHER → LOW, 7 d) y `dueAt`. La cola va de lo más grave a lo más antiguo y marca `overdue`. Código en `src/moderation/severity.ts`.
- [x] **Ocultado preventivo (F11.15):** `Post.hiddenAt`. Una denuncia crítica oculta la publicación al instante; con un motivo HIGH hacen falta 2 personas distintas; el spam nunca oculta. `postVisibleWhere` la excluye para todos, incluida la autora (que recibe un aviso). Descartar la denuncia la devuelve (y avisa); retirarla la borra. Queda en `ModerationAction` (`HIDE_CONTENT`, moderador `system`).
- [x] **Sanciones (F11.16, F11.17, F11.19):** modelo `Sanction` (WARNING, REMOVAL, SUSPENSION, BAN) que nunca se borra (revocar pone `revokedAt`). Acciones del panel: `WARN_USER`, `REMOVE_CONTENT` (ahora deja constancia), `SUSPEND_USER` con `days` opcional (1-365; sin días es indefinida) y `BAN_USER` (solo administradores; la baja no vence y el correo sigue ocupado, así que no se puede volver a registrar). La suspensión temporal se levanta sola: al iniciar sesión y con un barrido cada 5 min (`SanctionsService.liftExpired`). `ACCOUNT_SUSPENDED` ahora trae `banned` y `until`. Historial propio en `GET /v1/sanctions/me`, y para administración `GET /v1/admin/users/:id/sanctions`.
- [x] **Apelaciones (F11.18):** una por sanción y en 30 días (`POST /v1/appeals`); quien está suspendido apela con sus credenciales (`POST /v1/appeals/history` y `/v1/appeals/by-credentials`, límite 5/min). Las resuelve un ADMIN **distinto** de quien sancionó (`POST /v1/admin/appeals/:id/resolve`, `UPHELD`/`OVERTURNED`). Si prospera: se revoca la sanción, se reactiva la cuenta (si no quedan otras restricciones) o se restaura la publicación retirada. Avisos `APPEAL_UPHELD/OVERTURNED`. Todo queda auditado (`RESOLVE_APPEAL`).
- [x] **Avisos de moderación:** `SANCTION_WARNING`, `CONTENT_REMOVED`, `CONTENT_HIDDEN`, `CONTENT_RESTORED` y los de apelación usan el canal de alertas de seguridad: no se pueden apagar con preferencias ni horas de silencio. Su enlace profundo es `/sanctions`.
- [x] **Edad mínima y menores (F11.21):** `User.birthDate` (solo `DATE`, nunca se expone). El registro y el alta social exigen `birthDate`; por debajo de `MIN_AGE` (13 por defecto) responde 403 `UNDERAGE` y **no guarda nada**. Una persona adulta no puede iniciar un chat con un menor que no la sigue (403 con el mismo mensaje que un bloqueo, para no revelar la edad); sin fecha conocida (cuentas anteriores) se trata como adulta.
- [x] **Cuentas nuevas (F11.04):** durante los primeros 3 días, 5 publicaciones al día en vez de 20.
- [x] **Normas de la comunidad (F11.20):** `GET /v1/policies/community` (JSON, público) y página `/normas`; en la app, pantalla `/policies` (se lee antes de registrarse) con enlace desde el registro. El texto es un **borrador marcado `legalReview: PENDING`**.
- [x] **Cliente:** fecha de nacimiento en el registro y en el alta con Google/Apple; mensaje claro de cuenta suspendida/dada de baja con botón «Ver sanciones y apelar»; pantalla `/sanctions` (historial + apelar), también en `/appeal` con las credenciales; avisos de moderación en la bandeja; botón en el perfil propio. Panel `/admin`: severidad y plazos, advertir, suspender (con días), dar de baja y cola de apelaciones.
- [ ] No hecho / decisiones abiertas: **F11.22 transcripción asistida** (no hay ASR disponible); **la edad mínima exacta por país y el texto de las normas necesitan asesoría legal** (el Plan Maestro lo exige); el ocultado automático solo cubre publicaciones (respuestas y mensajes siguen a la espera de revisión humana), y restaurar tras una apelación solo devuelve publicaciones (respuestas y mensajes retirados siguen retirados); las apelaciones no tienen notas internas ni segunda instancia; los menores no tienen aún reglas propias de privacidad por defecto (cuenta privada, sin descubrimiento); la fecha de nacimiento se declara, no se verifica; los tokens de acceso de una cuenta suspendida siguen valiendo hasta caducar (≤ vida del token); falta el resto de F11 técnico (F11.02 cifrado en reposo, F11.05 validación real de formato, F11.06 gestión de secretos, F11.09 análisis de dependencias) y el panel completo `apps/admin` (F12).

## F12 Panel administrativo (F12.01-F12.06, .08-.13)
- [x] **Segundo factor (F12.01):** TOTP (RFC 6238, compatible con cualquier app de autenticación). Todas las rutas del personal (`@Roles`, incluida la cola de moderación de F11) exigen un token con `mfa: true`; sin él responden 403 `MFA_REQUIRED`. Flujo: iniciar sesión normal → `GET /admin/mfa` → (`POST /admin/mfa/setup` + `/enable`) o `/verify` con el código → token de 30 min con `mfa`. El secreto se guarda cifrado (AES-GCM, clave derivada de `JWT_SECRET`), un código no se puede reutilizar (se anota el intervalo, con condición atómica) y se tolera ±1 intervalo de reloj. Un SUPERADMIN restablece el factor perdido (`POST /admin/users/:id/mfa/reset`, auditado); quitar el rol borra el factor. `ADMIN_MFA=off` lo desactiva solo en desarrollo/pruebas.
- [x] **Dashboard (F12.02) y métricas (F12.13):** `GET /admin/dashboard` (usuarios, publicaciones, reportes abiertos/críticos/fuera de plazo, apelaciones, audio por estado y atascado, incidencias) y `GET /admin/metrics?days=` (series diarias de altas, publicaciones, respuestas y escuchas, hasta 90 días).
- [x] **Usuarios (F12.03):** búsqueda y filtros, ficha con conteos y consumo de almacenamiento, cambio de rol solo por SUPERADMIN (nunca el propio; cierra las sesiones de esa persona). Suspender/avisar/dar de baja sigue por las denuncias (F11).
- [x] **Publicaciones (F12.04):** buscar por texto/estado, ocultar, mostrar, retirar y restaurar (ADMIN), todo auditado.
- [x] **Reportes, sanciones y apelaciones (F12.05-06):** ya hechos en F11; el panel los integra en la misma interfaz.
- [x] **Almacenamiento y audio (F12.08, F12.09):** bytes por uso y mayores consumos (sumas sin desbordar 32 bits), audios fallidos con su error y atascados (UPLOADING/PROCESSING > 15 min).
- [x] **Funcionalidades (F12.10):** `FeatureFlag` (activa/valor/nota) editable por ADMIN y `GET /v1/config` público (sin notas internas) para la app; sirve también para una versión mínima (`min-app-version`).
- [x] **Auditoría (F12.11):** `AuditLog` (solo se añade) para acciones del panel, filtrable por persona/acción con paginación, más la vista de las acciones de moderación (`source=moderation`).
- [x] **Incidencias (F12.12):** abrir, severidad, estados OPEN→MONITORING→RESOLVED con cronología; una resuelta no se reabre.
- [x] **Interfaz:** la página `/admin` (sin dependencias) ahora tiene el paso de segundo factor y las secciones Resumen, Reportes, Apelaciones, Usuarios, Publicaciones, Audio, Funcionalidades, Incidencias y Auditoría.
- [ ] No hecho / pendiente: **F12.07 categorías** (siguen siendo la lista fija `CATEGORIES`; hace falta una tabla y que la validación de publicaciones la consulte); `apps/admin` como aplicación aparte (React, etc.) no existe: la página mínima es la interfaz; **la app móvil aún no lee `/v1/config`** (flags y versión mínima no se aplican en el cliente); sin códigos de recuperación del segundo factor (se restablece por SUPERADMIN, y si el único SUPERADMIN lo pierde hay que hacerlo por base de datos); sin MFA obligatorio para crear el primer SUPERADMIN (se asigna a mano en BD); la sesión con `mfa` dura 30 min y no se renueva sola; el token de acceso conserva el rol con el que se emitió hasta caducar (el cambio de rol cierra los refresh tokens, no el access token vigente); los límites de la API del panel dependen del rate limit general; la auditoría no registra las lecturas.

## Cierre de F11 técnico (F11.01-.07, .09)

- [x] **Control de acceso (F11.01):** una prueba enumera *todas* las rutas del servidor y exige 401 sin token salvo una lista explícita de públicas (con justificación) y de autenticación opcional; también comprueba que un usuario normal recibe 403 en todo `/v1/admin/*`. Una ruta nueva sin guard hace fallar la prueba.
- [x] **Cabeceras y HTTPS (F11.02):** `SecurityHeadersMiddleware` (nosniff, DENY, no-referrer, CORP, Permissions-Policy, HSTS). Con `FORCE_HTTPS=1` toda petición sin `x-forwarded-proto: https` recibe 426 `HTTPS_REQUIRED` (salvo `/health`).
- [x] **Secretos (F11.06):** en `NODE_ENV=production` el arranque se niega (`assertSafeConfig`) con `JWT_SECRET` corto o de ejemplo, contraseñas/llaves S3 de desarrollo, `ADMIN_MFA=off` o sin `FORCE_HTTPS=1`. `scripts/check-secrets.sh` (en CI) busca llaves y archivos sensibles versionados.
- [x] **Validación real de formato (F11.05):** al completar la subida se leen los primeros bytes del objeto (`sniffAudio`: mp4/m4a, ogg, wav, flac, webm, amr, mp3, aac); si no es audio, el recurso pasa a `FAILED`, se borra el objeto y responde 400. (Las fotos ya tenían `sniffImage`.)
- [x] **Auditoría (F11.07):** `PASSWORD_RESET`, `ACCOUNT_DELETED`, `REFRESH_TOKEN_REUSE` y `SESSIONS_CLOSED_ALL` se suman a las acciones de F11/F12 en `AuditLog` (sin secretos en el detalle).
- [x] **Spam (F11.04):** las cuentas de menos de 3 días pueden abrir 5 conversaciones nuevas al día.
- [x] **Dependencias (F11.09):** `.github/dependabot.yml` (npm api/worker, pub, docker, actions) y paso de CI `npm audit --omit=dev --audit-level=critical`. **Riesgo aceptado:** el API tiene 7 vulnerabilidades altas y 7 moderadas en dependencias de producción cuya corrección exige subir NestJS 10→12/BullMQ (cambio mayor); queda para una actualización dedicada.
- [ ] No hecho: **cifrado en reposo** (es de infraestructura: SSE por defecto del bucket y disco cifrado de PostgreSQL); almacenamiento del throttler en Redis para varias réplicas y límite por usuario (F11.03); rotación de `JWT_SECRET`; F11.22 transcripción.

## Revisión contra el Plan Maestro V2 (PDF, págs. 33-39, 43 y 49)
Hecha releyendo el PDF. Ojo con la numeración: en el plan **F09 = Audiochat, F10 = Notificaciones, F11 = Seguridad y moderación, F12 = Panel administrativo**; en este repo las secciones «F09 Notificaciones» y «F09 Chats» corresponden a F10 y F09 del plan. Los límites iniciales (pág. 49: 5 min publicación, 2 min respuesta, 5 min mensaje, 30 s bio, 20 publicaciones/día) coinciden con `MAX_SECONDS` y `MAX_POSTS_PER_DAY`.

**F07 Feed** — cubierto: siguiente/descubrir, cursor, autoplay/cola, escuchadas, categorías, hashtags, búsqueda de personas, bloqueos y silencios. Falta: F07.11 recomendaciones por intereses, F07.13 precarga de audios, F07.10 búsqueda por título/categoría (hoy solo personas y hashtag), «Tendencias» como sección propia (F07.09) más allá del orden de descubrir.
**F08 Interacciones** — cubierto: reacciones, respuestas de voz y a respuestas, hilos, contadores, borrar y reportar respuestas (F08.01-04, 08, 10). **Menciones, guardados y permisos para responder ya están (ver sección F08 arriba); Echo (F08.06) hecho (ver sección Echo).**
**F09 Audiochat** — cubierto: conversaciones 1 a 1, bandeja, envío/recepción, OneListen en mensajes, borrar, bloquear, reportar, contador de no oídos. **F09 completo salvo los límites asumidos de la sección «Cierre de F09» (F09.02, .05-.09, .12, .15, .16 hechos).**
**F10 Notificaciones** — cubierto: centro, seguidores, solicitudes, respuestas, reacciones, menciones, deduplicación, preferencias por familia, push general y horario de silencio, registro de dispositivos y envío FCM (sin Firebase real). **F10 completo salvo lo que depende de Firebase/APNs y del dominio (F10.01 token real; ver «Cierre de F10»).**
**F11 Seguridad y moderación** — cubierto (ver «Cierre de F11»): reportar (F11.10-13), cola con severidad y plazos (F11.14), ocultar/retirar (F11.15), advertir/suspender/baja (F11.16-17), apelaciones (F11.18), historial (F11.19), normas (F11.20, borrador), edad mínima (F11.21), límites para cuentas nuevas (F11.04), sesiones sospechosas (F11.08, en F10), auditoría (F11.07), formatos (F11.05), secretos (F11.06), dependencias (F11.09) (ver «Cierre de F11 técnico»). **Faltan:** transcripción asistida (F11.22), cifrado en reposo (infraestructura), Redis para el throttler, revisión legal de edad mínima y normas.
**Discrepancia de fondo (págs. 38-39) — corregida en 0014:** el plan dice que el acceso del personal a conversaciones privadas debe ser *autorizado, justificado y auditado*. Antes un moderador oía un mensaje denunciado sin justificar y la escucha no quedaba registrada; ahora hay justificación obligatoria y registro. Sigue sin haber una segunda persona que autorice (el plan dice «autorizada»): hoy basta ser moderador.
**F12 Panel** — cubierto en «F12 Panel administrativo» (MFA, dashboard, usuarios, publicaciones, audio/almacenamiento, flags, incidencias, auditoría, métricas). Falta F12.07 (categorías), una app `apps/admin` independiente y que la app móvil lea `/v1/config`.

## Siguiente
Revisión de F07/F08/F09 contra el plan (hace falta volver a adjuntar el PDF) y los pendientes de arriba.
