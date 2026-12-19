import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

/// Tamaño máximo de la foto (el servidor lo vuelve a validar).
const int avatarMaxBytes = 2 * 1024 * 1024;

/// Foto elegida: archivo ya reducido y su tipo.
class PickedAvatar {
  const PickedAvatar(this.file, this.contentType, this.sizeBytes);

  final File file;
  final String contentType;
  final int sizeBytes;
}

/// Tipo MIME según la extensión (el servidor comprueba además los bytes reales).
String imageContentType(String path) {
  final p = path.toLowerCase();
  if (p.endsWith('.png')) return 'image/png';
  if (p.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

abstract class AvatarPicker {
  /// Abre la galería; `null` si la persona cancela.
  Future<PickedAvatar?> pick();
}

/// La reducción (512 px, calidad 85) se hace en el dispositivo: la foto pesa decenas de KB.
class ImagePickerAvatarPicker implements AvatarPicker {
  final ImagePicker _picker = ImagePicker();

  @override
  Future<PickedAvatar?> pick() async {
    final x = await _picker.pickImage(
        source: ImageSource.gallery,
        maxWidth: 512,
        maxHeight: 512,
        imageQuality: 85);
    if (x == null) return null;
    return PickedAvatar(
        File(x.path), imageContentType(x.path), await x.length());
  }
}

final avatarPickerProvider =
    Provider<AvatarPicker>((ref) => ImagePickerAvatarPicker());
