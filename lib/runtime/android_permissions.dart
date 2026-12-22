import 'dart:io';

import 'package:permission_handler/permission_handler.dart';

/// Android runtime permissions, asked for only when a feature needs them, and only on the
/// Android versions that require them (permission_handler maps each one per version and
/// returns at once, without a dialog, where a permission does not apply).
class AndroidPermissions {
  AndroidPermissions._();

  static bool _askedNotifications = false;

  /// Writing to the shared Download folder: needs storage access on Android 10 and older.
  static Future<bool> writeSharedStorage() async {
    if (!Platform.isAndroid) return true;
    try {
      final s = await Permission.storage.request();
      return s.isGranted || s.isLimited;
    } catch (_) {
      return false;
    }
  }

  /// Reading pictures, videos and music in folders the user picked
  /// (READ_MEDIA_* on Android 13+, storage before that).
  static Future<void> readMedia() async {
    if (!Platform.isAndroid) return;
    try {
      await [Permission.photos, Permission.videos, Permission.audio, Permission.storage].request();
    } catch (_) {}
  }

  /// The "task is running" notification (Android 13+ asks once).
  static Future<void> notifications() async {
    if (!Platform.isAndroid || _askedNotifications) return;
    _askedNotifications = true;
    try {
      if (await Permission.notification.isDenied) await Permission.notification.request();
    } catch (_) {}
  }
}
