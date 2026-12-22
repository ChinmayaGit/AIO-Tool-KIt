import 'dart:convert';
import 'dart:io';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';
import '../models/installed_app.dart';

class StorageService {
  final Directory? customBaseDir;

  StorageService({this.customBaseDir});

  Future<Directory> getBaseDirectory() async {
    final custom = customBaseDir;
    if (custom != null) {
      if (!await custom.exists()) {
        await custom.create(recursive: true);
      }
      return custom;
    }

    final docDir = await getApplicationDocumentsDirectory();
    if (Platform.isIOS) {
      // iOS shows Documents in the Files app (that is where saved files go), so Toolkit's own
      // data lives in Application Support instead. Older builds kept it in Documents.
      final support = Directory(p.join((await getApplicationSupportDirectory()).path, 'Toolkit'));
      final old = Directory(p.join(docDir.path, 'Toolkit'));
      if (!await support.exists()) {
        await support.parent.create(recursive: true);
        if (await old.exists()) {
          await old.rename(support.path);
        } else {
          await support.create(recursive: true);
        }
      }
      return support;
    }
    final webDeckDir = Directory(p.join(docDir.path, 'Toolkit'));

    if (!await webDeckDir.exists()) {
      await webDeckDir.create(recursive: true);
    }
    return webDeckDir;
  }

  Future<Directory> getAppsDirectory() async {
    final baseDir = await getBaseDirectory();
    final appsDir = Directory(p.join(baseDir.path, 'apps'));
    if (!await appsDir.exists()) {
      await appsDir.create(recursive: true);
    }
    return appsDir;
  }

  Future<File> _getRegistryFile() async {
    final baseDir = await getBaseDirectory();
    return File(p.join(baseDir.path, 'apps_registry.json'));
  }

  Future<List<InstalledApp>> loadRegistry() async {
    final file = await _getRegistryFile();
    if (!await file.exists()) {
      return [];
    }
    try {
      final content = await file.readAsString();
      final list = jsonDecode(content) as List<dynamic>;
      return list
          .map((item) => InstalledApp.fromJson(item as Map<String, dynamic>))
          .toList();
    } catch (e) {
      // If corrupted, fallback gracefully
      return [];
    }
  }

  Future<void> saveRegistry(List<InstalledApp> apps) async {
    final file = await _getRegistryFile();
    final jsonString = jsonEncode(apps.map((a) => a.toJson()).toList());
    await file.writeAsString(jsonString, flush: true);
  }

  Future<void> saveOrUpdateApp(InstalledApp app) async {
    final apps = await loadRegistry();
    final index = apps.indexWhere((a) => a.id == app.id);
    if (index >= 0) {
      apps[index] = app;
    } else {
      apps.add(app);
    }
    await saveRegistry(apps);
  }

  Future<void> deleteApp(String appId) async {
    final apps = await loadRegistry();
    final index = apps.indexWhere((a) => a.id == appId);
    if (index >= 0) {
      final app = apps[index];
      // Web shortcuts have no install folder; never delete an empty/relative path.
      if (app.installedPath.trim().isNotEmpty && p.isAbsolute(app.installedPath)) {
        final appDir = Directory(app.installedPath);
        if (await appDir.exists()) {
          await appDir.delete(recursive: true);
        }
      }
      if (app.isWebShortcut && app.localIconPath != null) {
        try {
          await File(app.localIconPath!).delete();
        } catch (_) {}
      }
      apps.removeAt(index);
      await saveRegistry(apps);
    }
  }
}
