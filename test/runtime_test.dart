import 'dart:convert';
import 'dart:io';

import 'package:archive/archive.dart';
import 'package:cross_file/cross_file.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:path/path.dart' as p;
import 'package:shelf/shelf.dart';
import 'package:toolkit/data/models/installed_app.dart';
import 'package:toolkit/data/repositories/app_repository.dart';
import 'package:toolkit/data/services/local_server_service.dart';
import 'package:toolkit/data/services/storage_service.dart';
import 'package:toolkit/runtime/app_data_store.dart';
import 'package:toolkit/runtime/manifest.dart';
import 'package:toolkit/runtime/notification_service.dart';
import 'package:toolkit/runtime/runtime_host.dart';
import 'package:toolkit/runtime/settings_service.dart';
import 'package:toolkit/runtime/store_service.dart';
import 'package:toolkit/runtime/tools_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late Directory tmp;
  setUp(() async => tmp = await Directory.systemTemp.createTemp('webdeck_rt_'));
  tearDown(() async {
    if (await tmp.exists()) await tmp.delete(recursive: true);
  });

  WebDeckManifest manifest({Set<String> perms = const {}}) => WebDeckManifest(
        id: 'demo-app',
        name: 'Demo App',
        version: '1.0.0',
        permissions: perms,
      );

  InstalledApp app(WebDeckManifest m, {String? path}) => InstalledApp(
        id: m.id,
        name: m.name,
        description: '',
        version: m.version,
        repoUrl: 'store://${m.id}',
        installedPath: path ?? p.join(tmp.path, 'apps', m.id),
        entryHtml: 'index.html',
        installedAt: DateTime(2026),
        sizeBytes: 0,
        manifest: m,
      );

  RuntimeHost host() {
    Future<Directory> base() async => tmp;
    final settings = SettingsService(base);
    return RuntimeHost(
      data: AppDataStore(base),
      settings: settings,
      notifications: NotificationService(base, settings),
      tools: ToolsService(base),
      baseDir: base,
    );
  }

  group('manifest', () {
    test('parses jobs and permissions', () {
      final m = WebDeckManifest.fromJson({
        'id': 'price-tracker',
        'name': 'Price Tracker',
        'permissions': ['net', 'jobs'],
        'jobs': [
          {'id': 'check', 'every': '4h'},
        ],
      });
      expect(m.has('net'), isTrue);
      expect(m.has('tools'), isFalse);
      expect(m.jobs.single.every, const Duration(hours: 4));
      expect(WebDeckManifest.fromJson(m.toJson()).toJson(), m.toJson());
    });

    test('rejects unknown permissions and bad ids', () {
      expect(() => WebDeckManifest.fromJson({'id': 'x-y', 'name': 'X', 'permissions': ['root']}),
          throwsFormatException);
      expect(() => WebDeckManifest.fromJson({'id': '../evil', 'name': 'X'}), throwsFormatException);
    });

    test('job intervals clamp to 5 minutes', () {
      expect(JobSpec.parseInterval('1m'), const Duration(minutes: 5));
      expect(JobSpec.parseInterval('2d'), const Duration(days: 2));
      expect(() => JobSpec.parseInterval('soon'), throwsFormatException);
    });

    test('compareVersions', () {
      expect(compareVersions('1.2.10', '1.2.9'), greaterThan(0));
      expect(compareVersions('1.0', '1.0.0'), 0);
      expect(compareVersions('0.9.9', '1.0.0'), lessThan(0));
    });

    test('InstalledApp round-trips its manifest', () {
      final a = app(manifest(perms: {'net'}));
      final back = InstalledApp.fromJson(jsonDecode(jsonEncode(a.toJson())) as Map<String, dynamic>);
      expect(back.isRuntimeApp, isTrue);
      expect(back.manifest!.has('net'), isTrue);
    });
  });

  group('AppDataStore', () {
    test('CRUD, queries and persistence', () async {
      final store = AppDataStore(() async => tmp);
      final a = await store.insert('app', 'items', {'name': 'A', 'price': 10});
      await store.insert('app', 'items', {'name': 'B', 'price': 25});
      await store.insert('app', 'items', {'name': 'C', 'price': 5, 'paused': true});

      expect((await store.find('app', 'items', where: {'price': {r'$gte': 10}})).length, 2);
      expect((await store.find('app', 'items', where: {'paused': {r'$ne': true}})).length, 2);
      expect((await store.find('app', 'items', sort: '-price', limit: 1)).single['name'], 'B');
      expect((await store.find('app', 'items', where: {'name': {r'$contains': 'b'}})).single['name'], 'B');

      final updated = await store.update('app', 'items', a['_id'] as String, {'price': 8, '_id': 'hijack'});
      expect(updated!['price'], 8);
      expect(updated['_id'], a['_id']);

      expect(await store.removeWhere('app', 'items', {'price': {r'$lt': 9}}), 2);
      await store.kvSet('app', 'seen', [1, 2]);

      // A fresh instance reads everything back from disk.
      final reopened = AppDataStore(() async => tmp);
      expect((await reopened.find('app', 'items')).single['name'], 'B');
      expect(await reopened.kvGet('app', 'seen'), [1, 2]);

      await reopened.deleteAppData('app');
      expect(await AppDataStore(() async => tmp).find('app', 'items'), isEmpty);
    });

    test('rejects path-like collection names', () async {
      final store = AppDataStore(() async => tmp);
      expect(() => store.find('app', '../secrets'), throwsFormatException);
    });

    test('first-touch read racing an insert does not lose the insert', () async {
      final store = AppDataStore(() async => tmp);
      final results = await Future.wait([
        store.find('app', 'items'),
        store.insert('app', 'items', {'n': 1}),
        store.find('app', 'items'),
      ]);
      final inserted = results[1] as Map<String, dynamic>;
      expect(await store.update('app', 'items', inserted['_id'] as String, {'n': 2}), isNotNull);
      expect((await store.find('app', 'items')).single['n'], 2);
    });

    test('concurrent inserts are all kept', () async {
      final store = AppDataStore(() async => tmp);
      await Future.wait(List.generate(25, (i) => store.insert('app', 'log', {'i': i})));
      expect((await AppDataStore(() async => tmp).find('app', 'log')).length, 25);
    });
  });

  group('RuntimeHost API', () {
    test('storage is always available, other features need permissions', () async {
      final h = host();
      final m = manifest();
      final a = app(m);
      final doc = await h.call(a, m, 'db.insert', {'collection': 'x', 'doc': {'v': 1}}) as Map;
      expect(doc['_id'], isNotNull);
      expect(await h.call(a, m, 'db.find', {'collection': 'x'}), hasLength(1));

      expect(
        () => h.call(a, m, 'net.fetch', {'url': 'https://example.com'}),
        throwsA(isA<RuntimeError>().having((e) => e.code, 'code', 'permission_denied')),
      );
      expect(
        () => h.call(a, m, 'tools.run', {'tool': 'yt-dlp'}),
        throwsA(isA<RuntimeError>().having((e) => e.code, 'code', 'permission_denied')),
      );
    });

    test('net.fetch refuses local addresses', () async {
      final h = host();
      final m = manifest(perms: {'net'});
      for (final url in ['http://127.0.0.1:8080/', 'http://localhost/', 'http://169.254.169.254/latest']) {
        expect(
          () => h.call(app(m), m, 'net.fetch', {'url': url}),
          throwsA(isA<RuntimeError>().having((e) => e.code, 'code', 'forbidden')),
          reason: url,
        );
      }
      expect(RuntimeHost.isBlockedHost('[::1]'), isTrue);
      expect(RuntimeHost.isBlockedHost('example.com'), isFalse);
    });

    test('files.save stays inside the app folder', () async {
      final h = host();
      final m = manifest(perms: {'files'});
      final a = app(m);
      final saved = await h.call(a, m, 'files.save', {'name': '../../evil.txt', 'text': 'hi'}) as Map;
      final path = saved['path'] as String;
      expect(p.basename(path), 'evil.txt');
      expect(p.isWithin(tmp.path, path), isTrue);
      expect(await File(path).readAsString(), 'hi');
      final nested = await h.call(a, m, 'files.save', {'name': 'x.txt', 'text': '1', 'subdir': '../../a/../b/c'}) as Map;
      expect(p.isWithin(tmp.path, nested['path'] as String), isTrue);
      expect(nested['path'], endsWith(p.join('b', 'c', 'x.txt')));
      final second = await h.call(a, m, 'files.save', {'name': 'evil.txt', 'text': 'again'}) as Map;
      expect(second['name'], 'evil (2).txt');

      expect(
        () => h.call(a, m, 'files.reveal', {'path': '/etc/hosts'}),
        throwsA(isA<RuntimeError>().having((e) => e.code, 'code', 'forbidden')),
      );
    });

    test('handler blocks cross-origin requests and serves the SDK', () async {
      final h = host();
      final m = manifest();
      final handler = h.handlerFor(app(m), m);
      Request req(String path, {String method = 'GET', Map<String, String>? headers, String? body}) =>
          Request(method, Uri.parse('http://127.0.0.1:15123/$path'), headers: headers, body: body);

      final sdk = await handler(req('__webdeck/sdk.js'));
      expect(sdk.statusCode, 200);
      expect(await sdk.readAsString(), contains('window.webdeck'));

      // Shared libraries, including the OCR engine and its gzipped language data.
      final ocr = await handler(req('__webdeck/vendor/tesseract/worker.min.js'));
      expect(ocr.statusCode, 200);
      expect(ocr.headers['content-type'], startsWith('application/javascript'));
      final lang = await handler(req('__webdeck/vendor/tesseract/eng.traineddata.gz'));
      expect(lang.statusCode, 200);
      expect(lang.headers['content-type'], 'application/octet-stream');
      final bytes = await lang.read().expand((c) => c).take(2).toList();
      expect(bytes, [0x1f, 0x8b]);
      expect((await handler(req('__webdeck/vendor/../pubspec.yaml'))).statusCode, isNot(200));
      expect((await handler(req('__webdeck/vendor/other/x.js'))).statusCode, isNot(200));

      // Media proxy: needs "net", only for the app's own page, no local addresses.
      final remote = Uri.encodeQueryComponent('https://example.com/live.m3u8');
      expect((await handler(req('__webdeck/proxy?url=$remote'))).statusCode, 403);
      final netM = manifest(perms: {'net'});
      final netHandler = h.handlerFor(app(netM), netM);
      expect((await netHandler(req('__webdeck/proxy?url=$remote', headers: {'sec-fetch-site': 'cross-site'}))).statusCode, 403);
      expect((await netHandler(req('__webdeck/proxy?url=${Uri.encodeQueryComponent('http://127.0.0.1:22/')}'))).statusCode, 403);
      expect((await netHandler(req('__webdeck/proxy?url=${Uri.encodeQueryComponent('file:///etc/passwd')}'))).statusCode, 400);
      expect((await netHandler(req('__webdeck/proxy?url=$remote', headers: {'origin': 'https://evil.example'}))).statusCode, 403);

      final body = jsonEncode({'method': 'app.info'});
      final evil = await handler(req('__webdeck/api',
          method: 'POST', body: body, headers: {'origin': 'https://evil.example', 'x-webdeck': '1'}));
      expect(evil.statusCode, 403);

      final noHeader = await handler(req('__webdeck/api', method: 'POST', body: body));
      expect(noHeader.statusCode, 403);

      final ok = await handler(req('__webdeck/api',
          method: 'POST', body: body, headers: {'origin': 'http://127.0.0.1:15123', 'x-webdeck': '1'}));
      expect(ok.statusCode, 200);
      expect(jsonDecode(await ok.readAsString())['result']['id'], 'demo-app');
    });
  });

  group('runtime additions', () {
    test('localnet permission unlocks loopback fetches', () async {
      final h = host();
      final plain = manifest(perms: {'net'});
      expect(
        () => h.call(app(plain), plain, 'net.fetch', {'url': 'http://127.0.0.1:9/'}),
        throwsA(isA<RuntimeError>().having((e) => e.code, 'code', 'forbidden')),
      );
      final local = manifest(perms: {'net', 'localnet'});
      // Gets past the permission check (flutter_test's mock HTTP client then answers 400).
      try {
        final r = await h.call(app(local), local, 'net.fetch', {'url': 'http://127.0.0.1:9/', 'timeout': 2});
        expect(r, isA<Map>());
      } on RuntimeError catch (e) {
        expect(e.code, isNot('forbidden'));
      }
    });

    test('shell.run needs the shell permission and runs commands', () async {
      final h = host();
      final m = manifest();
      expect(
        () => h.call(app(m), m, 'shell.run', {'command': 'echo hi'}),
        throwsA(isA<RuntimeError>().having((e) => e.code, 'code', 'permission_denied')),
      );
      final sh = manifest(perms: {'shell'});
      final task = await h.call(app(sh), sh, 'shell.run', {'command': 'echo webdeck-ok', 'cwd': tmp.path}) as Map;
      Map result = task;
      for (var i = 0; i < 50 && result['status'] == 'running'; i++) {
        await Future.delayed(const Duration(milliseconds: 100));
        result = await h.call(app(sh), sh, 'tasks.get', {'id': task['id']}) as Map;
      }
      expect(result['status'], 'done');
      expect((result['lines'] as List).join('\n'), contains('webdeck-ok'));
    }, skip: Platform.isWindows);

    test('python needs the shell permission, runs app scripts and inline code', () async {
      final h = host();
      final m = manifest();
      for (final method in ['python.run', 'python.pip', 'python.status']) {
        expect(
          () => h.call(app(m), m, method, {'code': 'print(1)', 'args': ['list']}),
          throwsA(isA<RuntimeError>().having((e) => e.code, 'code', 'permission_denied')),
        );
      }
      final sh = manifest(perms: {'shell'});
      final a = app(sh);
      final status = await h.call(a, sh, 'python.status', {}) as Map;
      if (status['installed'] != true) return; // no Python on this machine
      await Directory(a.installedPath).create(recursive: true);
      await File('${a.installedPath}/hello.py').writeAsString('import sys\nprint("hello", *sys.argv[1:])\n');
      Future<Map> finish(Map task) async {
        var result = task;
        for (var i = 0; i < 100 && result['status'] == 'running'; i++) {
          await Future.delayed(const Duration(milliseconds: 100));
          result = await h.call(a, sh, 'tasks.get', {'id': task['id']}) as Map;
        }
        return result;
      }

      final script = await finish(await h.call(a, sh, 'python.run',
          {'script': 'hello.py', 'args': ['two words'], 'cwd': tmp.path}) as Map);
      expect(script['status'], 'done');
      expect((script['lines'] as List).join('\n'), contains('hello two words'));
      final inline = await finish(await h.call(a, sh, 'python.run', {'code': 'print(6 * 7)', 'cwd': tmp.path}) as Map);
      expect((inline['lines'] as List).join('\n'), contains('42'));
      expect(
        () => h.call(a, sh, 'python.run', {'script': 'missing.py'}),
        throwsA(isA<RuntimeError>().having((e) => e.code, 'code', 'not_found')),
      );
    }, skip: Platform.isWindows);

    test('auth secrets need a biometric check and stay per app', () async {
      final h = host();
      final m = manifest();
      final a = app(m);
      expect(await h.call(a, m, 'auth.status', {}), {'biometric': false});
      await expectLater(
        () => h.call(a, m, 'auth.setSecret', {'key': 'k', 'value': 'v'}),
        throwsA(isA<RuntimeError>().having((e) => e.code, 'code', 'unsupported')),
      );
      var allow = false;
      h.biometricAvailable = () async => true;
      h.biometricVerify = (_) async => allow;
      await expectLater(
        () => h.call(a, m, 'auth.setSecret', {'key': 'k', 'value': 'v'}),
        throwsA(isA<RuntimeError>().having((e) => e.code, 'code', 'cancelled')),
      );
      allow = true;
      await h.call(a, m, 'auth.setSecret', {'key': 'k', 'value': 'v'});
      expect(await h.call(a, m, 'auth.hasSecret', {'key': 'k'}), isTrue);
      expect(await h.call(a, m, 'auth.getSecret', {'key': 'k'}), 'v');
      allow = false;
      await expectLater(
        () => h.call(a, m, 'auth.getSecret', {'key': 'k'}),
        throwsA(isA<RuntimeError>().having((e) => e.code, 'code', 'cancelled')),
      );
      await h.call(a, m, 'auth.setSecret', {'key': 'k', 'value': null});
      expect(await h.call(a, m, 'auth.hasSecret', {'key': 'k'}), isFalse);
    });

    test('files.url only serves the app folder and remembered picks', () async {
      final h = host();
      final m = manifest(perms: {'files'});
      final a = app(m);
      final outside = File(p.join(tmp.path, 'outside.txt'))..writeAsStringSync('x');
      await expectLater(
        () => h.call(a, m, 'files.url', {'path': outside.path}),
        throwsA(isA<RuntimeError>().having((e) => e.code, 'code', 'forbidden')),
      );
      h.pickFiles = ({required type, allowedExtensions}) async => [_FakeFile(outside.path)];
      await h.call(a, m, 'files.pick', {'remember': true});
      // A fresh host (simulating a restart) still honours the remembered grant.
      final h2 = host();
      final info = await h2.call(a, m, 'files.url', {'path': outside.path}) as Map;
      expect(info['url'], startsWith('/__webdeck/picked/'));
    });

    test('net.download refuses local hosts', () async {
      final h = host();
      final m = manifest(perms: {'net', 'files'});
      expect(
        () => h.call(app(m), m, 'net.download', {'url': 'http://localhost/x.zip'}),
        throwsA(isA<RuntimeError>().having((e) => e.code, 'code', 'forbidden')),
      );
    });

    test('install-time resources unpack with strip + include filters', () {
      final archive = Archive()
        ..addFile(ArchiveFile.bytes('package/ruffle.js', utf8.encode('js')))
        ..addFile(ArchiveFile.bytes('package/abc123.wasm', [0, 97, 115, 109]))
        ..addFile(ArchiveFile.bytes('package/ruffle.js.map', utf8.encode('map')))
        ..addFile(ArchiveFile.bytes('package/../evil.js', utf8.encode('x')));
      final tgz = Uint8List.fromList(GZipEncoder().encode(TarEncoder().encode(archive)));
      const r = AppResource(
        url: 'https://example.com/ruffle.tgz',
        target: 'ruffle',
        strip: 'package/',
        include: r'^package/(ruffle\.js|[0-9a-f]+\.wasm)$',
      );
      final files = StoreService.unpackResource(r, tgz);
      expect(files.keys.toSet(), {'ruffle/ruffle.js', 'ruffle/abc123.wasm'});
      expect(() => AppResource.fromJson({'url': 'http://x/y.zip', 'target': 'a'}), throwsFormatException);
      expect(() => AppResource.fromJson({'url': 'https://x/y.zip', 'target': '../a'}), throwsFormatException);
    });
  });

  group('tools', () {
    test('blocks options that execute arbitrary programs', () {
      expect(() => ToolsService.validateArgs('yt-dlp', ['--exec', 'rm -rf ~']), throwsArgumentError);
      expect(() => ToolsService.validateArgs('yt-dlp', ['--exec=echo']), throwsArgumentError);
      expect(() => ToolsService.validateArgs('pandoc', ['--lua-filter', 'x.lua']), throwsArgumentError);
      expect(() => ToolsService.validateArgs('libreoffice', ['-env:UserInstallation=file:///tmp']), throwsArgumentError);
      ToolsService.validateArgs('yt-dlp', ['-f', 'bv*+ba/b', '--', 'https://youtu.be/x']);
      expect(() => ToolsService.validateArgs('yt-dlp', ['--js-runtimes', 'node:/bin/sh']), throwsArgumentError);
      ToolsService.validateArgs('rclone', ['lsjson', ':ftp,host=x:/']);
      expect(() => ToolsService.validateArgs('rclone', ['serve', 'http', '/']), throwsArgumentError);
      expect(() => ToolsService.validateArgs('rclone', ['lsjson', '--password-command', 'sh']), throwsArgumentError);
    });
  });

  group('SDK injection', () {
    test('adds the SDK as the first script in <head>', () {
      final html = LocalServerService.injectSdk('<html><HEAD lang="x"><title>t</title></head></html>');
      expect(html, '<html><HEAD lang="x"><script src="/__webdeck/sdk.js"></script><title>t</title></head></html>');
      expect(LocalServerService.injectSdk(html), html);
    });
  });

  group('store', () {
    test('every bundled app has a valid manifest and entry page', () async {
      final catalog = jsonDecode(await rootBundle.loadString('assets/store/catalog.json')) as Map<String, dynamic>;
      final assets = await AssetManifest.loadFromAssetBundle(rootBundle);
      final keys = assets.listAssets().toSet();
      for (final id in (catalog['apps'] as List).cast<String>()) {
        final m = WebDeckManifest.fromJson(
          jsonDecode(await rootBundle.loadString('assets/store/$id/webdeck.json')) as Map<String, dynamic>,
        );
        expect(m.id, id);
        expect(keys, contains('assets/store/$id/${m.entry}'));
        for (final j in m.jobs) {
          expect(m.has(RuntimePermission.jobs), isTrue, reason: '$id declares jobs without the jobs permission');
          expect(keys, contains('assets/store/$id/${j.entry}'));
        }
      }
    });

    test('unpackZip strips a single root folder', () {
      final archive = Archive()
        ..addFile(ArchiveFile.bytes('my-app/webdeck.json', utf8.encode('{}')))
        ..addFile(ArchiveFile.bytes('my-app/index.html', utf8.encode('<p>')))
        ..addFile(ArchiveFile.bytes('__MACOSX/junk', [1]));
      final files = StoreService.unpackZip(Uint8List.fromList(ZipEncoder().encode(archive)));
      expect(files.keys.toSet(), {'webdeck.json', 'index.html'});
    });
  });

  group('end to end', () {
    test('install a runtime bundle, serve it, and call the API over HTTP', () async {
      final storage = StorageService(customBaseDir: tmp);
      final server = LocalServerService()..runtimeHost = host();
      final repo = AppRepository(storageService: storage, serverService: server)
        ..dataStore = AppDataStore(() async => tmp);

      final installed = await repo.installRuntimeBundle(files: {
        'webdeck.json': utf8.encode(jsonEncode({'id': 'e2e-app', 'name': 'E2E', 'version': '1.2.0'})),
        'index.html': utf8.encode('<!doctype html><html><head><title>x</title></head><body>hi</body></html>'),
      });
      expect(installed.isRuntimeApp, isTrue);
      expect((await repo.getInstalledApps()).single.manifest!.version, '1.2.0');
      expect(await repo.resolveBackendRequirement(installed), isNull);

      final instance = await repo.launchApp(installed);
      // flutter_test replaces HttpClient with a mock that always answers 400.
      final previousOverrides = HttpOverrides.current;
      HttpOverrides.global = null;
      final client = HttpClient();
      HttpOverrides.global = previousOverrides;
      try {
        final pageReq = await client.getUrl(Uri.parse(instance.launchUrl));
        final page = await (await pageReq.close()).transform(utf8.decoder).join();
        expect(page, contains('<script src="/__webdeck/sdk.js"></script>'));

        Future<Map<String, dynamic>> api(String method, Map<String, dynamic> params) async {
          final r = await client.postUrl(Uri.parse('${instance.launchUrl}__webdeck/api'));
          r.headers
            ..set('content-type', 'application/json')
            ..set('x-webdeck', '1')
            ..set('origin', 'http://127.0.0.1:${instance.port}');
          r.write(jsonEncode({'method': method, 'params': params}));
          return jsonDecode(await (await r.close()).transform(utf8.decoder).join()) as Map<String, dynamic>;
        }

        expect((await api('db.insert', {'collection': 'notes', 'doc': {'t': 'hello'}}))['ok'], isTrue);
        final found = await api('db.find', {'collection': 'notes'});
        expect((found['result'] as List).single['t'], 'hello');
        final denied = await api('notify', {'title': 'x'});
        expect(denied['code'], 'permission_denied');
      } finally {
        client.close(force: true);
        await server.stopAll();
      }

      await repo.uninstallApp('e2e-app');
      expect(await repo.getInstalledApps(), isEmpty);
      expect(await Directory(p.join(tmp.path, 'appdata', 'e2e-app')).exists(), isFalse);
    });

    test('a sideloaded repo with webdeck.json runs on the runtime, not its Node server', () async {
      // Shaped like a GitHub source zip: one wrapping folder, a server.js, a 0-byte favicon.
      final src = Directory(p.join(tmp.path, 'src', 'Clip-main'));
      Future<void> write(String rel, String text) async {
        final f = File(p.join(src.path, rel));
        await f.parent.create(recursive: true);
        await f.writeAsString(text);
      }

      await write('server.js', "app.listen(3000); fetch('http://localhost:3000/api/status');");
      await write('package.json', '{"name":"clip"}');
      await write('public/index.html', '<html><head></head><body></body></html>');
      await write('public/favicon.ico', '');
      await write('webdeck.json', jsonEncode({
        'id': 'clip',
        'name': 'Clip',
        'version': '1.1.0',
        'icon': 'video',
        'entry': 'public/index.html',
        'permissions': ['tools', 'files'],
        'requires': ['yt-dlp'],
      }));

      final storage = StorageService(customBaseDir: tmp);
      final ensured = <String>[];
      final repo = AppRepository(storageService: storage)
        ..onRuntimeAppInstalled = (m) async => ensured.add(m.id);
      final app = await repo.installFromLocalDirectory(sourceDir: src.parent);

      expect(app.isRuntimeApp, isTrue);
      expect(app.name, 'Clip');
      expect(app.backendRequirement, isNull);
      expect(app.entryHtml, p.join('Clip-main', 'public', 'index.html'));
      expect(File(p.join(app.installedPath, app.entryHtml)).existsSync(), isTrue);
      expect(app.localIconPath, endsWith('.webdeck-icon.png'));
      expect(File(app.localIconPath!).lengthSync(), greaterThan(100));
      expect(ensured, ['clip']);
      expect(await repo.resolveBackendRequirement(app), isNull);
    });

    test('uploads that are not extensions are refused and leave installed apps alone', () async {
      final repo = AppRepository(storageService: StorageService(customBaseDir: tmp));

      // A plain website (no webdeck.json) is refused.
      final plain = Directory(p.join(tmp.path, 'plain'));
      await plain.create(recursive: true);
      await File(p.join(plain.path, 'index.html')).writeAsString('<html></html>');
      await expectLater(
        repo.installFromLocalDirectory(sourceDir: plain),
        throwsA(predicate((e) => '$e'.contains('not an AIO Tool Kit extension'))),
      );

      // So is a server project such as a Flask app.
      final flask = Directory(p.join(tmp.path, 'flasky'));
      await File(p.join(flask.path, 'templates', 'index.html')).create(recursive: true);
      await File(p.join(flask.path, 'app.py')).writeAsString('from flask import Flask\napp = Flask(__name__)\n');
      await expectLater(repo.installFromLocalDirectory(sourceDir: flask), throwsException);

      expect(await repo.getInstalledApps(), isEmpty);
      final appsDir = await StorageService(customBaseDir: tmp).getAppsDirectory();
      expect(appsDir.listSync().where((e) => p.basename(e.path).startsWith('.check_')), isEmpty);

      // An installed extension survives a refused upload under the same name.
      final ext = Directory(p.join(tmp.path, 'tool'));
      await ext.create(recursive: true);
      await File(p.join(ext.path, 'index.html')).writeAsString('<html></html>');
      await File(p.join(ext.path, 'webdeck.json')).writeAsString(jsonEncode({
        'id': 'tool', 'name': 'Tool', 'version': '1.0.0', 'entry': 'index.html',
      }));
      final installed = await repo.installFromLocalDirectory(sourceDir: ext);
      expect(installed.isRuntimeApp, isTrue);

      await File(p.join(ext.path, 'webdeck.json')).delete();
      await expectLater(repo.installFromLocalDirectory(sourceDir: ext), throwsException);
      expect(File(p.join(installed.installedPath, 'webdeck.json')).existsSync(), isTrue);
      expect((await repo.getInstalledApps()).single.name, 'Tool');
    });
  });
}

/// Minimal picked-file stand-in for tests.
final class _FakeFile extends PlatformFile {
  final String _path;
  _FakeFile(this._path);
  @override
  String get name => p.basename(_path);
  @override
  Uri get uri => Uri.file(_path);
  @override
  XFile get xFile => XFile(_path);
  @override
  int? lengthSync() => File(_path).lengthSync();
  @override
  Future<int?> length() async => File(_path).length();
  @override
  Future<Uint8List> readAsBytes() => File(_path).readAsBytes();
  @override
  Stream<Uint8List> readAsByteStream() => File(_path).openRead().map(Uint8List.fromList);
}
