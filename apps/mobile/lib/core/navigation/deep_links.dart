/// Enlaces profundos (F10.11): convierte un enlace recibido (de un push o de un `https://voist.app/...`)
/// en una ruta de la app, o `null` si no es algo que la app deba abrir. Solo se aceptan rutas conocidas
/// con identificadores bien formados: un enlace manipulado nunca llega a una pantalla inesperada, y las
/// pantallas de destino comprueban los permisos por su cuenta (un contenido privado se ve «no disponible»).
class DeepLinks {
  const DeepLinks._();

  /// Dominios que se aceptan además de rutas relativas (`/p/...`).
  static const hosts = {'voist.app', 'www.voist.app'};

  static final _id = RegExp(r'^[0-9a-fA-F-]{36}$');
  static final _user = RegExp(r'^[A-Za-z0-9_.-]{1,64}$');

  static String? resolve(String? raw) {
    if (raw == null || raw.isEmpty || raw.length > 300) return null;
    final uri = Uri.tryParse(raw.trim());
    if (uri == null) return null;
    String path;
    if (uri.hasScheme) {
      if (uri.scheme == 'voist') {
        path = '/${uri.host}${uri.path}'; // voist://p/<id>
      } else if ((uri.scheme == 'https' || uri.scheme == 'http') &&
          hosts.contains(uri.host)) {
        path = uri.path;
      } else {
        return null;
      }
    } else if (raw.startsWith('/') && !raw.startsWith('//')) {
      path = uri.path;
    } else {
      return null;
    }
    final s = path.split('/').where((x) => x.isNotEmpty).toList();
    if (s.isEmpty || s.length > 3) return null;
    switch (s[0]) {
      case 'p': // /p/<id> o /p/<id>/replies
        if (s.length >= 2 &&
            _id.hasMatch(s[1]) &&
            (s.length == 2 || (s.length == 3 && s[2] == 'replies'))) {
          return '/p/${s[1]}/replies';
        }
      case 'replies':
        if (s.length == 2 && _id.hasMatch(s[1])) return '/replies/${s[1]}';
      case 'u':
        if (s.length == 2 && _user.hasMatch(s[1])) return '/u/${s[1]}';
      case 'chats':
        if (s.length == 1) return '/chats';
        if (s.length == 2 && _id.hasMatch(s[1])) return '/chats/${s[1]}';
      case 'notifications':
        if (s.length == 1) return '/notifications';
      case 'sanctions':
        if (s.length == 1) return '/sanctions';
    }
    return null;
  }
}
