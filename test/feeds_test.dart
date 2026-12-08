import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:toolkit/data/services/storage_service.dart';
import 'package:toolkit/runtime/settings_service.dart';
import 'package:toolkit/ui/core/theme.dart';
import 'package:toolkit/ui/features/feeds/feeds_screen.dart';

/// Renders the Feeds page in each view and text position, at desktop and phone width,
/// and checks where the picture ends up relative to the title.
void main() {
  final shots = Platform.environment['FEEDS_SHOTS']; // optional folder for PNGs

  Future<void> pumpFeeds(WidgetTester tester, Size size, String view, String textPos) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    late Directory tmp;
    late SettingsService settings;
    await tester.runAsync(() async {
      tmp = await Directory.systemTemp.createTemp('feeds_');
      await File('${tmp.path}/feeds_cache.json').writeAsString(jsonEncode([
        for (var i = 0; i < 6; i++)
          {
            'id': 'n$i',
            'title': 'Article number $i about something interesting',
            'category': 'Tech & Dev',
            'source': 'Example',
            'summary': 'A short summary of the article that runs for a line or two.',
            'url': 'https://example.com/$i',
            'imageUrl': 'http://127.0.0.1:9/$i.jpg',
            'published': DateTime.now().toIso8601String(),
          },
      ]));
      settings = SettingsService(() async => tmp);
      await settings.load();
      await settings.setUi('feeds.view', view);
      await settings.setUi('feeds.textPos', textPos);
    });
    addTearDown(() => tmp.deleteSync(recursive: true));
    await tester.pumpWidget(MultiProvider(
      providers: [
        ChangeNotifierProvider.value(value: settings),
        Provider.value(value: StorageService(customBaseDir: tmp)),
      ],
      child: MaterialApp(theme: WebDeckTheme.darkTheme, home: const RepaintBoundary(child: FeedsScreen())),
    ));
    // The cache is read with real file I/O; let it finish and rebuild.
    for (var i = 0; i < 10 && find.byWidgetPredicate((w) => w.runtimeType.toString() == '_FeedMedia').evaluate().isEmpty; i++) {
      await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 100)));
      await tester.pump(const Duration(milliseconds: 100));
    }
  }

  Future<void> shot(WidgetTester tester, String name) async {
    if (shots == null) return;
    final boundary = tester.renderObject<RenderRepaintBoundary>(find.byType(RepaintBoundary).first);
    await tester.runAsync(() async {
      final img = await boundary.toImage();
      final png = await img.toByteData(format: ui.ImageByteFormat.png);
      await File('$shots/feeds-$name.png').writeAsBytes(png!.buffer.asUint8List());
    });
  }

  /// 'left' = picture left of the title, 'right', 'above', or 'none'.
  String mediaSide(WidgetTester tester) {
    final title = find.text('Article number 0 about something interesting');
    final media = find.byWidgetPredicate((w) => w.runtimeType.toString() == '_FeedMedia');
    if (title.evaluate().isEmpty || media.evaluate().isEmpty) return 'none';
    final t = tester.getRect(title.first), m = tester.getRect(media.first);
    if (m.bottom <= t.top + 1) return 'above';
    return m.center.dx < t.center.dx ? 'left' : 'right';
  }

  const desktop = Size(1280, 900), phone = Size(390, 844);
  final cases = <(String, String, Size, String)>[
    ('full', 'auto', desktop, 'left'), // wide screen: picture left, text right
    ('full', 'auto', phone, 'above'), // narrow: text below
    ('full', 'left', desktop, 'right'), // text left → picture right
    ('full', 'bottom', desktop, 'above'),
    ('grid', 'auto', desktop, 'above'),
    ('grid', 'right', desktop, 'left'),
    ('grid', 'auto', phone, 'above'),
    ('list', 'auto', desktop, 'left'),
    ('list', 'left', phone, 'right'),
  ];
  for (final (view, pos, size, want) in cases) {
    testWidgets('$view view, text $pos, ${size.width.toInt()}px → picture $want', (tester) async {
      await pumpFeeds(tester, size, view, pos);
      expect(tester.takeException(), isNull);
      expect(mediaSide(tester), want);
      await shot(tester, '$view-$pos-${size.width.toInt()}');
    });
  }

  testWidgets('grid shows several columns on a wide screen', (tester) async {
    await pumpFeeds(tester, desktop, 'grid', 'auto');
    final a = tester.getRect(find.text('Article number 0 about something interesting'));
    final b = tester.getRect(find.text('Article number 1 about something interesting'));
    expect((a.top - b.top).abs(), lessThan(1), reason: 'items 0 and 1 share a row');
    expect(b.left, greaterThan(a.right));
  });
}
