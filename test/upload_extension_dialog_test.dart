import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:toolkit/data/repositories/app_repository.dart';
import 'package:toolkit/data/services/storage_service.dart';
import 'package:toolkit/ui/core/theme.dart';
import 'package:toolkit/ui/features/catalog/view_models/catalog_view_model.dart';
import 'package:toolkit/ui/features/catalog/views/upload_extension_dialog.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late Directory tempDir;
  late CatalogViewModel viewModel;

  setUp(() async {
    tempDir = await Directory.systemTemp.createTemp('webdeck_upload_dialog_');
    viewModel = CatalogViewModel(
      AppRepository(storageService: StorageService(customBaseDir: tempDir)),
    );
  });

  tearDown(() async {
    if (await tempDir.exists()) {
      await tempDir.delete(recursive: true);
    }
  });

  testWidgets('upload dialog offers only extension zips and folders on a phone', (
    tester,
  ) async {
    await tester.binding.setSurfaceSize(const Size(390, 844));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    await tester.pumpWidget(
      MaterialApp(
        theme: WebDeckTheme.darkTheme,
        home: Scaffold(
          body: Builder(
            builder: (context) {
              return TextButton(
                onPressed: () {
                  showDialog<void>(
                    context: context,
                    builder: (_) => UploadExtensionDialog(viewModel: viewModel),
                  );
                },
                child: const Text('open'),
              );
            },
          ),
        ),
      ),
    );

    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    expect(find.text('Upload extension'), findsOneWidget);
    expect(find.text('Pick .zip'), findsOneWidget);
    expect(find.text('Pick folder'), findsOneWidget);
    expect(find.textContaining('GitHub'), findsNothing);
    expect(find.text('Try Demo App'), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
