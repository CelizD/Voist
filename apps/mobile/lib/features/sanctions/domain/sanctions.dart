/// Cómo se ve una sanción para la persona sancionada (F11.19).
enum SanctionType {
  warning('WARNING', 'Advertencia'),
  removal('REMOVAL', 'Contenido retirado'),
  suspension('SUSPENSION', 'Suspensión'),
  ban('BAN', 'Baja de la cuenta'),
  unknown('', 'Sanción');

  const SanctionType(this.api, this.label);
  final String api;
  final String label;

  static SanctionType of(String? v) =>
      values.firstWhere((t) => t.api == v, orElse: () => unknown);
}

class Sanction {
  const Sanction({
    required this.id,
    required this.type,
    required this.reason,
    required this.createdAt,
    required this.active,
    required this.appealable,
    this.expiresAt,
    this.revoked = false,
    this.appealStatus,
  });

  factory Sanction.fromJson(Map<String, dynamic> j) {
    final appeal = j['appeal'];
    return Sanction(
      id: j['id'] as String,
      type: SanctionType.of(j['type'] as String?),
      reason: j['reason'] as String? ?? '',
      createdAt: DateTime.parse(j['createdAt'] as String).toLocal(),
      expiresAt: j['expiresAt'] == null
          ? null
          : DateTime.parse(j['expiresAt'] as String).toLocal(),
      revoked: j['revokedAt'] != null,
      active: j['active'] as bool? ?? false,
      appealable: j['appealable'] as bool? ?? false,
      appealStatus: appeal is Map ? appeal['status'] as String? : null,
    );
  }

  final String id;
  final SanctionType type;
  final String reason;
  final DateTime createdAt;
  final DateTime? expiresAt;
  final bool revoked;
  final bool active;
  final bool appealable;

  /// `OPEN`, `UPHELD` u `OVERTURNED` si ya se apeló.
  final String? appealStatus;
}

/// Identificación de quien no puede iniciar sesión (cuenta suspendida o dada de baja).
typedef AppealCredentials = ({String identifier, String password});

abstract class SanctionsRepository {
  Future<List<Sanction>> mine();
  Future<void> appeal(String sanctionId, String message);
  Future<List<Sanction>> withCredentials(AppealCredentials c);
  Future<void> appealWithCredentials(
      AppealCredentials c, String sanctionId, String message);
}
