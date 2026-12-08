import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:toolkit/runtime/manifest.dart';
import 'package:toolkit/runtime/upstream_service.dart';
import 'package:toolkit/ui/features/store/store_screen.dart';

WebDeckManifest app(String id, Map<String, dynamic>? upstream) => WebDeckManifest.fromJson({
      'id': id,
      'name': id.toUpperCase(),
      'upstream': ?upstream,
    });

void main() {
  late Directory dir;
  setUp(() async => dir = await Directory.systemTemp.createTemp('upstream'));
  tearDown(() async => dir.delete(recursive: true));

  test('manifest parses upstream and drops malformed repos', () {
    final m = app('music', {'repo': 'jeffvli/feishin', 'license': 'GPL-3.0', 'baseline': 'v1.17.0'});
    expect(m.upstream!.repo, 'jeffvli/feishin');
    expect(m.upstream!.uses, 'features');
    expect(m.toJson()['upstream']['baseline'], 'v1.17.0');
    expect(app('x1', {'repo': 'not a repo'}).upstream, isNull);
    expect(app('x2', null).upstream, isNull);
  });

  test('flags apps whose project moved on, falls back to tags, caches for a day', () async {
    final calls = <String>[];
    final client = MockClient((req) async {
      calls.add(req.url.path);
      switch (req.url.path) {
        case '/repos/a/new/releases/latest':
          return http.Response(jsonEncode({'tag_name': 'v2.0.0', 'published_at': '2026-12-01T00:00:00Z', 'html_url': 'https://github.com/a/new/releases/v2.0.0'}), 200);
        case '/repos/a/same/releases/latest':
          return http.Response(jsonEncode({'tag_name': '1.5', 'html_url': 'u'}), 200);
        case '/repos/a/tagsonly/releases/latest':
          return http.Response('{}', 404);
        case '/repos/a/tagsonly/tags':
          return http.Response(jsonEncode([{'name': 'version_400'}]), 200);
        case '/repos/a/gone/releases/latest':
          return http.Response('{}', 403);
      }
      return http.Response('{}', 404);
    });
    final up = UpstreamService(() async => dir, httpClient: client);
    await up.track([
      app('ahead', {'repo': 'a/new', 'baseline': 'v1.0.0'}),
      app('same', {'repo': 'a/same', 'baseline': 'v1.5'}),
      app('tags', {'repo': 'a/tagsonly', 'baseline': 'version_400'}),
      app('limited', {'repo': 'a/gone', 'baseline': 'v1'}),
      app('plain', null),
    ]);
    expect(await up.check(), 1);
    expect(up.forApp('ahead')!.needsManualUpdate, isTrue);
    expect(up.forApp('ahead')!.latest, 'v2.0.0');
    expect(up.forApp('same')!.behind, isFalse, reason: 'v1.5 and 1.5 are the same release');
    expect(up.forApp('tags')!.latest, 'version_400');
    expect(up.forApp('tags')!.behind, isFalse);
    expect(up.forApp('limited')!.error, contains('rate limit'));
    expect(up.forApp('plain'), isNull);
    expect(up.forTool('yt-dlp'), isNotNull);
    expect(up.manualUpdates.map((s) => s.key), ['ahead']);

    // A second service reads the cache and does not hit GitHub again within a day.
    calls.clear();
    final again = UpstreamService(() async => dir, httpClient: client);
    await again.track([app('ahead', {'repo': 'a/new', 'baseline': 'v1.0.0'})]);
    expect(again.forApp('ahead')!.latest, 'v2.0.0');
    await again.check();
    expect(calls, isEmpty);
    // …unless asked to.
    await again.check(force: true);
    expect(calls, contains('/repos/a/new/releases/latest'));

    // Moving the baseline up to the new release clears the flag.
    await again.track([app('ahead', {'repo': 'a/new', 'baseline': 'v2.0.0'})]);
    expect(again.manualUpdates, isEmpty);
  });

  testWidgets('Upstream dialog lists apps that need a manual update', (tester) async {
    final client = MockClient((req) async => req.url.path.contains('a/new')
        ? http.Response(jsonEncode({'tag_name': 'v2.0.0', 'html_url': 'https://github.com/a/new/releases/v2.0.0'}), 200)
        : http.Response(jsonEncode({'tag_name': 'v1.0.0', 'html_url': 'u'}), 200));
    final up = UpstreamService(() async => dir, httpClient: client);
    await tester.runAsync(() async {
      await up.track([app('ahead', {'repo': 'a/new', 'baseline': 'v1.0.0'}), app('fine', {'repo': 'a/old', 'baseline': 'v1.0.0'})]);
      await up.check();
    });
    await tester.pumpWidget(ChangeNotifierProvider.value(
      value: up,
      child: MaterialApp(home: Builder(builder: (c) => TextButton(onPressed: () => showUpstreamDialog(c), child: const Text('open')))),
    ));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Needs a manual update: AHEAD'), findsOneWidget);
    expect(find.textContaining('v2.0.0 is out · built on v1.0.0'), findsOneWidget);
    expect(find.text('Up to date with v1.0.0'), findsOneWidget);
    expect(find.text('Check now'), findsOneWidget);
  });
}
