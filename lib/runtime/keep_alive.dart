import 'dart:io';

import 'package:flutter/services.dart';

import 'android_permissions.dart';

/// Keeps Toolkit running in the background on Android while work is in progress.
///
/// Android freezes background apps, and every process they started, so a yt-dlp download or a
/// Python script would stop the moment the user switched apps. While at least one holder is
/// active, a foreground service (with a "running" notification) keeps the app alive.
class KeepAlive {
  KeepAlive._();

  static const _channel = MethodChannel('webdeck/keepalive');
  static final Map<String, String> _holders = {};
  static String? _shown;

  /// Starts (or updates) the service for [id]; [label] names the work in the notification.
  static void acquire(String id, String label) {
    if (!Platform.isAndroid) return;
    AndroidPermissions.notifications(); // so the "running" notification can show (Android 13+)
    _holders[id] = label;
    _sync();
  }

  static void release(String id) {
    if (!Platform.isAndroid) return;
    if (_holders.remove(id) != null) _sync();
  }

  static void _sync() {
    final text = switch (_holders.length) {
      0 => null,
      1 => '${_holders.values.first} is running',
      final n => '$n tasks are running',
    };
    if (text == _shown) return;
    _shown = text;
    _channel.invokeMethod(text == null ? 'stop' : 'start', {'text': text}).catchError((_) => null);
  }
}
