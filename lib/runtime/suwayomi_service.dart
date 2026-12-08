import 'dart:async';
import 'dart:convert';
import 'dart:ffi' show Abi;
import 'dart:io';

import 'package:crypto/crypto.dart' show Digest, sha256;
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:path/path.dart' as p;

/// Downloads, starts and stops a private copy of Suwayomi-Server (MPL-2.0), which runs
/// Mihon/Tachiyomi extensions (such as the keiyoushi repository) for the Manga app.
///
/// Toolkit only uses the official release builds unmodified. The server listens on
/// 127.0.0.1 only, with its web UI, tray icon and browser launch turned off, and keeps
/// its data in `<Toolkit>/tools/suwayomi-data`. Desktop only.
class SuwayomiService extends ChangeNotifier {
  final Future<Directory> Function() _baseDir;
  final http.Client _http;

  /// Overridable for tests.
  @visibleForTesting
  Future<Process> Function(String exe, List<String> args, String cwd) startProcess =
      (exe, args, cwd) => Process.start(exe, args, workingDirectory: cwd);
  @visibleForTesting
  String? platformOverride; // e.g. 'macOS-arm64'
  @visibleForTesting
  Duration readyTimeout = const Duration(minutes: 3);
  @visibleForTesting
  Duration probeEvery = const Duration(seconds: 1);

  SuwayomiService(this._baseDir, {http.Client? httpClient}) : _http = httpClient ?? http.Client();

  static const repo = 'Suwayomi/Suwayomi-Server';
  static const defaultPort = 4567;
  static bool get supported => Platform.isMacOS || Platform.isWindows || Platform.isLinux;

  Process? _proc;
  int _port = defaultPort;
  String? _installMsg;
  double? _installProgress;
  Future<void>? _installing;
  Future<void>? _starting;
  String? _error;
  final List<String> _log = [];

  Future<Directory> _dir() async => Directory(p.join((await _baseDir()).path, 'tools', 'suwayomi'));
  Future<Directory> _dataDir() async => Directory(p.join((await _baseDir()).path, 'tools', 'suwayomi-data'));
  Future<File> _pidFile() async => File(p.join((await _dataDir()).path, 'toolkit.pid'));
  Future<File> _info() async => File(p.join((await _dir()).path, 'toolkit.json'));

  Future<Map<String, dynamic>?> _readInfo() async {
    final f = await _info();
    if (!await f.exists()) return null;
    try {
      return jsonDecode(await f.readAsString()) as Map<String, dynamic>;
    } catch (_) {
      return null;
    }
  }

  String get url => 'http://127.0.0.1:$_port';

  /// Whether a Suwayomi answers on the port (ours, or one left from the last session).
  Future<bool> _alive() async {
    try {
      final r = await _http
          .post(Uri.parse('$url/api/graphql'),
              headers: {'Content-Type': 'application/json'}, body: jsonEncode({'query': '{ aboutServer { version } }'}))
          .timeout(const Duration(seconds: 3));
      return r.statusCode == 200 && r.body.contains('aboutServer');
    } catch (_) {
      return false;
    }
  }

  Future<Map<String, dynamic>> status() async {
    final info = await _readInfo();
    return {
      'supported': supported,
      'installed': info != null,
      'version': info?['version'],
      'size': info?['size'],
      if (_installing != null) 'installing': {'message': _installMsg ?? 'Preparing…', 'progress': _installProgress},
      'starting': _starting != null,
      'running': _starting == null && await _alive(),
      'managed': _proc != null || await (await _pidFile()).exists(),
      'url': url,
      'error': ?_error,
      'log': _log.length > 30 ? _log.sublist(_log.length - 30) : _log,
    };
  }

  void _set(String? msg, [double? progress]) {
    _installMsg = msg;
    _installProgress = progress;
    notifyListeners();
  }

  // ---------------------------------------------------------------- install

  /// Which release file fits this computer, and whether it needs a Java already installed.
  @visibleForTesting
  String platformKey() {
    if (platformOverride != null) return platformOverride!;
    final arm = Abi.current() == Abi.macosArm64 || Abi.current() == Abi.linuxArm64 || Abi.current() == Abi.windowsArm64;
    if (Platform.isMacOS) return arm ? 'macOS-arm64' : 'macOS-x64';
    if (Platform.isWindows && !arm) return 'windows-x64';
    if (Platform.isLinux && !arm) return 'linux-x64';
    return 'jar'; // no bundle for this CPU: the plain jar on the system's Java 21+
  }

  static String? pickAsset(List<String> names, String key) {
    final want = key == 'jar'
        ? RegExp(r'^Suwayomi-Server-v[\d.]+\.jar$')
        : key.startsWith('windows')
            ? RegExp('-$key\\.zip\$')
            : RegExp('-$key\\.tar\\.gz\$');
    for (final n in names) {
      if (want.hasMatch(n)) return n;
    }
    return null;
  }

  /// Starts (or joins) the download of the latest release.
  Future<void> install() {
    if (!supported) return Future.error(UnsupportedError('Suwayomi runs on Windows, macOS and Linux only.'));
    return _installing ??= _install().catchError((Object e) {
      _error = '$e';
      throw e;
    }).whenComplete(() {
      _installing = null;
      _set(null);
    });
  }

  Future<void> _install() async {
    _error = null;
    _set('Finding the latest release…');
    final rel = await _http
        .get(Uri.parse('https://api.github.com/repos/$repo/releases/latest'), headers: {'Accept': 'application/vnd.github+json'})
        .timeout(const Duration(seconds: 30));
    if (rel.statusCode != 200) throw HttpException('GitHub answered ${rel.statusCode}');
    final j = jsonDecode(rel.body) as Map<String, dynamic>;
    final tag = j['tag_name'] as String;
    final assets = {for (final a in (j['assets'] as List).cast<Map<String, dynamic>>()) a['name'] as String: a};
    final key = platformKey();
    final name = pickAsset(assets.keys.toList(), key) ?? (throw StateError('No Suwayomi build for this computer in $tag'));
    String? java;
    if (key == 'jar') {
      java = await _systemJava();
      if (java == null) throw StateError('This computer needs Java 21 or newer for Suwayomi (no bundled build for its processor).');
    }
    // Checksums from the same release.
    String? expected;
    if (assets['Checksums.sha256'] case final c?) {
      final r = await _http.get(Uri.parse(c['browser_download_url'] as String)).timeout(const Duration(seconds: 30));
      for (final line in r.body.split('\n')) {
        final parts = line.trim().split(RegExp(r'\s+\*?'));
        if (parts.length == 2 && parts[1] == name) expected = parts[0].toLowerCase();
      }
    }

    final dir = await _dir();
    final staging = Directory('${dir.path}.staging');
    if (await staging.exists()) await staging.delete(recursive: true);
    await staging.create(recursive: true);
    try {
      final file = File(p.join(staging.path, name));
      final digest = await _download(assets[name]!['browser_download_url'] as String, file, (assets[name]!['size'] as num?)?.toInt());
      if (expected != null && digest != expected) throw StateError('The Suwayomi download failed its checksum.');
      String jar;
      if (key == 'jar') {
        jar = file.path;
      } else {
        _set('Unpacking…');
        final out = Directory(p.join(staging.path, 'app'));
        await out.create();
        // System tar unpacks both .tar.gz and (on Windows 10+) .zip, keeping permissions and links.
        final r = await Process.run('tar', ['-xf', file.path, '-C', out.path]);
        if (r.exitCode != 0) throw StateError('Could not unpack Suwayomi: ${r.stderr}');
        await file.delete();
        jar = await _find(out, (f) => p.basename(f) == 'Suwayomi-Server.jar') ??
            (throw StateError('The download has no Suwayomi-Server.jar'));
        java = await _find(out, (f) => RegExp(r'[/\\]jre[/\\]bin[/\\]java(\.exe)?$').hasMatch(f));
        java ??= await _systemJava();
        if (java == null) throw StateError('The download has no Java runtime.');
        if (!Platform.isWindows) await Process.run('chmod', ['755', java]);
      }
      final size = await _sizeOf(staging);
      String rel(String f) => p.relative(f, from: staging.path);
      final javaRel = p.isWithin(staging.path, java!) ? rel(java) : null;
      await File(p.join(staging.path, 'toolkit.json')).writeAsString(jsonEncode({
        'version': tag,
        'asset': name,
        'jar': rel(jar),
        'java': javaRel ?? java,
        'javaBundled': javaRel != null,
        'size': size,
      }));
      await stop();
      if (await dir.exists()) await dir.delete(recursive: true);
      await staging.rename(dir.path);
    } finally {
      if (await staging.exists()) await staging.delete(recursive: true);
    }
  }

  Future<String> _download(String url, File to, int? size) async {
    final res = await _http.send(http.Request('GET', Uri.parse(url)));
    if (res.statusCode != 200) throw HttpException('Download failed (${res.statusCode})');
    final total = res.contentLength ?? size;
    final sink = to.openWrite();
    final hashOut = _DigestSink();
    final hasher = sha256.startChunkedConversion(hashOut);
    var got = 0;
    var last = DateTime.now();
    try {
      await for (final chunk in res.stream) {
        sink.add(chunk);
        hasher.add(chunk);
        got += chunk.length;
        if (DateTime.now().difference(last).inMilliseconds > 200) {
          last = DateTime.now();
          final mb = (got / 1048576).toStringAsFixed(0);
          _set(total != null ? 'Downloading Suwayomi… $mb of ${(total / 1048576).toStringAsFixed(0)} MB' : 'Downloading Suwayomi… $mb MB',
              total != null && total > 0 ? got / total : null);
        }
      }
    } finally {
      await sink.close();
    }
    hasher.close();
    if (total != null && got != total) throw const HttpException('The download was cut short');
    return hashOut.value.toString();
  }

  static Future<String?> _find(Directory root, bool Function(String) test) async {
    await for (final e in root.list(recursive: true, followLinks: false)) {
      if (e is File && test(e.path)) return e.path;
    }
    return null;
  }

  static Future<int> _sizeOf(Directory d) async {
    var n = 0;
    await for (final e in d.list(recursive: true, followLinks: false)) {
      if (e is File) n += await e.length();
    }
    return n;
  }

  Future<String?> _systemJava() async {
    final exe = Platform.isWindows ? 'java.exe' : 'java';
    final home = Platform.environment['JAVA_HOME'];
    final candidates = [
      if (home != null) p.join(home, 'bin', exe),
      ...(Platform.environment['PATH'] ?? '').split(Platform.isWindows ? ';' : ':').map((d) => p.join(d, exe)),
      if (Platform.isMacOS) ...['/opt/homebrew/opt/openjdk/bin/java', '/usr/local/opt/openjdk/bin/java'],
    ];
    for (final c in candidates) {
      if (!await File(c).exists()) continue;
      try {
        final r = await Process.run(c, ['-version']);
        final m = RegExp(r'version "(\d+)').firstMatch('${r.stderr}${r.stdout}');
        if (m != null && int.parse(m.group(1)!) >= 21) return c;
      } catch (_) {}
    }
    return null;
  }

  Future<void> uninstall({bool keepData = true}) async {
    await stop();
    final d = await _dir();
    if (await d.exists()) await d.delete(recursive: true);
    if (!keepData) {
      final data = await _dataDir();
      if (await data.exists()) await data.delete(recursive: true);
    }
    notifyListeners();
  }

  // ---------------------------------------------------------------- run

  /// Starts the server (unless one already answers on [port]) and waits until it is ready.
  Future<void> start({int port = defaultPort}) {
    if (_starting != null) return _starting!;
    _port = port;
    return _starting = _start().whenComplete(() {
      _starting = null;
      notifyListeners();
    });
  }

  Future<void> _start() async {
    _error = null;
    notifyListeners();
    if (await _alive()) return;
    final info = await _readInfo();
    if (info == null) throw StateError('Suwayomi is not installed.');
    final dir = (await _dir()).path;
    final java = info['javaBundled'] == true ? p.join(dir, info['java'] as String) : info['java'] as String;
    final data = await _dataDir();
    await data.create(recursive: true);
    const c = '-Dsuwayomi.tachidesk.config.server';
    final args = [
      '-Djava.awt.headless=true',
      '$c.rootDir=${data.path}',
      '$c.ip=127.0.0.1',
      '$c.port=$_port',
      '$c.initialOpenInBrowserEnabled=false',
      '$c.systemTrayEnabled=false',
      '$c.webUIEnabled=false',
      '-jar',
      p.join(dir, info['jar'] as String),
    ];
    _log.clear();
    final proc = await startProcess(java, args, data.path);
    _proc = proc;
    await (await _pidFile()).writeAsString('${proc.pid} $_port');
    void onLine(String l) {
      _log.add(l);
      if (_log.length > 300) _log.removeRange(0, _log.length - 300);
    }

    proc.stdout.transform(utf8.decoder).transform(const LineSplitter()).listen(onLine, onError: (_) {});
    proc.stderr.transform(utf8.decoder).transform(const LineSplitter()).listen(onLine, onError: (_) {});
    var exited = false;
    unawaited(proc.exitCode.then((code) {
      exited = true;
      if (identical(_proc, proc)) _proc = null;
      if (code != 0 && code != -15 && code != 143) _error = 'Suwayomi stopped (exit code $code)';
      notifyListeners();
    }));
    final until = DateTime.now().add(readyTimeout);
    while (DateTime.now().isBefore(until)) {
      if (exited) throw StateError(_error ?? 'Suwayomi stopped while starting. ${_log.isEmpty ? '' : _log.last}');
      if (await _alive()) return;
      await Future<void>.delayed(probeEvery);
    }
    throw TimeoutException('Suwayomi did not answer within ${readyTimeout.inMinutes} minutes.');
  }

  /// Stops the server Toolkit started. A server started some other way is left alone.
  Future<void> stop() async {
    final proc = _proc;
    final pidFile = await _pidFile();
    if (proc == null) {
      // A server this Toolkit started in an earlier session (it quit without stopping it).
      if (!await pidFile.exists()) return;
      final parts = (await pidFile.readAsString()).split(' ');
      await pidFile.delete();
      final pid = int.tryParse(parts.first), port = int.tryParse(parts.length > 1 ? parts[1] : '');
      if (pid != null && port == _port && await _alive()) Process.killPid(pid);
      notifyListeners();
      return;
    }
    if (await pidFile.exists()) await pidFile.delete();
    _proc = null;
    proc.kill(ProcessSignal.sigterm);
    try {
      await proc.exitCode.timeout(const Duration(seconds: 10));
    } on TimeoutException {
      proc.kill(ProcessSignal.sigkill);
    }
    notifyListeners();
  }

  @override
  void dispose() {
    _proc?.kill();
    _proc = null;
    super.dispose();
  }
}

class _DigestSink implements Sink<Digest> {
  late Digest value;
  @override
  void add(Digest data) => value = data;
  @override
  void close() {}
}
