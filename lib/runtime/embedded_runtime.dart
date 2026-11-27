import 'dart:ffi' show Abi;
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:path/path.dart' as p;

/// Downloadable Python 3.12, FFmpeg/ffprobe and QuickJS for Android.
///
/// Nothing large ships in the APK: each package is downloaded (only for this device's CPU)
/// the first time an app needs it. Android won't execute files from app storage, so the APK
/// carries one ~5 KB launcher (`libwdexec.so`, see android/app/src/main/cpp/wdexec.c).
/// `<base>/bin/python3`, `ffmpeg`, … are symlinks to it; it starts the real program from
/// `<base>/runtime-bin/` through the system linker, which Android does allow.
class AndroidRuntime {
  /// Folder holding the launcher (the app's nativeLibraryDir).
  final String nativeDir;
  final String base;

  AndroidRuntime(this.nativeDir, this.base);

  static const _channel = MethodChannel('webdeck/embedded');
  static Future<AndroidRuntime?>? _loading;

  /// Null off Android or when the launcher is missing.
  static Future<AndroidRuntime?> get(String base) => _loading ??= () async {
        if (!Platform.isAndroid) return null;
        try {
          final info = await _channel.invokeMapMethod<String, dynamic>('info');
          final dir = info?['binDir'] as String?;
          if (dir == null || !File(p.join(dir, launcherName)).existsSync()) return null;
          return AndroidRuntime(dir, base);
        } catch (_) {
          return null;
        }
      }();

  static const launcherName = 'libwdexec.so';

  /// Commands the launcher provides, and the tool package each one comes from.
  static const commands = {
    'python': 'python',
    'python3': 'python',
    'ffmpeg': 'ffmpeg',
    'ffprobe': 'ffmpeg',
    'qjs': 'yt-dlp',
  };

  String get binDir => p.join(base, 'bin');
  String get realBinDir => p.join(base, 'runtime-bin');
  String toolDir(String tool) => p.join(base, 'tools', tool);

  /// The real program behind [command], once its package is installed.
  String realProgram(String command) => switch (command) {
        'python' || 'python3' => p.join(toolDir('python'), 'python3'),
        'ffmpeg' => p.join(toolDir('ffmpeg'), 'ffmpeg'),
        'ffprobe' => p.join(toolDir('ffmpeg'), 'ffprobe'),
        'qjs' => p.join(toolDir('yt-dlp'), 'qjs'),
        _ => throw ArgumentError(command),
      };

  bool installed(String command) => File(realProgram(command)).existsSync();

  /// What to execute for [command] (goes through the launcher).
  String command(String name) => p.join(binDir, name);

  /// Creates the launcher symlinks; safe to call repeatedly.
  Future<void> link() async {
    final launcher = p.join(nativeDir, launcherName);
    for (final dir in [binDir, realBinDir]) {
      await Directory(dir).create(recursive: true);
    }
    for (final name in commands.keys) {
      await _symlink(p.join(binDir, name), launcher);
      await _symlink(p.join(realBinDir, name), realProgram(name));
    }
  }

  static Future<void> _symlink(String path, String target) async {
    final l = Link(path);
    try {
      if (await l.exists()) {
        if (await l.target() == target) return;
        await l.delete();
      }
      await l.create(target);
    } catch (_) {}
  }

  /// Environment the downloaded programs need.
  Map<String, String> env() {
    final py = p.join(toolDir('python'), 'usr');
    final ff = p.join(toolDir('ffmpeg'), 'usr');
    return {
      'WEBDECK_RUNTIME_BIN': realBinDir,
      'WEBDECK_BIN': binDir,
      'LD_LIBRARY_PATH': '${p.join(py, 'lib')}:${p.join(ff, 'lib')}',
      'PYTHONHOME': py,
      'SSL_CERT_FILE': p.join(py, 'etc', 'tls', 'cert.pem'),
      'TMPDIR': p.join(base, 'tmp'),
    };
  }

  /// This device's CPU, as named in the package archives.
  static String? get abi => switch (Abi.current()) {
        Abi.androidArm64 => 'arm64-v8a',
        Abi.androidArm => 'armeabi-v7a',
        Abi.androidX64 => 'x86_64',
        _ => null,
      };
}
