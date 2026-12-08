import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart' show sha256;
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:toolkit/runtime/suwayomi_service.dart';

/// Installs Suwayomi from a fake GitHub release (a tiny tarball with the real layout),
/// then starts and stops it with a stand-in process. Nothing real is downloaded or run.
void main() {
  late Directory base;
  late List<int> tarball;
  setUp(() async {
    base = await Directory.systemTemp.createTemp('suwa');
    final src = Directory('${base.path}/src/Suwayomi-Server-v9.9.9-macOS-arm64');
    await Directory('${src.path}/jre/bin').create(recursive: true);
    await Directory('${src.path}/bin').create(recursive: true);
    await File('${src.path}/jre/bin/java').writeAsString('#!/bin/sh\n');
    await File('${src.path}/bin/Suwayomi-Server.jar').writeAsString('jar');
    await File('${src.path}/Suwayomi-Launcher.jar').writeAsString('launcher');
    final tgz = '${base.path}/release.tar.gz';
    final r = await Process.run('tar', ['-czf', tgz, '-C', '${base.path}/src', 'Suwayomi-Server-v9.9.9-macOS-arm64']);
    expect(r.exitCode, 0, reason: '${r.stderr}');
    tarball = await File(tgz).readAsBytes();
  });
  tearDown(() => base.delete(recursive: true));

  MockClient fakeGitHub({required String sum, required bool Function() alive, List<String>? gql}) => MockClient((req) async {
        final u = req.url.toString();
        if (u.endsWith('/releases/latest')) {
          return http.Response(
              jsonEncode({
                'tag_name': 'v9.9.9',
                'assets': [
                  {'name': 'Checksums.sha256', 'browser_download_url': 'https://dl/sums', 'size': 100},
                  {'name': 'Suwayomi-Server-v9.9.9-macOS-arm64.tar.gz', 'browser_download_url': 'https://dl/mac', 'size': tarball.length},
                  {'name': 'Suwayomi-Server-v9.9.9-windows-x64.zip', 'browser_download_url': 'https://dl/win', 'size': 1},
                  {'name': 'Suwayomi-Server-v9.9.9.jar', 'browser_download_url': 'https://dl/jar', 'size': 1},
                ],
              }),
              200);
        }
        if (u == 'https://dl/sums') return http.Response('$sum  Suwayomi-Server-v9.9.9-macOS-arm64.tar.gz\nabc  other.zip\n', 200);
        if (u == 'https://dl/mac') return http.Response.bytes(tarball, 200);
        if (u.endsWith('/api/graphql')) {
          gql?.add(req.body);
          return alive() ? http.Response('{"data":{"aboutServer":{"version":"v9.9.9"}}}', 200) : http.Response('', 503);
        }
        return http.Response('', 404);
      });

  test('picks the right release file for each computer', () {
    final names = ['Checksums.sha256', 'Suwayomi-Server-v2.4.2373-macOS-arm64.tar.gz', 'Suwayomi-Server-v2.4.2373-macOS-x64.tar.gz',
      'Suwayomi-Server-v2.4.2373-linux-x64.tar.gz', 'Suwayomi-Server-v2.4.2373-linux-assets.tar.gz', 'Suwayomi-Server-v2.4.2373-windows-x64.zip',
      'Suwayomi-Server-v2.4.2373-windows-x64.msi', 'Suwayomi-Server-v2.4.2373.jar'];
    expect(SuwayomiService.pickAsset(names, 'macOS-arm64'), 'Suwayomi-Server-v2.4.2373-macOS-arm64.tar.gz');
    expect(SuwayomiService.pickAsset(names, 'linux-x64'), 'Suwayomi-Server-v2.4.2373-linux-x64.tar.gz');
    expect(SuwayomiService.pickAsset(names, 'windows-x64'), 'Suwayomi-Server-v2.4.2373-windows-x64.zip');
    expect(SuwayomiService.pickAsset(names, 'jar'), 'Suwayomi-Server-v2.4.2373.jar');
  }, skip: !SuwayomiService.supported);

  test('refuses a download whose checksum does not match', () async {
    final s = SuwayomiService(() async => base, httpClient: fakeGitHub(sum: 'f' * 64, alive: () => false))..platformOverride = 'macOS-arm64';
    await expectLater(s.install(), throwsA(predicate((e) => '$e'.contains('checksum'))));
    expect((await s.status())['installed'], isFalse);
    expect((await s.status())['error'], contains('checksum'));
  }, skip: !SuwayomiService.supported);

  test('installs, starts on 127.0.0.1 without UI, waits until ready, stops', () async {
    var up = false;
    final gql = <String>[];
    final s = SuwayomiService(() async => base,
        httpClient: fakeGitHub(sum: sha256.convert(tarball).toString(), alive: () => up, gql: gql))
      ..platformOverride = 'macOS-arm64'
      ..probeEvery = const Duration(milliseconds: 50);
    await s.install();
    final st = await s.status();
    expect(st['installed'], isTrue);
    expect(st['version'], 'v9.9.9');
    expect(st['running'], isFalse);
    expect(File('${base.path}/tools/suwayomi.staging').existsSync(), isFalse);

    late String exe;
    late List<String> args;
    s.startProcess = (e, a, cwd) async {
      exe = e;
      args = a;
      Future<void>.delayed(const Duration(milliseconds: 300), () => up = true);
      return Process.start('sleep', ['30']);
    };
    await s.start(port: 4999);
    expect(exe, endsWith('/tools/suwayomi/app/Suwayomi-Server-v9.9.9-macOS-arm64/jre/bin/java'));
    expect(args, containsAll([
      '-Dsuwayomi.tachidesk.config.server.ip=127.0.0.1',
      '-Dsuwayomi.tachidesk.config.server.port=4999',
      '-Dsuwayomi.tachidesk.config.server.initialOpenInBrowserEnabled=false',
      '-Dsuwayomi.tachidesk.config.server.systemTrayEnabled=false',
      '-Dsuwayomi.tachidesk.config.server.webUIEnabled=false',
      '-Dsuwayomi.tachidesk.config.server.rootDir=${base.path}/tools/suwayomi-data',
    ]));
    expect(args.last, endsWith('/bin/Suwayomi-Server.jar'));
    final running = await s.status();
    expect(running['running'], isTrue);
    expect(running['managed'], isTrue);
    expect(running['url'], 'http://127.0.0.1:4999');
    await s.stop();
    expect((await s.status())['managed'], isFalse);

    // A server already answering is reused, not started twice.
    var started = 0;
    s.startProcess = (e, a, cwd) async { started++; return Process.start('sleep', ['1']); };
    await s.start(port: 4999);
    expect(started, 0);

    await s.uninstall();
    expect((await s.status())['installed'], isFalse);
  }, skip: !SuwayomiService.supported || Platform.isWindows);

  test('reports a server that quits while starting', () async {
    final s = SuwayomiService(() async => base,
        httpClient: fakeGitHub(sum: sha256.convert(tarball).toString(), alive: () => false))
      ..platformOverride = 'macOS-arm64'
      ..probeEvery = const Duration(milliseconds: 50);
    await s.install();
    s.startProcess = (e, a, cwd) => Process.start('sh', ['-c', 'echo "Address already in use" >&2; exit 3']);
    await expectLater(s.start(), throwsA(predicate((e) => '$e'.contains('exit code 3') || '$e'.contains('Address already in use'))));
  }, skip: !SuwayomiService.supported || Platform.isWindows);
}
