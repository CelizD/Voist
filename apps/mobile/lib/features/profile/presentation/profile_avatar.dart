import 'package:material_ui/material_ui.dart';

/// Foto de perfil con la inicial como respaldo (sin foto o si la imagen no carga).
class ProfileAvatar extends StatelessWidget {
  const ProfileAvatar(
      {super.key, required this.name, this.url, this.radius = 32});

  final String name;
  final String? url;
  final double radius;

  @override
  Widget build(BuildContext context) {
    final initial = CircleAvatar(
      radius: radius,
      child: Text(name.characters.first.toUpperCase(),
          style: Theme.of(context).textTheme.headlineSmall),
    );
    if (url == null) return initial;
    return ClipOval(
      child: Image.network(
        url!,
        key: const Key('avatar-image'),
        width: radius * 2,
        height: radius * 2,
        fit: BoxFit.cover,
        errorBuilder: (_, __, ___) => initial,
      ),
    );
  }
}
