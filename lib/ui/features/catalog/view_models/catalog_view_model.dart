import 'dart:io';
import 'package:flutter/foundation.dart';
import '../../../../data/models/backend_requirement.dart';
import '../../../../data/models/install_progress.dart';
import '../../../../data/models/installed_app.dart';
import '../../../../data/repositories/app_repository.dart';
import '../../../../data/services/demo_apps_factory.dart';
import '../../../../data/services/local_server_service.dart';
import '../../../../runtime/settings_service.dart';

enum ViewMode {
  grid,
  list,
  iconOnly,
}

/// Home filter shown in the app bar.
enum HomeFilter { all, running, extensions, webApps, shortcuts }

enum AppSortOption {
  nameAsc,
  nameDesc,
  dateNewest,
  dateOldest,
  sizeLargest,
}

class CatalogViewModel extends ChangeNotifier {
  final AppRepository _repository;
  final SettingsService? _settings;

  List<InstalledApp> _apps = [];
  bool _isLoading = false;
  bool _isInstalling = false;
  InstallProgress? _currentInstallProgress;
  String _searchQuery = '';
  String? _errorMessage;
  InstalledApp? _lastInstalledApp;

  ViewMode _viewMode = ViewMode.grid;
  AppSortOption _sortOption = AppSortOption.dateNewest;
  String? _selectedFramework;
  bool _onlyRunning = false;
  HomeFilter _filter = HomeFilter.all;

  CatalogViewModel(this._repository, {this._settings}) {
    final s = _settings;
    if (s != null) {
      _viewMode = ViewMode.values.asNameMap()[s.ui<String>('home.view')] ?? _viewMode;
      _sortOption = AppSortOption.values.asNameMap()[s.ui<String>('home.sort')] ?? _sortOption;
      _filter = HomeFilter.values.asNameMap()[s.ui<String>('home.filter')] ?? _filter;
      _onlyRunning = _filter == HomeFilter.running;
    }
    loadApps();
  }

  HomeFilter get filter => _filter;

  void setFilter(HomeFilter f) {
    _filter = f;
    _onlyRunning = f == HomeFilter.running;
    _settings?.setUi('home.filter', f.name);
    notifyListeners();
  }

  int countFor(HomeFilter f) => switch (f) {
        HomeFilter.all => _apps.length,
        HomeFilter.running => runningCount,
        HomeFilter.extensions => _apps.where((a) => a.kind == AppKind.extension).length,
        HomeFilter.webApps => _apps.where((a) => a.kind == AppKind.webApp).length,
        HomeFilter.shortcuts => _apps.where((a) => a.kind == AppKind.shortcut).length,
      };

  List<InstalledApp> get apps => _apps;
  bool get isLoading => _isLoading;
  bool get isInstalling => _isInstalling;
  InstallProgress? get currentInstallProgress => _currentInstallProgress;
  String get searchQuery => _searchQuery;
  String? get errorMessage => _errorMessage;
  InstalledApp? get lastInstalledApp => _lastInstalledApp;

  ViewMode get viewMode => _viewMode;
  AppSortOption get sortOption => _sortOption;
  String? get selectedFramework => _selectedFramework;
  bool get onlyRunning => _onlyRunning;

  List<InstalledApp> get filteredApps {
    var result = List<InstalledApp>.from(_apps);

    // 1. Search Query
    if (_searchQuery.trim().isNotEmpty) {
      final q = _searchQuery.toLowerCase();
      result = result.where((app) {
        return app.name.toLowerCase().contains(q) ||
            app.description.toLowerCase().contains(q) ||
            app.framework.toLowerCase().contains(q) ||
            app.repoUrl.toLowerCase().contains(q);
      }).toList();
    }

    // 2. Framework Filter
    if (_selectedFramework != null && _selectedFramework != 'All') {
      result = result.where((app) => app.framework == _selectedFramework).toList();
    }

    // 3. Type / running filter
    switch (_filter) {
      case HomeFilter.all:
        break;
      case HomeFilter.running:
        result = result.where((app) => isAppRunning(app.id)).toList();
      case HomeFilter.extensions:
        result = result.where((app) => app.kind == AppKind.extension).toList();
      case HomeFilter.webApps:
        result = result.where((app) => app.kind == AppKind.webApp).toList();
      case HomeFilter.shortcuts:
        result = result.where((app) => app.kind == AppKind.shortcut).toList();
    }

    // 4. Sorting
    result.sort((a, b) {
      switch (_sortOption) {
        case AppSortOption.nameAsc:
          return a.name.toLowerCase().compareTo(b.name.toLowerCase());
        case AppSortOption.nameDesc:
          return b.name.toLowerCase().compareTo(a.name.toLowerCase());
        case AppSortOption.dateNewest:
          return b.installedAt.compareTo(a.installedAt);
        case AppSortOption.dateOldest:
          return a.installedAt.compareTo(b.installedAt);
        case AppSortOption.sizeLargest:
          return b.sizeBytes.compareTo(a.sizeBytes);
      }
    });

    return result;
  }

  List<String> get availableFrameworks {
    final set = {'All'};
    for (final app in _apps) {
      set.add(app.framework);
    }
    return set.toList();
  }

  int get runningCount => _repository.serverService.activeInstances.length;

  bool isAppRunning(String appId) => _repository.serverService.isAppRunning(appId);

  RunningAppInstance? getAppInstance(String appId) =>
      _repository.serverService.getInstance(appId);

  String get totalStorageFormatted {
    final totalBytes = _apps.fold<int>(0, (sum, a) => sum + a.sizeBytes);
    if (totalBytes < 1024 * 1024) {
      return '${(totalBytes / 1024).toStringAsFixed(1)} KB';
    }
    return '${(totalBytes / (1024 * 1024)).toStringAsFixed(1)} MB';
  }

  void setViewMode(ViewMode mode) {
    _viewMode = mode;
    _settings?.setUi('home.view', mode.name);
    notifyListeners();
  }

  void setSortOption(AppSortOption option) {
    _sortOption = option;
    _settings?.setUi('home.sort', option.name);
    notifyListeners();
  }

  void setSelectedFramework(String? framework) {
    _selectedFramework = framework;
    notifyListeners();
  }

  void toggleOnlyRunning() {
    _onlyRunning = !_onlyRunning;
    _filter = _onlyRunning ? HomeFilter.running : HomeFilter.all;
    _settings?.setUi('home.filter', _filter.name);
    notifyListeners();
  }

  void setSearchQuery(String query) {
    _searchQuery = query;
    notifyListeners();
  }

  Future<void> loadApps() async {
    _isLoading = true;
    _errorMessage = null;
    notifyListeners();

    try {
      _apps = await _repository.getInstalledApps();
    } catch (e) {
      _errorMessage = 'Failed to load installed apps: $e';
    } finally {
      _isLoading = false;
      notifyListeners();
    }
  }

  Future<bool> installFromSource({
    required String sourceUrl,
    String? token,
    String? customName,
  }) async {
    _isInstalling = true;
    _errorMessage = null;
    _currentInstallProgress = InstallProgress.resolving(sourceUrl);
    notifyListeners();

    try {
      _lastInstalledApp = await _repository.installFromSource(
        sourceInput: sourceUrl,
        token: token,
        customName: customName,
        onProgress: (progress) {
          _currentInstallProgress = progress;
          notifyListeners();
        },
      );
      await loadApps();
      return true;
    } catch (e) {
      _errorMessage = e.toString();
      _currentInstallProgress = InstallProgress.failed(e.toString());
      notifyListeners();
      return false;
    } finally {
      _isInstalling = false;
      notifyListeners();
    }
  }

  Future<bool> installFromLocalZipFile({
    required File zipFile,
    String? customName,
  }) async {
    _isInstalling = true;
    _errorMessage = null;
    _currentInstallProgress = const InstallProgress(
      status: InstallStatus.extracting,
      progress: 0.3,
      message: 'Extracting and inspecting local .zip bundle...',
    );
    notifyListeners();

    try {
      _lastInstalledApp = await _repository.installFromLocalZipFile(
        zipFile: zipFile,
        customName: customName,
        onProgress: (progress) {
          _currentInstallProgress = progress;
          notifyListeners();
        },
      );
      await loadApps();
      return true;
    } catch (e) {
      _errorMessage = e.toString();
      _currentInstallProgress = InstallProgress.failed(e.toString());
      notifyListeners();
      return false;
    } finally {
      _isInstalling = false;
      notifyListeners();
    }
  }

  Future<bool> installFromLocalDirectory({
    required Directory directory,
    String? customName,
  }) async {
    _isInstalling = true;
    _errorMessage = null;
    _currentInstallProgress = const InstallProgress(
      status: InstallStatus.extracting,
      progress: 0.3,
      message: 'Importing and copying local build folder...',
    );
    notifyListeners();

    try {
      _lastInstalledApp = await _repository.installFromLocalDirectory(
        sourceDir: directory,
        customName: customName,
        onProgress: (progress) {
          _currentInstallProgress = progress;
          notifyListeners();
        },
      );
      await loadApps();
      return true;
    } catch (e) {
      _errorMessage = e.toString();
      _currentInstallProgress = InstallProgress.failed(e.toString());
      notifyListeners();
      return false;
    } finally {
      _isInstalling = false;
      notifyListeners();
    }
  }

  Future<bool> updateAppIcon(String appId, File imageFile) async {
    try {
      await _repository.updateAppIcon(appId, imageFile);
      await loadApps();
      return true;
    } catch (e) {
      _errorMessage = e.toString();
      notifyListeners();
      return false;
    }
  }

  Future<bool> checkAndUpdateApp(String appId) async {
    _isInstalling = true;
    _errorMessage = null;
    _currentInstallProgress = const InstallProgress(
      status: InstallStatus.resolvingRelease,
      progress: 0.2,
      message: 'Checking and updating app from source...',
    );
    notifyListeners();

    try {
      await _repository.checkAndUpdateApp(
        appId,
        onProgress: (progress) {
          _currentInstallProgress = progress;
          notifyListeners();
        },
      );
      await loadApps();
      return true;
    } catch (e) {
      _errorMessage = e.toString();
      _currentInstallProgress = InstallProgress.failed(e.toString());
      notifyListeners();
      return false;
    } finally {
      _isInstalling = false;
      notifyListeners();
    }
  }

  Future<File> exportBackup(Directory destinationDir) async {
    return await _repository.createBackup(destinationDir);
  }

  Future<int> restoreBackup(File backupZipFile) async {
    final count = await _repository.restoreBackup(backupZipFile);
    await loadApps();
    return count;
  }

  Future<bool> installDemoApp() async {
    _isInstalling = true;
    _errorMessage = null;
    _currentInstallProgress = const InstallProgress(
      status: InstallStatus.extracting,
      progress: 0.5,
      message: 'Generating and unpacking built-in Neon Arcade demo...',
    );
    notifyListeners();

    try {
      final zipBytes = DemoAppsFactory.createArcadeDemoZip();
      _lastInstalledApp = await _repository.installFromBytes(
        appId: 'neon_arcade_2048',
        name: 'Neon Arcade 2048',
        version: '1.0.4',
        description: 'An offline mini retro web game built directly into Toolkit.',
        zipBytes: zipBytes,
        onProgress: (progress) {
          _currentInstallProgress = progress;
          notifyListeners();
        },
      );
      await loadApps();
      return true;
    } catch (e) {
      _errorMessage = e.toString();
      _currentInstallProgress = InstallProgress.failed(e.toString());
      notifyListeners();
      return false;
    } finally {
      _isInstalling = false;
      notifyListeners();
    }
  }

  Future<InstalledApp> addWebShortcut({required String name, required String url, required List<int> fallbackIconPng}) async {
    final app = await _repository.addWebShortcut(name: name, url: url, fallbackIconPng: fallbackIconPng);
    await loadApps();
    return app;
  }

  Future<RunningAppInstance> launchApp(InstalledApp app) async {
    final instance = await _repository.launchApp(app);
    notifyListeners();
    return instance;
  }

  Future<void> stopApp(String appId) async {
    await _repository.stopApp(appId);
    notifyListeners();
  }

  Future<bool> isPortListening(int port) => _repository.isPortListening(port);

  Future<bool> checkApiHealth(String url) => _repository.checkApiHealth(url);

  Future<ApiTestResult> testApi(String url, {String method = 'GET'}) =>
      _repository.testApi(url, method: method);

  Future<BackendRequirement?> resolveBackendRequirement(InstalledApp app) async {
    final req = await _repository.resolveBackendRequirement(app);
    final index = _apps.indexWhere((a) => a.id == app.id);
    if (index >= 0) {
      final current = _apps[index].backendRequirement;
      final changed = (req == null && current != null) ||
          (req != null &&
              (current == null ||
                  current.toJson().toString() != req.toJson().toString()));
      if (changed) {
        _apps[index] = _apps[index].copyWith(backendRequirement: req);
        notifyListeners();
      }
    }
    return req;
  }

  bool isCompanionRunning(String appId) => _repository.isCompanionRunning(appId);

  List<String> getCompanionLogs(String appId) => _repository.getCompanionLogs(appId);

  Future<void> startCompanionBackend(
    InstalledApp app, {
    BackendRequirement? requirement,
  }) async {
    await _repository.startCompanionBackend(app, requirement: requirement);
    if (requirement != null && app.backendRequirement == null) {
      final index = _apps.indexWhere((a) => a.id == app.id);
      if (index >= 0) {
        _apps[index] = _apps[index].copyWith(backendRequirement: requirement);
      }
    }
    notifyListeners();
  }

  Future<void> stopCompanionBackend(String appId) async {
    await _repository.stopCompanionBackend(appId);
    notifyListeners();
  }

  Future<void> uninstallApp(String appId) async {
    await _repository.uninstallApp(appId);
    await loadApps();
  }
}
