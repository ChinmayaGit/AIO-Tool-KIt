import 'dart:async';
import 'dart:convert';
import 'dart:ffi' show Abi;
import 'dart:math' show min;
import 'dart:io' hide BytesBuilder;
import 'dart:typed_data';

import 'package:archive/archive.dart';
import 'package:crypto/crypto.dart' show sha256;
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:path/path.dart' as p;

import 'embedded_runtime.dart';
import 'keep_alive.dart';

/// A helper program Toolkit can locate or install for apps.
/// Desktop: downloaded or found on the system. Android: bundled in the APK (Python, yt-dlp, FFmpeg).
class ToolSpec {
  final String id;
  final String name;
  final String description;
  final List<String> binaries;
  final bool installable;
  final String homepage;

  const ToolSpec({
    required this.id,
    required this.name,
    required this.description,
    required this.binaries,
    required this.homepage,
    this.installable = true,
  });

  String get primaryBinary => binaries.first;
}

class ToolStatus {
  final ToolSpec spec;
  final String? path;
  final String? source; // 'managed' | 'system'
  final String? version;

  const ToolStatus(this.spec, {this.path, this.source, this.version});

  bool get installed => path != null;

  Map<String, dynamic> toJson() => {
        'id': spec.id,
        'name': spec.name,
        'installed': installed,
        'source': source,
        'version': version,
        'installable': spec.installable,
      };
}

enum ToolTaskStatus { running, done, failed, cancelled }

class ToolTask {
  final String id;
  final String appId;
  final String appName;
  final String tool;
  final List<String> args;
  final String cwd;
  final DateTime startedAt;
  final List<String> lines = [];
  int droppedLines = 0;
  ToolTaskStatus status = ToolTaskStatus.running;
  int? exitCode;
  DateTime? endedAt;
  String? error;
  List<String> outputFiles = const [];
  Process? _process;

  ToolTask({
    required this.id,
    required this.appId,
    required this.appName,
    required this.tool,
    required this.args,
    required this.cwd,
  }) : startedAt = DateTime.now();

  static const maxLines = 1500;

  /// Total lines ever produced, used as a cursor by the SDK's polling.
  int get lineCount => droppedLines + lines.length;

  String get lastLine => lines.isEmpty ? '' : lines.last;

  Map<String, dynamic> toJson({int since = 0}) {
    final start = (since - droppedLines).clamp(0, lines.length);
    return {
      'id': id,
      'tool': tool,
      'status': status.name,
      'exitCode': exitCode,
      'error': error,
      'cwd': cwd,
      'lines': lines.sublist(start),
      'cursor': lineCount,
      'outputFiles': outputFiles,
      'startedAt': startedAt.toIso8601String(),
      'endedAt': endedAt?.toIso8601String(),
    };
  }
}

class ToolInstallState {
  final double? progress;
  final String message;
  const ToolInstallState(this.message, [this.progress]);
}

/// Finds, installs and runs helper binaries on behalf of runtime apps.
class ToolsService extends ChangeNotifier {
  final Future<Directory> Function() _baseDir;
  final http.Client _http;

  ToolsService(this._baseDir, {http.Client? httpClient}) : _http = httpClient ?? http.Client();

  /// Called with files a finished task created (Android registers them with the media scanner).
  Future<void> Function(List<String> paths)? onOutputFiles;

  static const specs = <ToolSpec>[
    ToolSpec(
      id: 'yt-dlp',
      name: 'yt-dlp',
      description: 'Downloads video and audio from YouTube and 1,000+ other sites.',
      binaries: ['yt-dlp'],
      homepage: 'https://github.com/yt-dlp/yt-dlp',
    ),
    ToolSpec(
      id: 'ffmpeg',
      name: 'FFmpeg',
      description: 'Merges, converts and extracts audio/video streams.',
      binaries: ['ffmpeg', 'ffprobe'],
      homepage: 'https://ffmpeg.org',
    ),
    ToolSpec(
      id: 'python',
      name: 'Python 3',
      description: 'Runs Python scripts, with pip for installing pure-Python packages.',
      binaries: ['python3'],
      homepage: 'https://www.python.org',
    ),
    ToolSpec(
      id: 'pandoc',
      name: 'Pandoc',
      description: 'Converts between Markdown, Word, HTML, ODT, EPUB, RTF and more.',
      binaries: ['pandoc'],
      homepage: 'https://pandoc.org',
    ),
    ToolSpec(
      id: 'rclone',
      name: 'rclone',
      description: 'Connects to FTP, SFTP, WebDAV, SMB, S3 and 70+ storage services.',
      binaries: ['rclone'],
      homepage: 'https://rclone.org',
    ),
    ToolSpec(
      id: 'libreoffice',
      name: 'LibreOffice',
      description: 'Office ↔ PDF conversion. Install it yourself from libreoffice.org.',
      binaries: ['soffice'],
      homepage: 'https://www.libreoffice.org/download/',
      installable: false,
    ),
  ];

  static ToolSpec? spec(String id) {
    for (final s in specs) {
      if (s.id == id) return s;
    }
    return null;
  }

  static bool get isDesktop => Platform.isMacOS || Platform.isWindows || Platform.isLinux;
  static bool get isSupportedPlatform => isDesktop || Platform.isAndroid;

  /// Tools that can be downloaded on Android (only when an app needs them).
  static const androidTools = {'python', 'yt-dlp', 'ffmpeg'};

  /// Whether [toolId] can be used on this platform at all.
  static bool availableHere(String toolId) =>
      isDesktop || (Platform.isAndroid && androidTools.contains(toolId));

  final Map<String, ToolInstallState> _installing = {};
  final Map<String, String> _versionCache = {};
  final Map<String, ToolTask> _tasks = {};
  int _taskCounter = 0;

  ToolInstallState? installState(String id) => _installing[id];

  List<ToolTask> get tasks =>
      _tasks.values.toList()..sort((a, b) => b.startedAt.compareTo(a.startedAt));

  int get runningTaskCount => _tasks.values.where((t) => t.status == ToolTaskStatus.running).length;

  ToolTask? task(String id) => _tasks[id];

  // ---------------------------------------------------------------- resolving

  Future<Directory> _toolDir(String id) async {
    final dir = Directory(p.join((await _baseDir()).path, 'tools', id));
    return dir;
  }

  static String _exe(String name) => Platform.isWindows ? '$name.exe' : name;

  Future<String?> _managedPath(String toolId, String binary) async {
    final dir = (await _toolDir(toolId)).path;
    final f = toolId == 'python'
        // python-build-standalone keeps the whole interpreter tree under python/.
        ? File(Platform.isWindows ? p.join(dir, 'python', 'python.exe') : p.join(dir, 'python', 'bin', 'python3'))
        : File(p.join(dir, _exe(binary)));
    return await f.exists() ? f.path : null;
  }

  Future<AndroidRuntime?> _android() async => AndroidRuntime.get((await _baseDir()).path);

  /// Android: python/ffmpeg run through the launcher once downloaded; yt-dlp is a Python
  /// zipapp. Null when not installed (or not on Android).
  Future<String?> _androidPath(String toolId, String binary) async {
    final rt = await _android();
    if (rt == null) return null;
    if (toolId == 'yt-dlp') {
      final zipapp = File(p.join(rt.toolDir('yt-dlp'), 'yt-dlp'));
      return await zipapp.exists() && rt.installed('python3') ? zipapp.path : null;
    }
    final command = binary == 'python' ? 'python3' : binary;
    if (!AndroidRuntime.commands.containsKey(command) || !rt.installed(command)) return null;
    await rt.link();
    return rt.command(command);
  }

  static String? _systemPathFor(String binary) {
    if (!isDesktop) return null;
    if (binary == 'python3' && Platform.isWindows) {
      // "python3.exe" on Windows is usually the Microsoft Store stub; prefer a real python.exe.
      for (final dir in _systemDirs()) {
        if (dir.toLowerCase().contains('windowsapps')) continue;
        final f = File(p.join(dir, 'python.exe'));
        if (f.existsSync()) return f.path;
      }
      return null;
    }
    return _systemPath(binary);
  }

  static List<String> _systemDirs() {
    final dirs = <String>[
      if (Platform.isMacOS) ...['/opt/homebrew/bin', '/usr/local/bin'],
      if (Platform.isLinux) ...['/usr/local/bin', '/usr/bin', '/snap/bin'],
    ];
    final path = Platform.environment['PATH'] ?? '';
    dirs.addAll(path.split(Platform.isWindows ? ';' : ':').where((d) => d.isNotEmpty));
    return dirs.toSet().toList();
  }

  static String? _systemPath(String binary) {
    if (binary == 'soffice') {
      final known = <String>[
        if (Platform.isMacOS) '/Applications/LibreOffice.app/Contents/MacOS/soffice',
        if (Platform.isWindows) r'C:\Program Files\LibreOffice\program\soffice.exe',
        if (Platform.isLinux) ...['/usr/bin/soffice', '/usr/bin/libreoffice'],
      ];
      for (final k in known) {
        if (File(k).existsSync()) return k;
      }
    }
    for (final dir in _systemDirs()) {
      final candidate = File(p.join(dir, _exe(binary)));
      if (candidate.existsSync()) return candidate.path;
    }
    return null;
  }

  /// Path to a tool's binary: Toolkit-managed copy first, then the system install.
  Future<String?> resolve(String toolId, {String? binary}) async {
    final s = spec(toolId);
    if (s == null) return null;
    final bin = binary ?? s.primaryBinary;
    if (!availableHere(toolId)) return null;
    if (Platform.isAndroid) return _androidPath(toolId, bin);
    return await _managedPath(toolId, bin) ?? _systemPathFor(bin);
  }

  Future<ToolStatus> status(String toolId, {bool withVersion = false}) async {
    final s = spec(toolId)!;
    if (!availableHere(toolId)) return ToolStatus(s);
    final managed = Platform.isAndroid
        ? await _androidPath(toolId, s.primaryBinary)
        : await _managedPath(toolId, s.primaryBinary);
    final path = managed ?? _systemPathFor(s.primaryBinary);
    String? version;
    if (path != null && withVersion) version = await _version(toolId, path);
    return ToolStatus(
      s,
      path: path,
      source: path == null ? null : (managed != null ? 'managed' : 'system'),
      version: version,
    );
  }

  Future<List<ToolStatus>> statuses({bool withVersion = false}) =>
      Future.wait(specs.map((s) => status(s.id, withVersion: withVersion)));

  Future<String?> _version(String toolId, String path) async {
    final cached = _versionCache[path];
    if (cached != null) return cached;
    if (toolId == 'libreoffice') return null; // starting soffice is slow
    try {
      final flag = toolId == 'ffmpeg' ? '-version' : '--version';
      final launch = await _launcher(toolId, path, [flag]);
      final r = await Process.run(launch.$1, launch.$2, environment: await environment())
          .timeout(const Duration(seconds: 30));
      final first = (r.stdout as String).split('\n').first.trim();
      final v = first.isEmpty ? null : first;
      if (v != null) _versionCache[path] = v;
      return v;
    } catch (_) {
      return null;
    }
  }

  // --------------------------------------------------------------- installing

  bool get _isArm64 => Abi.current() == Abi.macosArm64 || Abi.current() == Abi.linuxArm64 || Abi.current() == Abi.windowsArm64;

  void _setInstall(String id, String msg, [double? progress]) {
    _installing[id] = ToolInstallState(msg, progress);
    notifyListeners();
  }

  final Map<String, Future<void>> _inflight = {};

  /// Downloads the latest build of a tool into `<Toolkit>/tools/<id>/`. Calling it while the
  /// same tool is already downloading waits for that download instead of starting another.
  Future<void> install(String toolId) {
    final running = _inflight[toolId];
    if (running != null) return running;
    // Mark it as installing right away, so nobody sees "neither installing nor installed".
    _errors.remove(toolId);
    _setInstall(toolId, 'Preparing…');
    return _inflight[toolId] = _install(toolId).catchError((Object e) {
      _errors[toolId] = e is StateError ? e.message : '$e';
      throw e;
    }).whenComplete(() {
      _inflight.remove(toolId);
      _installing.remove(toolId);
      notifyListeners();
    });
  }

  final Map<String, String> _errors = {};

  /// Why the last install of [toolId] failed (cleared on the next attempt).
  String? installError(String toolId) => _errors[toolId];

  bool isInstalling(String toolId) => _inflight.containsKey(toolId);

  Future<void> _install(String toolId) async {
    final s = spec(toolId);
    if (s == null) throw ArgumentError('Unknown tool "$toolId"');
    if (!s.installable) throw StateError('${s.name} must be installed manually from ${s.homepage}');
    if (!availableHere(toolId)) throw UnsupportedError('${s.name} is not available on this device.');
    // On Android yt-dlp runs on the downloadable Python, so fetch that first.
    if (Platform.isAndroid && toolId == 'yt-dlp' && await resolve('python') == null) {
      _setInstall(toolId, 'Waiting for Python…');
      await install('python');
    }

    final dir = await _toolDir(toolId);
    final staging = Directory('${dir.path}.staging');
    try {
      _setInstall(toolId, 'Preparing…');
      if (await staging.exists()) await staging.delete(recursive: true);
      await staging.create(recursive: true);

      switch (toolId) {
        case 'yt-dlp':
          await _installYtDlp(staging);
        case 'ffmpeg':
          await _installFfmpeg(staging);
        case 'pandoc':
          await _installPandoc(staging);
        case 'rclone':
          await _installRclone(staging);
        case 'python':
          await (Platform.isAndroid ? _installAndroidPython(staging) : _installPython(staging));
      }

      for (final bin in toolId == 'python' && isDesktop ? const <String>[] : s.binaries) {
        final f = File(p.join(staging.path, _exe(bin)));
        if (!await f.exists()) throw StateError('Download did not contain ${_exe(bin)}');
        if (!Platform.isWindows) await Process.run('chmod', ['755', f.path]);
      }
      if (await dir.exists()) await dir.delete(recursive: true);
      await staging.rename(dir.path);
      await (await _android())?.link();
      _versionCache.clear();
      _envCache = null;
    } finally {
      if (await staging.exists()) await staging.delete(recursive: true);
      _installing.remove(toolId);
      notifyListeners();
    }
  }

  Future<void> uninstall(String toolId) async {
    final dir = await _toolDir(toolId);
    if (await dir.exists()) await dir.delete(recursive: true);
    _versionCache.clear();
    _envCache = null;
    notifyListeners();
  }

  Future<void> _installYtDlp(Directory out) async {
    // Android runs the platform-independent zipapp with the bundled Python.
    final asset = Platform.isAndroid
        ? 'yt-dlp'
        : Platform.isMacOS
        ? 'yt-dlp_macos'
        : Platform.isWindows
            ? 'yt-dlp.exe'
            : (_isArm64 ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux');
    final bytes = await _download(
      'yt-dlp',
      'https://github.com/yt-dlp/yt-dlp/releases/latest/download/$asset',
      label: 'yt-dlp',
    );
    await File(p.join(out.path, _exe('yt-dlp'))).writeAsBytes(bytes, flush: true);
    if (Platform.isAndroid) {
      // QuickJS solves YouTube's JavaScript challenges.
      final js = await _fetchFromAar('yt-dlp', 'library', 'QuickJS', ['libqjs.so']);
      await File(p.join(out.path, 'qjs')).writeAsBytes(js['libqjs.so']!, flush: true);
    }
  }

  Future<void> _installFfmpeg(Directory out) async {
    if (Platform.isAndroid) {
      final files = await _fetchFromAar('ffmpeg', 'ffmpeg', 'FFmpeg', ['libffmpeg.so', 'libffprobe.so', 'libffmpeg.zip.so']);
      await File(p.join(out.path, 'ffmpeg')).writeAsBytes(files['libffmpeg.so']!, flush: true);
      await File(p.join(out.path, 'ffprobe')).writeAsBytes(files['libffprobe.so']!, flush: true);
      _setInstall('ffmpeg', 'Unpacking…');
      await _extractTree(files['libffmpeg.zip.so']!, out);
      return;
    }
    if (Platform.isMacOS) {
      final arch = _isArm64 ? 'arm64' : 'amd64';
      for (final bin in ['ffmpeg', 'ffprobe']) {
        final url = await _martinRiedlUrl(arch, bin);
        final zip = await _download('ffmpeg', url, label: bin);
        await _extractZip('ffmpeg', zip, out, [bin]);
      }
    } else if (Platform.isWindows) {
      final zip = await _download(
        'ffmpeg',
        'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
        label: 'FFmpeg',
      );
      await _extractZip('ffmpeg', zip, out, ['ffmpeg', 'ffprobe']);
    } else {
      final flavor = _isArm64 ? 'linuxarm64' : 'linux64';
      final tarXz = await _download(
        'ffmpeg',
        'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-$flavor-gpl.tar.xz',
        label: 'FFmpeg',
      );
      _setInstall('ffmpeg', 'Unpacking…');
      final tar = XZDecoder().decodeBytes(tarXz);
      await _extractFromArchive(TarDecoder().decodeBytes(tar), out, ['ffmpeg', 'ffprobe']);
    }
  }

  /// The "latest" redirect on ffmpeg.martin-riedl.de is intermittently 404, so
  /// retry it and then fall back to reading the newest build link from the homepage.
  Future<String> _martinRiedlUrl(String arch, String bin) async {
    const host = 'https://ffmpeg.martin-riedl.de';
    final redirect = '$host/redirect/latest/macos/$arch/release/$bin.zip';
    for (var attempt = 0; attempt < 3; attempt++) {
      try {
        final req = http.Request('HEAD', Uri.parse(redirect));
        final res = await _http.send(req).timeout(const Duration(seconds: 20));
        if (res.statusCode == 200) return redirect;
      } catch (_) {}
      await Future.delayed(const Duration(seconds: 1));
    }
    final page = await _http.get(Uri.parse('$host/')).timeout(const Duration(seconds: 30));
    final match = RegExp('href="(/download/macos/$arch/[^"]+/$bin\\.zip)"').firstMatch(page.body);
    if (match == null) throw StateError('Could not find an FFmpeg build for macOS $arch');
    return '$host${match.group(1)}';
  }

  Future<void> _installPandoc(Directory out) async {
    _setInstall('pandoc', 'Finding latest release…');
    final res = await _http
        .get(Uri.parse('https://api.github.com/repos/jgm/pandoc/releases/latest'),
            headers: {'Accept': 'application/vnd.github+json'})
        .timeout(const Duration(seconds: 30));
    if (res.statusCode != 200) throw StateError('GitHub API returned ${res.statusCode}');
    final assets = ((jsonDecode(res.body) as Map)['assets'] as List).cast<Map<String, dynamic>>();
    final pattern = Platform.isMacOS
        ? RegExp(_isArm64 ? r'arm64-macOS\.zip$' : r'x86_64-macOS\.zip$')
        : Platform.isWindows
            ? RegExp(r'windows-x86_64\.zip$')
            : RegExp(_isArm64 ? r'linux-arm64\.tar\.gz$' : r'linux-amd64\.tar\.gz$');
    final asset = assets.firstWhere(
      (a) => pattern.hasMatch(a['name'] as String),
      orElse: () => throw StateError('No pandoc build for this platform'),
    );
    final bytes = await _download('pandoc', asset['browser_download_url'] as String, label: 'Pandoc');
    if ((asset['name'] as String).endsWith('.zip')) {
      await _extractZip('pandoc', bytes, out, ['pandoc']);
    } else {
      final tar = GZipDecoder().decodeBytes(bytes);
      await _extractFromArchive(TarDecoder().decodeBytes(tar), out, ['pandoc']);
    }
  }

  /// Portable CPython from python-build-standalone (the builds uv and others use), checksum-verified.
  Future<void> _installPython(Directory out) async {
    _setInstall('python', 'Finding latest release…');
    final latest = await _http
        .get(Uri.parse(
            'https://raw.githubusercontent.com/astral-sh/python-build-standalone/latest-release/latest-release.json'))
        .timeout(const Duration(seconds: 30));
    if (latest.statusCode != 200) throw StateError('Could not find the latest Python build (${latest.statusCode})');
    final prefix = (jsonDecode(latest.body) as Map)['asset_url_prefix'] as String;
    final sums = await _http.get(Uri.parse('$prefix/SHA256SUMS')).timeout(const Duration(seconds: 30));
    if (sums.statusCode != 200) throw StateError('Could not read Python checksums (${sums.statusCode})');
    final triple = Platform.isMacOS
        ? (_isArm64 ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin')
        : Platform.isWindows
            ? 'x86_64-pc-windows-msvc'
            : (_isArm64 ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu');
    final line = RegExp('^([0-9a-f]{64})\\s+(cpython-3\\.12\\.\\d+\\+\\d+-$triple-install_only\\.tar\\.gz)\$',
            multiLine: true)
        .firstMatch(sums.body);
    if (line == null) throw StateError('No Python 3.12 build for $triple');
    final bytes = await _download('python', '$prefix/${line.group(2)}', label: 'Python 3.12');
    if (sha256.convert(bytes).toString() != line.group(1)) throw StateError('Python download failed its checksum');
    _setInstall('python', 'Unpacking…');
    final tarball = File(p.join(out.path, 'python.tar.gz'));
    await tarball.writeAsBytes(bytes, flush: true);
    // System tar keeps the symlinks and executable bits the interpreter tree needs (Windows 10+ ships tar).
    final r = await Process.run('tar', ['-xzf', tarball.path, '-C', out.path]);
    await tarball.delete();
    if (r.exitCode != 0) throw StateError('Unpacking Python failed: ${r.stderr}');
    final exe = Platform.isWindows ? p.join(out.path, 'python', 'python.exe') : p.join(out.path, 'python', 'bin', 'python3');
    if (!await File(exe).exists()) throw StateError('Python archive did not contain $exe');
  }

  // ------------------------------------------------------- Android packages
  //
  // Python, FFmpeg and QuickJS for Android come from the youtubedl-android project's releases
  // on Maven Central (GPL-3.0, github.com/JunkFood02/youtubedl-android). Each archive holds every
  // CPU type, so only this device's files are fetched with HTTP range requests, and each one
  // must match the SHA-256 pinned below.

  static const _aarVersion = '0.18.1';
  static String _aarUrl(String module) =>
      'https://repo1.maven.org/maven2/io/github/junkfood02/youtubedl-android/$module/$_aarVersion/$module-$_aarVersion.aar';

  static const _aarPins = <String, String>{
    'arm64-v8a/libpython.so': '58ba29cfc5a6d88281c07b2b480fb1d8cce1b78f280b002347f792cfd9cf5901',
    'arm64-v8a/libpython.zip.so': '7edecb6c9bd3a94456168d44911d8aea9f917bedef90c320a29500d92ac3eb62',
    'arm64-v8a/libqjs.so': 'a0fe160a8cd76eec34132f945664856e96687d701e3b1ff28dff44ea1fad13bc',
    'armeabi-v7a/libpython.so': '33fb8c0fd0a6c2b0d8178f68c05c4d62e09d30d49455ec65ce3a4edb52fa74d0',
    'armeabi-v7a/libpython.zip.so': '4d860f1434442c69f128279705806916def2b323d1b43b7fa6ada7dfab0a0571',
    'armeabi-v7a/libqjs.so': 'f0358430cd1377d77bc44378ce7223418648d4ad3986fc750477127bc220d9ab',
    'x86_64/libpython.so': '894dd7e4f8dcc47dd8e87b5d2696e0e6eb03d125683e8b81475682fb8f619e87',
    'x86_64/libpython.zip.so': '27caa316e09681ada860fdb6b35c1914e541e266e674141361758ac127fe2f15',
    'x86_64/libqjs.so': 'd295c3d13f5cbd17ac8de1a4e4352ac7099617e3cfa2706977a7c2ac7092b487',
    'arm64-v8a/libffmpeg.so': '1b8d5c371ea79e6e7a1930b31f2ad6a2731e48d75ceddc9c36dffda6e0092401',
    'arm64-v8a/libffprobe.so': 'a4d4a6d1562aa87934e99ee1a43f8090ec1040659cedb667d6edf3aa08408c5e',
    'arm64-v8a/libffmpeg.zip.so': '4664a895283f9f31786be39b0c484c1f96631f02c7c7f9c70a4a4a2da324a092',
    'armeabi-v7a/libffmpeg.so': '3d6207c6dd682b080d8784b627a7b2aeb034dba854dc24685517747eddc2e231',
    'armeabi-v7a/libffprobe.so': 'dcf506cb00e210753afd67c0a9129328f84bdd2fe74b3afc18d986f67da9036f',
    'armeabi-v7a/libffmpeg.zip.so': '5b4a436358e28fc0f0788f5f917dcce9d35c0107b7454ca78dda3191e6dc120c',
    'x86_64/libffmpeg.so': '37418c3df1dcf7303fc5b9ec30e6c615dc85110893b57cb070771b19349c55b7',
    'x86_64/libffprobe.so': '5ca32e9d8514ed21a63510a3cba268db1e2c43ad13fb39e895a32e23127734f2',
    'x86_64/libffmpeg.zip.so': '79a442979bfc0363fcdd7e47f75daf022891e84fc01f3fdd866af785d22321ef',
  };

  Future<void> _installAndroidPython(Directory out) async {
    final files = await _fetchFromAar('python', 'library', 'Python', ['libpython.so', 'libpython.zip.so']);
    await File(p.join(out.path, 'python3')).writeAsBytes(files['libpython.so']!, flush: true);
    _setInstall('python', 'Unpacking…');
    await _extractTree(files['libpython.zip.so']!, out);
    // The real interpreter can only be started through Toolkit's launcher, so point
    // sys.executable there: pip, multiprocessing and subprocess then re-run Python correctly.
    final lib = Directory(p.join(out.path, 'usr', 'lib'));
    await for (final d in lib.list()) {
      if (d is Directory && RegExp(r'python3\.\d+$').hasMatch(d.path)) {
        final site = Directory(p.join(d.path, 'site-packages'));
        await site.create(recursive: true);
        await File(p.join(site.path, 'sitecustomize.py')).writeAsString('''
import os, sys
_bin = os.environ.get("WEBDECK_BIN")
if _bin:
    sys.executable = sys._base_executable = os.path.join(_bin, "python3")
''');
      }
    }
  }

  /// Downloads [names] for this device's CPU from a youtubedl-android archive on Maven Central.
  Future<Map<String, Uint8List>> _fetchFromAar(String toolId, String module, String label, List<String> names) async {
    final abi = AndroidRuntime.abi;
    if (abi == null) throw UnsupportedError('This device\'s processor is not supported');
    final url = _aarUrl(module);
    _setInstall(toolId, 'Finding $label…');
    final head = await _http.head(Uri.parse(url)).timeout(const Duration(seconds: 30));
    final size = int.tryParse(head.headers['content-length'] ?? '');
    if (head.statusCode != 200 || size == null) throw HttpException('Could not reach Maven Central (${head.statusCode})');

    // End of central directory → central directory → the entries we want.
    final tail = await _range(url, size - min(size, 65557), size - 1);
    final t = ByteData.sublistView(tail);
    var eocd = -1;
    for (var i = tail.length - 22; i >= 0; i--) {
      if (t.getUint32(i, Endian.little) == 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw const FormatException('Package archive is damaged');
    final cdSize = t.getUint32(eocd + 12, Endian.little);
    final cdOffset = t.getUint32(eocd + 16, Endian.little);
    final cd = await _range(url, cdOffset, cdOffset + cdSize - 1);
    final c = ByteData.sublistView(cd);
    final entries = <String, (int method, int compSize, int offset)>{};
    for (var i = 0; i + 46 <= cd.length && c.getUint32(i, Endian.little) == 0x02014b50;) {
      final nameLen = c.getUint16(i + 28, Endian.little);
      final name = utf8.decode(cd.sublist(i + 46, i + 46 + nameLen));
      entries[name] = (c.getUint16(i + 10, Endian.little), c.getUint32(i + 20, Endian.little),
          c.getUint32(i + 42, Endian.little));
      i += 46 + nameLen + c.getUint16(i + 30, Endian.little) + c.getUint16(i + 32, Endian.little);
    }

    final wanted = {for (final n in names) n: entries['jni/$abi/$n'] ?? (throw StateError('$label is missing $n for $abi'))};
    final total = wanted.values.fold<int>(0, (a, e) => a + e.$2);
    var done = 0;
    final out = <String, Uint8List>{};
    for (final MapEntry(key: name, value: (method, compSize, offset)) in wanted.entries) {
      final local = ByteData.sublistView(await _range(url, offset, offset + 29));
      final start = offset + 30 + local.getUint16(26, Endian.little) + local.getUint16(28, Endian.little);
      final raw = await _range(url, start, start + compSize - 1, onBytes: (n) {
        final mb = ((done + n) / 1048576).toStringAsFixed(1);
        _setInstall(toolId, 'Downloading $label… $mb of ${(total / 1048576).toStringAsFixed(0)} MB', (done + n) / total);
      });
      done += compSize;
      final bytes = switch (method) {
        0 => raw,
        8 => Uint8List.fromList(ZLibCodec(raw: true).decode(raw)),
        _ => throw FormatException('Unsupported compression in $name'),
      };
      if (sha256.convert(bytes).toString() != _aarPins['$abi/$name']) {
        throw StateError('$label download failed its checksum ($name)');
      }
      out[name] = bytes;
    }
    return out;
  }

  Future<Uint8List> _range(String url, int start, int end, {void Function(int received)? onBytes}) async {
    final req = http.Request('GET', Uri.parse(url))..headers['Range'] = 'bytes=$start-$end';
    final res = await _http.send(req).timeout(const Duration(seconds: 60));
    if (res.statusCode != 206) throw HttpException('Download failed (${res.statusCode}) for $url');
    final builder = BytesBuilder(copy: false);
    var lastNotify = DateTime.now();
    await for (final chunk in res.stream) {
      builder.add(chunk);
      if (onBytes != null && DateTime.now().difference(lastNotify).inMilliseconds > 150) {
        lastNotify = DateTime.now();
        onBytes(builder.length);
      }
    }
    final bytes = builder.takeBytes();
    if (bytes.length != end - start + 1) throw HttpException('Download was cut short for $url');
    return bytes;
  }

  /// Unpacks a zip into [out], keeping its symlinks (the runtime's libraries rely on them).
  static Future<void> _extractTree(Uint8List zip, Directory out) async {
    final root = p.normalize(out.absolute.path);
    for (final f in ZipDecoder().decodeBytes(zip)) {
      final path = p.normalize(p.join(root, f.name));
      if (!p.isWithin(root, path)) throw FormatException('Unsafe path in archive: ${f.name}');
      if (f.isSymbolicLink) {
        final target = f.symbolicLink!;
        if (p.isAbsolute(target) || !p.isWithin(root, p.normalize(p.join(p.dirname(path), target)))) {
          throw FormatException('Unsafe link in archive: ${f.name}');
        }
        await Directory(p.dirname(path)).create(recursive: true);
        final l = Link(path);
        if (await l.exists()) await l.delete();
        await l.create(target);
      } else if (f.isFile) {
        await Directory(p.dirname(path)).create(recursive: true);
        await File(path).writeAsBytes(f.readBytes() ?? const [], flush: false);
      } else {
        await Directory(path).create(recursive: true);
      }
    }
  }

  Future<void> _installRclone(Directory out) async {
    final os = Platform.isMacOS ? 'osx' : Platform.isWindows ? 'windows' : 'linux';
    final arch = _isArm64 ? 'arm64' : 'amd64';
    final zip = await _download('rclone', 'https://downloads.rclone.org/rclone-current-$os-$arch.zip', label: 'rclone');
    await _extractZip('rclone', zip, out, ['rclone']);
  }

  Future<Uint8List> _download(String toolId, String url, {required String label}) async {
    _setInstall(toolId, 'Downloading $label…', 0);
    final res = await _http.send(http.Request('GET', Uri.parse(url)));
    if (res.statusCode != 200) {
      throw HttpException('Download failed (${res.statusCode}) for $url');
    }
    final total = res.contentLength;
    final builder = BytesBuilder(copy: false);
    var received = 0;
    var lastNotify = DateTime.now();
    await for (final chunk in res.stream) {
      builder.add(chunk);
      received += chunk.length;
      if (DateTime.now().difference(lastNotify).inMilliseconds > 150) {
        lastNotify = DateTime.now();
        final mb = (received / 1048576).toStringAsFixed(1);
        _setInstall(
          toolId,
          'Downloading $label… $mb MB',
          total != null && total > 0 ? received / total : null,
        );
      }
    }
    return builder.takeBytes();
  }

  Future<void> _extractZip(String toolId, Uint8List bytes, Directory out, List<String> names) async {
    _setInstall(toolId, 'Unpacking…');
    await _extractFromArchive(ZipDecoder().decodeBytes(bytes), out, names);
  }

  Future<void> _extractFromArchive(Archive archive, Directory out, List<String> names) async {
    final wanted = names.map(_exe).toSet();
    for (final file in archive) {
      if (!file.isFile) continue;
      final base = p.basename(file.name);
      if (wanted.contains(base)) {
        await File(p.join(out.path, base)).writeAsBytes(file.content as List<int>, flush: true);
        wanted.remove(base);
      }
    }
    if (wanted.isNotEmpty) throw StateError('Archive is missing ${wanted.join(', ')}');
  }

  // ------------------------------------------------------------------ running

  /// Options that would let an app make a tool execute arbitrary programs or
  /// load code from outside its bundle.
  static const _blockedArgs = <String, List<String>>{
    'yt-dlp': [
      '--exec', '--exec-before-download', '--netrc-cmd', '--downloader', '--external-downloader',
      '--ffmpeg-location', '--config-location', '--config-locations', '--plugin-dirs', '--use-postprocessor',
      '--js-runtimes',
    ],
    'pandoc': ['--filter', '-F', '--lua-filter', '-L', '--pdf-engine', '--data-dir'],
    'ffmpeg': [],
    'libreoffice': ['-env:', '--accept', '--infilter'],
    'rclone': ['--password-command', '--config', '--rc', '--rc-addr', '--bwlimit-file'],
  };

  /// rclone can also serve, mount or run remote control servers; apps only get file operations.
  static const _rcloneCommands = {
    'lsjson', 'lsf', 'copyto', 'copy', 'moveto', 'move', 'deletefile', 'delete', 'mkdir', 'rmdir',
    'purge', 'obscure', 'about', 'size', 'version', 'cat', 'touch', 'link', 'md5sum', 'sha1sum',
  };

  static void validateArgs(String tool, List<String> args) {
    if (tool == 'rclone') {
      final command = args.firstWhere((a) => !a.startsWith('-'), orElse: () => '');
      if (!_rcloneCommands.contains(command)) {
        throw ArgumentError('rclone "$command" is not allowed for apps');
      }
    }
    final blocked = _blockedArgs[tool] ?? const [];
    for (final arg in args) {
      for (final b in blocked) {
        if (arg == b || arg.startsWith('$b=') || (b.endsWith(':') && arg.startsWith(b))) {
          throw ArgumentError('The "$b" option is not allowed for $tool');
        }
      }
    }
  }

  // ---------------------------------------------------------------- python

  /// Writable folder used as HOME for scripts (the user's home on desktop).
  Future<String> homeDir() async {
    if (isDesktop) {
      final h = Platform.environment['HOME'] ?? Platform.environment['USERPROFILE'];
      if (h != null && h.isNotEmpty) return h;
    }
    final d = Directory(p.join((await _baseDir()).path, 'home'));
    await d.create(recursive: true);
    return d.path;
  }

  /// `pip install` goes here (per-user site, private to Toolkit), on every platform.
  Future<String> _pythonUserBase() async => p.join((await _baseDir()).path, 'python', 'userbase');

  Map<String, String>? _envCache;

  /// Environment for every helper process: bundled runtime on Android, pip/user-site settings
  /// everywhere, and PATH entries so scripts can find python, ffmpeg and friends.
  Future<Map<String, String>> environment() async {
    final cached = _envCache;
    if (cached != null) return Map.of(cached);
    final env = Map<String, String>.from(Platform.environment);
    final sep = Platform.isWindows ? ';' : ':';
    final base = (await _baseDir()).path;
    final userBase = await _pythonUserBase();
    final path = <String>[];
    if (Platform.isAndroid) {
      final rt = await _android();
      if (rt != null) {
        await rt.link();
        env.addAll(rt.env());
        await Directory(env['TMPDIR']!).create(recursive: true);
        path.add(rt.binDir);
      }
      env['HOME'] = await homeDir();
      env['XDG_CACHE_HOME'] = p.join(base, 'cache');
      path.add(p.join(userBase, 'bin'));
      path.addAll((env['PATH'] ?? '/system/bin:/system/xbin').split(':'));
    } else {
      for (final id in ['python', 'ffmpeg']) {
        final bin = await resolve(id);
        if (bin != null) path.add(p.dirname(bin));
      }
      path.add(Platform.isWindows ? p.join(userBase, 'Scripts') : p.join(userBase, 'bin'));
      path.addAll((env['PATH'] ?? '').split(sep));
      path.addAll(_systemDirs());
    }
    env['PATH'] = path.where((d) => d.isNotEmpty).toSet().join(sep);
    env['PYTHONIOENCODING'] = 'utf-8';
    env['PYTHONUNBUFFERED'] = '1'; // stream progress lines as they happen
    env['PYTHONUSERBASE'] = userBase;
    env['PIP_USER'] = '1';
    env['PIP_BREAK_SYSTEM_PACKAGES'] = '1'; // only touches Toolkit's private user base
    env['PIP_DISABLE_PIP_VERSION_CHECK'] = '1';
    env['PIP_NO_WARN_SCRIPT_LOCATION'] = '1';
    _envCache = env;
    return Map.of(env);
  }

  /// How to start [toolId] at [path]: yt-dlp is a Python zipapp on Android.
  Future<(String, List<String>)> _launcher(String toolId, String path, List<String> args) async {
    if (Platform.isAndroid && toolId == 'yt-dlp') {
      final python = await resolve('python');
      if (python == null) throw StateError('Python is not installed');
      return (python, [path, ...args]);
    }
    return (path, args);
  }

  /// Path to a pip that the resolved Python can run: `-m pip` when it has one, otherwise the
  /// official pip wheel (run directly, as pip supports), downloaded once from PyPI.
  Future<List<String>> _pipArgs(String python) async {
    if (!Platform.isAndroid) {
      final r = await Process.run(python, ['-m', 'pip', '--version'], environment: await environment());
      if (r.exitCode == 0) return ['-m', 'pip'];
    }
    final wheel = File(await _pipWheelPath());
    final dir = wheel.parent;
    if (!await wheel.exists()) {
      final meta = await _http.get(Uri.parse('https://pypi.org/pypi/pip/json')).timeout(const Duration(seconds: 30));
      if (meta.statusCode != 200) throw StateError('Could not reach PyPI (${meta.statusCode})');
      final urls = ((jsonDecode(meta.body) as Map)['urls'] as List).cast<Map<String, dynamic>>();
      final whl = urls.firstWhere((u) => (u['filename'] as String).endsWith('.whl'),
          orElse: () => throw StateError('No pip wheel on PyPI'));
      final res = await _http.get(Uri.parse(whl['url'] as String)).timeout(const Duration(minutes: 2));
      if (res.statusCode != 200) throw StateError('Downloading pip failed (${res.statusCode})');
      final digest = (whl['digests'] as Map?)?['sha256'] as String?;
      if (digest != null && sha256.convert(res.bodyBytes).toString() != digest) {
        throw StateError('pip download failed its checksum');
      }
      await dir.create(recursive: true);
      await File('${wheel.path}.tmp').writeAsBytes(res.bodyBytes, flush: true);
      await File('${wheel.path}.tmp').rename(wheel.path);
    }
    return [p.join(wheel.path, 'pip')];
  }

  Future<String> _pipWheelPath() async => p.join((await _baseDir()).path, 'tools', 'pip', 'pip.whl');

  static const _pipBootstrap = '''
import hashlib, json, os, sys, urllib.request
print('Downloading pip from PyPI…', flush=True)
meta = json.load(urllib.request.urlopen('https://pypi.org/pypi/pip/json', timeout=30))
whl = next(u for u in meta['urls'] if u['filename'].endswith('.whl'))
data = urllib.request.urlopen(whl['url'], timeout=120).read()
if hashlib.sha256(data).hexdigest() != whl['digests']['sha256']:
    sys.exit('pip download failed its checksum')
os.makedirs(os.path.dirname(sys.argv[1]), exist_ok=True)
with open(sys.argv[1] + '.tmp', 'wb') as f:
    f.write(data)
os.replace(sys.argv[1] + '.tmp', sys.argv[1])
''';

  /// Runs a Python script file or inline code (`shell` permission). [args] go to the script.
  Future<ToolTask> runPython({
    required String appId,
    required String appName,
    String? script,
    String? code,
    List<String> args = const [],
    required String cwd,
  }) async {
    final python = await resolve('python');
    if (python == null) throw StateError('Python is not installed');
    final argv = code != null ? ['-c', code, ...args] : [script!, ...args];
    return _start(appId: appId, appName: appName, label: 'python', bin: python, args: ['-u', ...argv], cwd: cwd);
  }

  /// `pip <args>` into Toolkit's private user site (`shell` permission).
  Future<ToolTask> runPip({
    required String appId,
    required String appName,
    required List<String> args,
    required String cwd,
  }) async {
    final python = await resolve('python');
    if (python == null) throw StateError('Python is not installed');
    final pip = await _pipArgs(python);
    return _start(appId: appId, appName: appName, label: 'pip', bin: python, args: [...pip, ...args], cwd: cwd, trackFiles: false);
  }

  static String _shQuote(String s) => "'${s.replaceAll("'", "'\\''")}'";

  /// Runs an arbitrary command line through the user's shell (Terminal app; `shell` permission).
  /// On Android this is the system `sh`, with `python`, `pip`, `yt-dlp`, `ffmpeg` and `ffprobe` available.
  Future<ToolTask> runShell({
    required String appId,
    required String appName,
    required String command,
    required String cwd,
  }) async {
    final String exe;
    final List<String> args;
    if (Platform.isWindows) {
      exe = 'cmd.exe';
      args = ['/c', command];
    } else if (Platform.isAndroid) {
      // Android won't execute script files from app storage, so the script-based commands are
      // shell functions that hand the script to the bundled Python.
      final prelude = StringBuffer();
      final python = await resolve('python');
      if (python != null) {
        // pip fetches itself (checksum-verified) the first time it is used.
        final wheel = _shQuote(await _pipWheelPath());
        prelude.write('pip() { [ -f $wheel ] || python3 -c ${_shQuote(_pipBootstrap)} $wheel || return 1; '
            'python3 $wheel/pip "\$@"; }; pip3() { pip "\$@"; }; ');
      }
      final ytdlp = await resolve('yt-dlp');
      final rt = await _android();
      if (ytdlp != null && rt != null) {
        final js = rt.installed('qjs') ? '--js-runtimes ${_shQuote('quickjs:${rt.command('qjs')}')} ' : '';
        final ff = rt.installed('ffmpeg') ? '--ffmpeg-location ${_shQuote(rt.binDir)} ' : '';
        prelude.write('yt_dlp() { python3 ${_shQuote(ytdlp)} $js$ff"\$@"; }; ');
      } else {
        prelude.write('yt_dlp() { echo "yt-dlp is not installed: open AIO Tool Kit Settings > Tools, or install Video Downloader" >&2; return 127; }; ');
      }
      prelude.write('alias yt-dlp=yt_dlp; ');
      exe = '/system/bin/sh';
      // The newline matters: an alias only applies to lines after the one that defines it.
      args = ['-c', '$prelude\n$command'];
    } else {
      exe = Platform.environment['SHELL'] ?? (Platform.isMacOS ? '/bin/zsh' : '/bin/bash');
      args = ['-lc', command];
    }
    return _start(appId: appId, appName: appName, label: 'shell', bin: exe, args: args, cwd: cwd, trackFiles: false);
  }

  Future<ToolTask> run({
    required String appId,
    required String appName,
    required String tool,
    required List<String> args,
    required String cwd,
  }) async {
    final s = spec(tool);
    if (s == null) throw ArgumentError('Unknown tool "$tool"');
    if (tool == 'python') throw ArgumentError('Use webdeck.python.run for Python (needs the "shell" permission)');
    validateArgs(tool, args);
    final bin = await resolve(tool);
    if (bin == null) throw StateError('${s.name} is not installed');

    final finalArgs = [...args];
    if (tool == 'yt-dlp') {
      if (Platform.isAndroid) {
        final rt = await _android();
        // bin/ holds launcher links named ffmpeg and ffprobe, which yt-dlp can run.
        if (rt != null && rt.installed('ffmpeg')) finalArgs.insertAll(0, ['--ffmpeg-location', rt.binDir]);
        if (rt != null && rt.installed('qjs')) finalArgs.insertAll(0, ['--js-runtimes', 'quickjs:${rt.command('qjs')}']);
      } else {
        final ffmpeg = await resolve('ffmpeg');
        if (ffmpeg != null) finalArgs.insertAll(0, ['--ffmpeg-location', p.dirname(ffmpeg)]);
      }
    }
    final launch = await _launcher(tool, bin, finalArgs);
    return _start(appId: appId, appName: appName, label: tool, bin: launch.$1, args: launch.$2, cwd: cwd);
  }

  Future<ToolTask> _start({
    required String appId,
    required String appName,
    required String label,
    required String bin,
    required List<String> args,
    required String cwd,
    bool trackFiles = true,
  }) async {
    final env = await environment();
    final finalArgs = args;
    final tool = label;
    final s = spec(tool) ?? ToolSpec(id: tool, name: tool, description: '', binaries: [tool], homepage: '');

    await Directory(cwd).create(recursive: true);
    final before = trackFiles ? await _snapshot(cwd) : const <String, int>{};

    final task = ToolTask(
      id: 't${++_taskCounter}-${DateTime.now().millisecondsSinceEpoch}',
      appId: appId,
      appName: appName,
      tool: tool,
      args: finalArgs,
      cwd: cwd,
    );
    _tasks[task.id] = task;
    _trimTasks();
    KeepAlive.acquire('task:${task.id}', '$appName ($tool)');

    try {
      task._process = await Process.start(bin, finalArgs, workingDirectory: cwd, environment: env);
    } catch (e) {
      task
        ..status = ToolTaskStatus.failed
        ..error = 'Could not start ${s.name}: $e'
        ..endedAt = DateTime.now();
      KeepAlive.release('task:${task.id}');
      notifyListeners();
      return task;
    }
    notifyListeners();

    void addLine(String line) {
      final trimmed = line.trimRight();
      if (trimmed.isEmpty) return;
      task.lines.add(trimmed);
      if (task.lines.length > ToolTask.maxLines) {
        task.lines.removeAt(0);
        task.droppedLines++;
      }
    }

    Stream<String> linesOf(Stream<List<int>> s) => s
        .transform(const Utf8Decoder(allowMalformed: true))
        // yt-dlp/ffmpeg redraw progress with \r; treat it as a line break.
        .transform(StreamTransformer.fromHandlers(handleData: (String data, EventSink<String> sink) {
          sink.add(data.replaceAll('\r', '\n'));
        }))
        .transform(const LineSplitter());

    var lastNotify = DateTime.now();
    void onLine(String l) {
      addLine(l);
      if (DateTime.now().difference(lastNotify).inMilliseconds > 500) {
        lastNotify = DateTime.now();
        notifyListeners();
      }
    }

    final out = linesOf(task._process!.stdout).listen(onLine).asFuture<void>();
    final err = linesOf(task._process!.stderr).listen(onLine).asFuture<void>();

    unawaited(() async {
      final code = await task._process!.exitCode;
      await Future.wait([out, err]).catchError((_) => <void>[]);
      task.exitCode = code;
      task.endedAt = DateTime.now();
      if (task.status == ToolTaskStatus.running) {
        task.status = code == 0 ? ToolTaskStatus.done : ToolTaskStatus.failed;
        if (code != 0) task.error = '${s.name} exited with code $code';
      }
      if (trackFiles) task.outputFiles = await _changedFiles(cwd, before);
      if (task.outputFiles.isNotEmpty) unawaited(onOutputFiles?.call(task.outputFiles));
      task._process = null;
      KeepAlive.release('task:${task.id}');
      notifyListeners();
    }());

    return task;
  }

  bool cancel(String taskId) {
    final task = _tasks[taskId];
    if (task == null || task.status != ToolTaskStatus.running) return false;
    task.status = ToolTaskStatus.cancelled;
    task._process?.kill(ProcessSignal.sigterm);
    notifyListeners();
    return true;
  }

  void clearFinished() {
    _tasks.removeWhere((_, t) => t.status != ToolTaskStatus.running);
    notifyListeners();
  }

  void _trimTasks() {
    final finished = _tasks.values.where((t) => t.status != ToolTaskStatus.running).toList()
      ..sort((a, b) => a.startedAt.compareTo(b.startedAt));
    while (finished.length > 50) {
      _tasks.remove(finished.removeAt(0).id);
    }
  }

  static Future<Map<String, int>> _snapshot(String dir) async {
    final map = <String, int>{};
    final d = Directory(dir);
    if (!await d.exists()) return map;
    await for (final e in d.list()) {
      if (e is File) map[e.path] = (await e.stat()).modified.millisecondsSinceEpoch;
    }
    return map;
  }

  static Future<List<String>> _changedFiles(String dir, Map<String, int> before) async {
    final after = await _snapshot(dir);
    return after.entries
        .where((e) => before[e.key] != e.value)
        .map((e) => e.key)
        // Skip yt-dlp/ffmpeg temp fragments.
        .where((path) => !RegExp(r'\.(part|ytdl|temp|tmp)$|\.f\d+\.\w+$|\.part-Frag\d+').hasMatch(path))
        .toList();
  }

  @override
  void dispose() {
    for (final t in _tasks.values) {
      t._process?.kill();
    }
    _http.close();
    super.dispose();
  }
}
