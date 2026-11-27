import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'package:http/http.dart' as http;
import 'package:path/path.dart' as p;
import '../models/backend_requirement.dart';
import '../models/install_progress.dart';
import '../models/installed_app.dart';
import '../services/archive_extractor_service.dart';
import '../services/backup_service.dart';
import '../services/github_service.dart';
import '../services/local_server_service.dart';
import '../services/storage_service.dart';
import '../../runtime/app_data_store.dart';
import '../../runtime/app_icons.dart';
import '../../runtime/manifest.dart';

class AppRepository {
  final GitHubService _gitHubService;
  final ArchiveExtractorService _extractorService;
  final StorageService _storageService;
  final LocalServerService _serverService;
  final BackupService _backupService;

  AppRepository({
    GitHubService? gitHubService,
    ArchiveExtractorService? extractorService,
    StorageService? storageService,
    LocalServerService? serverService,
    BackupService? backupService,
  })  : _gitHubService = gitHubService ?? GitHubService(),
        _extractorService = extractorService ?? ArchiveExtractorService(),
        _storageService = storageService ?? StorageService(),
        _serverService = serverService ?? LocalServerService(),
        _backupService = backupService ?? BackupService(storageService: storageService);

  /// Per-app runtime storage; cleared when an app is uninstalled.
  AppDataStore? dataStore;

  /// Called when a sideloaded bundle turns out to be a runtime app (downloads its `requires`).
  Future<void> Function(WebDeckManifest manifest)? onRuntimeAppInstalled;

  /// Turns a sideloaded bundle that ships a valid webdeck.json into a runtime app (SDK injected,
  /// no companion server; e.g. a Node project with a Toolkit mode runs on Android), and gives
  /// apps without a usable icon a generated one.
  Future<InstalledApp> _finishSideload(
    InstalledApp app,
    ExtractedBundleInfo info, {
    bool keepName = false,
  }) async {
    var result = app;
    final m = info.runtimeManifest;
    if (m != null) {
      final dir = info.runtimeManifestDir ?? '.';
      result = app.copyWith(
        name: keepName ? app.name : m.name,
        description: m.description.isNotEmpty ? m.description : app.description,
        version: m.version,
        webRootRelative: p.dirname(p.normalize(p.join(dir, m.entry))),
        entryHtml: p.normalize(p.join(dir, m.entry)),
        framework: 'Toolkit App',
        backendRequirement: null,
        manifest: m,
      );
    }
    final icon = result.localIconPath;
    if (icon == null || !File(icon).existsSync()) {
      try {
        final png = m != null
            ? await AppGlyphs.renderPng(m.icon, m.color)
            : await _generatedIcon(result.id);
        final file = File(p.join(result.installedPath, '.webdeck-icon.png'));
        await file.writeAsBytes(png, flush: true);
        result = result.copyWith(localIconPath: file.path);
      } catch (_) {
        // No icon is not fatal: the card falls back to the app's initial.
      }
    }
    return result;
  }

  /// A glyph tile picked from the app id, so each sideloaded app keeps a stable, distinct icon.
  static Future<List<int>> _generatedIcon(String appId) {
    const glyphs = ['app', 'globe', 'code', 'cube', 'flash', 'tool', 'chart', 'note', 'game', 'compass'];
    const colors = ['#2563EB', '#7C3AED', '#DB2777', '#EA580C', '#059669', '#0891B2', '#CA8A04', '#DC2626'];
    final h = appId.codeUnits.fold<int>(17, (a, c) => (a * 31 + c) & 0x7fffffff);
    return AppGlyphs.renderPng(glyphs[h % glyphs.length], colors[(h ~/ glyphs.length) % colors.length]);
  }

  LocalServerService get serverService => _serverService;
  StorageService get storageService => _storageService;
  BackupService get backupService => _backupService;

  Future<List<InstalledApp>> getInstalledApps() async {
    return await _storageService.loadRegistry();
  }

  Future<RunningAppInstance> launchApp(InstalledApp app) async {
    return await _serverService.startAppServer(app);
  }

  Future<void> stopApp(String appId) async {
    await _serverService.stopAppServer(appId);
  }

  bool isAppRunning(String appId) => _serverService.isAppRunning(appId);

  bool isCompanionRunning(String appId) => _serverService.isCompanionRunning(appId);

  List<String> getCompanionLogs(String appId) => _serverService.getCompanionLogs(appId);

  Future<bool> isPortListening(int port) => _serverService.isPortListening(port);

  Future<bool> checkApiHealth(String url) => _serverService.checkApiHealth(url);

  Future<ApiTestResult> testApi(String url, {String method = 'GET'}) =>
      _serverService.testApi(url, method: method);

  Future<void> startCompanionBackend(
    InstalledApp app, {
    BackendRequirement? requirement,
  }) =>
      _serverService.startCompanionBackend(app, requirement: requirement);

  Future<void> stopCompanionBackend(String appId) =>
      _serverService.stopCompanionBackend(appId);

  /// True when a previously saved backend requirement was a false positive or is now satisfied by a compiled build
  bool _isStaleBackendRequirement(BackendRequirement req, Directory appDir) {
    // 1. False positive database without companion script or real file
    if (req.hasDatabase) {
      final hasCompanion = req.requiresPython || req.requiresNode || req.requiresDotnet;
      if (!hasCompanion && (req.databasePath == 'SQLite' || req.databasePath == 'SQL Server' || req.databasePath == null)) {
        return true;
      }
    }

    // 2. Requires Vite dev, but precompiled static output now exists
    if (req.requiresViteDev) {
      final dist1 = File(p.join(appDir.path, 'dist', 'index.html'));
      final dist2 = File(p.join(appDir.path, req.viteProjectDir ?? '', 'dist', 'index.html'));
      final dist3 = File(p.join(appDir.path, 'build', 'web', 'index.html'));
      if (dist1.existsSync() || dist2.existsSync() || dist3.existsSync()) {
        return true;
      }
    }

    final scripts = [
      req.pythonScript,
      req.nodeScript,
      req.dotnetProject,
      req.viteProjectDir,
      req.databasePath,
    ];
    for (final script in scripts) {
      if (script != null &&
          script != 'SQLite' &&
          script != 'SQL Server' &&
          script != '.' &&
          _extractorService.isIgnoredBundlePath(script)) {
        return true;
      }
    }
    return false;
  }

  /// Saves a website as a "web shortcut" that opens in Toolkit's browser view.
  /// [iconPng] is used when the site has no usable icon.
  Future<InstalledApp> addWebShortcut({
    required String name,
    required String url,
    required List<int> fallbackIconPng,
  }) async {
    var uri = Uri.tryParse(url.trim());
    if (uri != null && !uri.hasScheme) uri = Uri.tryParse('https://${url.trim()}');
    if (uri == null || !(uri.scheme == 'http' || uri.scheme == 'https') || uri.host.isEmpty) {
      throw const FormatException('Enter a website address like https://example.com');
    }
    final slug = uri.host.replaceAll(RegExp(r'^www\.'), '').replaceAll(RegExp(r'[^a-z0-9]+'), '-');
    final id = 'web-$slug-${DateTime.now().millisecondsSinceEpoch.toRadixString(36)}';

    final iconsDir = Directory(p.join((await _storageService.getAppsDirectory()).path, '_shortcut_icons'));
    await iconsDir.create(recursive: true);
    final iconFile = File(p.join(iconsDir.path, '$id.png'));
    List<int> icon = fallbackIconPng;
    for (final path in ['/apple-touch-icon.png', '/apple-touch-icon-precomposed.png', '/favicon.ico']) {
      try {
        final res = await http.get(uri.replace(path: path, query: null, fragment: null)).timeout(const Duration(seconds: 6));
        final type = res.headers['content-type'] ?? '';
        if (res.statusCode == 200 && res.bodyBytes.length > 200 && type.startsWith('image/')) {
          icon = res.bodyBytes;
          break;
        }
      } catch (_) {}
    }
    await iconFile.writeAsBytes(icon, flush: true);

    final app = InstalledApp(
      id: id,
      name: name.trim().isEmpty ? uri.host : name.trim(),
      description: uri.toString(),
      version: '1.0',
      repoUrl: uri.toString(),
      localIconPath: iconFile.path,
      installedPath: '',
      entryHtml: uri.toString(),
      framework: 'Web Shortcut',
      installedAt: DateTime.now(),
      sizeBytes: 0,
      source: 'shortcut',
    );
    await _storageService.saveOrUpdateApp(app);
    return app;
  }

  /// Checks if an app has or needs backend requirements detection
  Future<BackendRequirement?> resolveBackendRequirement(InstalledApp app) async {
    if (app.isWebShortcut) return null;
    // Runtime apps never ship their own backend: Toolkit is their backend.
    if (app.isRuntimeApp) return null;
    final targetDir = Directory(app.installedPath);
    if (!await targetDir.exists()) return null;

    final existing = app.backendRequirement;
    if (existing != null &&
        existing.hasRequirements &&
        !_isStaleBackendRequirement(existing, targetDir)) {
      return existing;
    }
    final entities = await targetDir.list(recursive: true).toList();
    final req = await _extractorService.detectBackendRequirements(targetDir, entities);
    // Persist cleared or corrected detection so stale node_modules/sqlite hits don't stick.
    final updated = app.copyWith(backendRequirement: req);
    await _storageService.saveOrUpdateApp(updated);
    return req;
  }

  Future<void> uninstallApp(String appId) async {
    await _serverService.stopAppServer(appId);
    await _storageService.deleteApp(appId);
    await dataStore?.deleteAppData(appId);
  }

  /// Installs (or updates in place) a Toolkit runtime app from its files.
  /// [files] maps bundle-relative paths to bytes and must contain webdeck.json.
  /// App data in `appdata/<id>` is untouched, so updates keep user data.
  Future<InstalledApp> installRuntimeBundle({
    required Map<String, List<int>> files,
    List<int>? iconPng,
    String source = 'store',
  }) async {
    final manifestBytes = files[WebDeckManifest.fileName];
    if (manifestBytes == null) throw StateError('Bundle is missing webdeck.json');
    final manifest = WebDeckManifest.fromJson(
      jsonDecode(utf8.decode(manifestBytes)) as Map<String, dynamic>,
    );
    if (!files.containsKey(manifest.entry)) {
      throw StateError('Bundle is missing its entry page "${manifest.entry}"');
    }

    final appsDir = await _storageService.getAppsDirectory();
    final target = Directory(p.join(appsDir.path, manifest.id));
    final staging = Directory('${target.path}.staging');
    if (await staging.exists()) await staging.delete(recursive: true);
    await staging.create(recursive: true);

    var size = 0;
    for (final entry in files.entries) {
      final rel = p.normalize(entry.key);
      if (p.isAbsolute(rel) || rel.startsWith('..')) {
        throw StateError('Unsafe path in bundle: ${entry.key}');
      }
      final file = File(p.join(staging.path, rel));
      await file.parent.create(recursive: true);
      await file.writeAsBytes(entry.value, flush: true);
      size += entry.value.length;
    }
    String? iconPath;
    if (iconPng != null) {
      final iconFile = File(p.join(staging.path, '.webdeck-icon.png'));
      await iconFile.writeAsBytes(iconPng, flush: true);
      iconPath = p.join(target.path, '.webdeck-icon.png');
    }

    await _serverService.stopAppServer(manifest.id);
    if (await target.exists()) await target.delete(recursive: true);
    await staging.rename(target.path);

    final existing = (await _storageService.loadRegistry()).where((a) => a.id == manifest.id).firstOrNull;
    final app = InstalledApp(
      id: manifest.id,
      name: manifest.name,
      description: manifest.description,
      version: manifest.version,
      repoUrl: '$source://${manifest.id}',
      localIconPath: iconPath,
      installedPath: target.path,
      entryHtml: manifest.entry,
      framework: 'Toolkit App',
      installedAt: existing?.installedAt ?? DateTime.now(),
      sizeBytes: size,
      manifest: manifest,
      source: source,
    );
    await _storageService.saveOrUpdateApp(app);
    return app;
  }

  /// Updates an app's custom display icon from an image file on the user's computer
  Future<InstalledApp> updateAppIcon(String appId, File imageFile) async {
    final apps = await _storageService.loadRegistry();
    final index = apps.indexWhere((a) => a.id == appId);
    if (index < 0) {
      throw Exception('App with ID $appId not found.');
    }

    final app = apps[index];
    final ext = p.extension(imageFile.path).isNotEmpty ? p.extension(imageFile.path) : '.png';
    final targetPath = p.join(app.installedPath, 'custom_icon$ext');

    // Copy to app directory
    await imageFile.copy(targetPath);

    final updatedApp = app.copyWith(localIconPath: targetPath);
    await _storageService.saveOrUpdateApp(updatedApp);
    return updatedApp;
  }

  /// Checks for updates and pulls latest code from the app's repoUrl
  Future<InstalledApp> checkAndUpdateApp(
    String appId, {
    String? token,
    void Function(InstallProgress)? onProgress,
  }) async {
    final apps = await _storageService.loadRegistry();
    final index = apps.indexWhere((a) => a.id == appId);
    if (index < 0) {
      throw Exception('App with ID $appId not found.');
    }

    final app = apps[index];
    if (app.repoUrl.isEmpty || app.repoUrl.startsWith('local://') || app.repoUrl.startsWith('file://')) {
      throw Exception('Cannot update locally imported app from remote repository.');
    }

    await _serverService.stopAppServer(appId);

    return await installFromSource(
      sourceInput: app.repoUrl,
      token: token,
      customName: app.name,
      onProgress: onProgress,
    );
  }

  /// Creates a .zip backup of all apps and database records
  Future<File> createBackup(Directory destinationDir) async {
    return await _backupService.createBackupArchive(destinationDir);
  }

  /// Restores apps from a .zip backup archive
  Future<int> restoreBackup(File backupZipFile) async {
    return await _backupService.restoreFromBackup(backupZipFile);
  }

  /// Installs an application from GitHub repo (release or default branch) or direct release zip URL
  Future<InstalledApp> installFromSource({
    required String sourceInput,
    String? token,
    String? customName,
    void Function(InstallProgress)? onProgress,
  }) async {
    void report(InstallProgress progress) {
      if (onProgress != null) onProgress(progress);
    }

    try {
      final coords = _gitHubService.parseInput(sourceInput);
      String downloadUrl;
      String releaseTag;
      String? releaseDescription;

      if (coords.isDirectZip) {
        downloadUrl = coords.directZipUrl!;
        releaseTag = 'direct';
        report(InstallProgress(
          status: InstallStatus.downloading,
          progress: 0.1,
          message: 'Connecting to direct zip source...',
        ));
      } else {
        report(InstallProgress.resolving('${coords.owner}/${coords.repo}'));
        final release = await _gitHubService.fetchLatestRelease(
          coords.owner,
          coords.repo,
          token: token,
        );

        final zipAsset = release.preferredZipAsset;
        if (zipAsset == null) {
          throw Exception(
            'No web build archives found for ${coords.owner}/${coords.repo}.',
          );
        }

        downloadUrl = zipAsset.browserDownloadUrl;
        releaseTag = release.tagName;
        releaseDescription = release.name.isNotEmpty ? release.name : release.body;
      }

      // Download Asset
      report(InstallProgress.downloading(0.0, '0 MB'));
      final zipBytes = await _gitHubService.downloadAsset(
        downloadUrl,
        token: token,
        onProgress: (received, total) {
          final progressFraction = total > 0 ? (received / total).clamp(0.0, 1.0) : 0.5;
          final receivedMb = (received / (1024 * 1024)).toStringAsFixed(1);
          final totalMb = total > 0 ? (total / (1024 * 1024)).toStringAsFixed(1) : '?';
          report(InstallProgress.downloading(
            progressFraction,
            '$receivedMb MB / $totalMb MB',
          ));
        },
      );

      // Extract to apps/<app_id>/
      report(InstallProgress.extracting());
      final appId = _sanitizeId('${coords.owner}_${coords.repo}');
      final appsDir = await _storageService.getAppsDirectory();
      final targetAppDir = Directory(p.join(appsDir.path, appId));

      final bundleInfo = await _extractorService.extractAndInspect(
        zipBytes: zipBytes,
        targetDir: targetAppDir,
      );

      // Verify and register
      report(InstallProgress.verifying());

      final appName = customName?.trim().isNotEmpty == true
          ? customName!
          : (bundleInfo.manifestName ?? coords.repo);

      final sideloaded = InstalledApp(
        id: appId,
        name: appName,
        description: bundleInfo.manifestDescription ?? releaseDescription ?? 'Installed from $sourceInput',
        version: bundleInfo.manifestVersion ?? releaseTag,
        repoUrl: sourceInput,
        iconUrl: null,
        localIconPath: bundleInfo.localIconPath,
        installedPath: targetAppDir.path,
        webRootRelative: bundleInfo.webRootRelative,
        entryHtml: bundleInfo.entryHtmlRelative,
        framework: bundleInfo.detectedFramework,
        backendRequirement: bundleInfo.backendRequirement,
        installedAt: DateTime.now(),
        sizeBytes: bundleInfo.totalSizeBytes,
      );
      final app = await _finishSideload(sideloaded, bundleInfo, keepName: customName?.trim().isNotEmpty == true);

      await _storageService.saveOrUpdateApp(app);
      report(InstallProgress.completed(app.name));
      if (app.manifest != null) await onRuntimeAppInstalled?.call(app.manifest!);
      return app;
    } catch (e) {
      report(InstallProgress.failed(e.toString()));
      rethrow;
    }
  }

  /// Installs an app from a local .zip file
  Future<InstalledApp> installFromLocalZipFile({
    required File zipFile,
    String? customName,
    void Function(InstallProgress)? onProgress,
  }) async {
    void report(InstallProgress progress) {
      if (onProgress != null) onProgress(progress);
    }

    try {
      report(InstallProgress.extracting());
      final baseName = p.basenameWithoutExtension(zipFile.path);
      final appId = _sanitizeId('local_zip_$baseName');
      final appsDir = await _storageService.getAppsDirectory();
      final targetAppDir = Directory(p.join(appsDir.path, appId));

      final zipBytes = await zipFile.readAsBytes();
      final bundleInfo = await _extractorService.extractAndInspect(
        zipBytes: zipBytes,
        targetDir: targetAppDir,
      );

      report(InstallProgress.verifying());

      final sideloaded = InstalledApp(
        id: appId,
        name: customName?.trim().isNotEmpty == true
            ? customName!
            : (bundleInfo.manifestName ?? baseName),
        description: bundleInfo.manifestDescription ?? 'Local build imported from ${p.basename(zipFile.path)}',
        version: bundleInfo.manifestVersion ?? '1.0.0',
        repoUrl: 'file://${zipFile.path}',
        localIconPath: bundleInfo.localIconPath,
        installedPath: targetAppDir.path,
        webRootRelative: bundleInfo.webRootRelative,
        entryHtml: bundleInfo.entryHtmlRelative,
        framework: bundleInfo.detectedFramework,
        backendRequirement: bundleInfo.backendRequirement,
        installedAt: DateTime.now(),
        sizeBytes: bundleInfo.totalSizeBytes,
      );
      final app = await _finishSideload(sideloaded, bundleInfo, keepName: customName?.trim().isNotEmpty == true);

      await _storageService.saveOrUpdateApp(app);
      report(InstallProgress.completed(app.name));
      if (app.manifest != null) await onRuntimeAppInstalled?.call(app.manifest!);
      return app;
    } catch (e) {
      report(InstallProgress.failed(e.toString()));
      rethrow;
    }
  }

  /// Installs an app by copying a local compiled folder (e.g. dist/, build/web/, out/)
  Future<InstalledApp> installFromLocalDirectory({
    required Directory sourceDir,
    String? customName,
    void Function(InstallProgress)? onProgress,
  }) async {
    void report(InstallProgress progress) {
      if (onProgress != null) onProgress(progress);
    }

    try {
      report(InstallProgress.extracting());
      final folderName = p.basename(sourceDir.path);
      final appId = _sanitizeId('local_dir_$folderName');
      final appsDir = await _storageService.getAppsDirectory();
      final targetAppDir = Directory(p.join(appsDir.path, appId));

      final bundleInfo = await _extractorService.copyDirectoryAndInspect(
        sourceDir: sourceDir,
        targetDir: targetAppDir,
      );

      report(InstallProgress.verifying());

      final sideloaded = InstalledApp(
        id: appId,
        name: customName?.trim().isNotEmpty == true
            ? customName!
            : (bundleInfo.manifestName ?? folderName),
        description: bundleInfo.manifestDescription ?? 'Local build copied from ${sourceDir.path}',
        version: bundleInfo.manifestVersion ?? '1.0.0',
        repoUrl: 'file://${sourceDir.path}',
        localIconPath: bundleInfo.localIconPath,
        installedPath: targetAppDir.path,
        webRootRelative: bundleInfo.webRootRelative,
        entryHtml: bundleInfo.entryHtmlRelative,
        framework: bundleInfo.detectedFramework,
        backendRequirement: bundleInfo.backendRequirement,
        installedAt: DateTime.now(),
        sizeBytes: bundleInfo.totalSizeBytes,
      );
      final app = await _finishSideload(sideloaded, bundleInfo, keepName: customName?.trim().isNotEmpty == true);

      await _storageService.saveOrUpdateApp(app);
      report(InstallProgress.completed(app.name));
      if (app.manifest != null) await onRuntimeAppInstalled?.call(app.manifest!);
      return app;
    } catch (e) {
      report(InstallProgress.failed(e.toString()));
      rethrow;
    }
  }

  /// Installs a local static web app bundle directly from memory (for demo)
  Future<InstalledApp> installFromBytes({
    required String appId,
    required String name,
    required String version,
    required String description,
    required Uint8List zipBytes,
    void Function(InstallProgress)? onProgress,
  }) async {
    void report(InstallProgress progress) {
      if (onProgress != null) onProgress(progress);
    }

    try {
      report(InstallProgress.extracting());
      final safeId = _sanitizeId(appId);
      final appsDir = await _storageService.getAppsDirectory();
      final targetAppDir = Directory(p.join(appsDir.path, safeId));

      final bundleInfo = await _extractorService.extractAndInspect(
        zipBytes: zipBytes,
        targetDir: targetAppDir,
      );

      report(InstallProgress.verifying());

      final demo = InstalledApp(
        id: safeId,
        name: bundleInfo.manifestName ?? name,
        description: bundleInfo.manifestDescription ?? description,
        version: bundleInfo.manifestVersion ?? version,
        repoUrl: 'local://$safeId',
        localIconPath: bundleInfo.localIconPath,
        installedPath: targetAppDir.path,
        webRootRelative: bundleInfo.webRootRelative,
        entryHtml: bundleInfo.entryHtmlRelative,
        framework: bundleInfo.detectedFramework,
        backendRequirement: bundleInfo.backendRequirement,
        installedAt: DateTime.now(),
        sizeBytes: bundleInfo.totalSizeBytes,
      );
      final app = await _finishSideload(demo, bundleInfo);

      await _storageService.saveOrUpdateApp(app);
      report(InstallProgress.completed(app.name));
      if (app.manifest != null) await onRuntimeAppInstalled?.call(app.manifest!);
      return app;
    } catch (e) {
      report(InstallProgress.failed(e.toString()));
      rethrow;
    }
  }

  String _sanitizeId(String input) {
    return input.toLowerCase().replaceAll(RegExp(r'[^a-z0-9_-]'), '_');
  }
}
