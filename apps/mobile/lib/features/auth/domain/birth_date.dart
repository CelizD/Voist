/// Fecha de nacimiento escrita como `DD/MM/AAAA` (F11.21). La API vuelve a comprobarla y es quien decide:
/// aquí solo se evita un viaje a la red por una fecha imposible o por no llegar a la edad mínima.
const minAge = 13;

/// `null` si es válida y alcanza [minAge]; si no, el mensaje para la persona.
String? validateBirthDate(String? text, {DateTime? now}) {
  final d = parseBirthDate(text);
  if (d == null) return 'Escribe tu fecha como DD/MM/AAAA';
  final today = now ?? DateTime.now();
  if (d.isAfter(today) || today.year - d.year > 120) {
    return 'Fecha de nacimiento no válida';
  }
  if (ageOn(d, today) < minAge) {
    return 'Necesitas tener al menos $minAge años para usar voist';
  }
  return null;
}

/// La fecha, o `null` si el texto no es una fecha real.
DateTime? parseBirthDate(String? text) {
  final m =
      RegExp(r'^\s*(\d{1,2})/(\d{1,2})/(\d{4})\s*$').firstMatch(text ?? '');
  if (m == null) return null;
  final day = int.parse(m[1]!),
      month = int.parse(m[2]!),
      year = int.parse(m[3]!);
  final d = DateTime(year, month, day);
  // DateTime normaliza el 31/02 al 3/03: se descarta si cambió.
  return d.year == year && d.month == month && d.day == day ? d : null;
}

int ageOn(DateTime birth, DateTime now) {
  var age = now.year - birth.year;
  if (now.month < birth.month ||
      (now.month == birth.month && now.day < birth.day)) {
    age--;
  }
  return age;
}

/// `YYYY-MM-DD`, lo que espera la API.
String birthDateToApi(DateTime d) =>
    '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
