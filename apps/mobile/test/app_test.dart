import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:voist/app/app.dart';

void main() {
  testWidgets('muestra la navegación principal', (tester) async {
    await tester.pumpWidget(const ProviderScope(child: VoistApp()));
    await tester.pumpAndSettle();
    expect(find.text('Grabar'), findsWidgets);
    expect(find.text('Perfil'), findsWidgets);
  });
}
