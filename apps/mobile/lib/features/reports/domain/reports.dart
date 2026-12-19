/// Qué se denuncia. El valor es el que espera la API.
enum ReportTarget {
  post('POST'),
  reply('REPLY'),
  message('MESSAGE'),
  user('USER');

  const ReportTarget(this.api);
  final String api;
}

/// Motivos de denuncia, con el texto que ve la persona.
enum ReportReason {
  spam('SPAM', 'Spam o publicidad'),
  harassment('HARASSMENT', 'Acoso o insultos'),
  hate('HATE', 'Odio o discriminación'),
  sexual('SEXUAL', 'Contenido sexual'),
  violence('VIOLENCE', 'Violencia o amenazas'),
  selfHarm('SELF_HARM', 'Autolesiones'),
  illegal('ILLEGAL', 'Actividad ilegal'),
  other('OTHER', 'Otro motivo');

  const ReportReason(this.api, this.label);
  final String api;
  final String label;
}

abstract class ReportsRepository {
  /// Envía la denuncia. Denunciar dos veces lo mismo no falla: se queda la primera.
  Future<void> report(ReportTarget type, String id, ReportReason reason,
      {String? details});
}
