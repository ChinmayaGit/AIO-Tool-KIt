import '../../runtime/manifest.dart';
import 'backend_requirement.dart';

/// What kind of thing an installed entry is.
enum AppKind {
  /// A Toolkit extension: static files + webdeck.json, using the runtime SDK.
  extension,

  /// A web project installed from GitHub, a zip or a folder.
  webApp,

  /// A saved website that opens in Toolkit's browser view.
  shortcut,
}

class InstalledApp {
  final String id;
  final String name;
  final String description;
  final String version;
  final String repoUrl;
  final String? iconUrl;
  final String? localIconPath;
  final String installedPath;
  final String webRootRelative;
  final String entryHtml;
  final String framework;
  final BackendRequirement? backendRequirement;
  final DateTime installedAt;
  final int sizeBytes;

  /// Present for Toolkit runtime apps (bundles shipping a `webdeck.json`).
  final WebDeckManifest? manifest;

  /// Where the app came from: 'store' for catalog installs, otherwise sideloaded.
  final String source;

  bool get isRuntimeApp => manifest != null;

  bool get isWebShortcut => source == 'shortcut';

  AppKind get kind => isWebShortcut
      ? AppKind.shortcut
      : isRuntimeApp
          ? AppKind.extension
          : AppKind.webApp;

  const InstalledApp({
    required this.id,
    required this.name,
    required this.description,
    required this.version,
    required this.repoUrl,
    this.iconUrl,
    this.localIconPath,
    required this.installedPath,
    this.webRootRelative = '.',
    required this.entryHtml,
    this.framework = 'Web App',
    this.backendRequirement,
    required this.installedAt,
    required this.sizeBytes,
    this.manifest,
    this.source = 'sideload',
  });

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'description': description,
        'version': version,
        'repoUrl': repoUrl,
        'iconUrl': iconUrl,
        'localIconPath': localIconPath,
        'installedPath': installedPath,
        'webRootRelative': webRootRelative,
        'entryHtml': entryHtml,
        'framework': framework,
        'backendRequirement': backendRequirement?.toJson(),
        'installedAt': installedAt.toIso8601String(),
        'sizeBytes': sizeBytes,
        if (manifest != null) 'manifest': manifest!.toJson(),
        'source': source,
      };

  factory InstalledApp.fromJson(Map<String, dynamic> json) {
    return InstalledApp(
      id: json['id'] as String,
      name: json['name'] as String,
      description: json['description'] as String? ?? '',
      version: json['version'] as String? ?? '1.0.0',
      repoUrl: json['repoUrl'] as String? ?? '',
      iconUrl: json['iconUrl'] as String?,
      localIconPath: json['localIconPath'] as String?,
      installedPath: json['installedPath'] as String,
      webRootRelative: json['webRootRelative'] as String? ?? '.',
      entryHtml: json['entryHtml'] as String? ?? 'index.html',
      framework: json['framework'] as String? ?? 'Web App',
      backendRequirement: json['backendRequirement'] != null
          ? BackendRequirement.fromJson(
              json['backendRequirement'] as Map<String, dynamic>,
            )
          : null,
      installedAt: json['installedAt'] != null
          ? DateTime.parse(json['installedAt'] as String)
          : DateTime.now(),
      sizeBytes: (json['sizeBytes'] as num?)?.toInt() ?? 0,
      manifest: _parseManifest(json['manifest']),
      source: json['source'] as String? ?? 'sideload',
    );
  }

  static WebDeckManifest? _parseManifest(Object? raw) {
    if (raw is! Map<String, dynamic>) return null;
    try {
      return WebDeckManifest.fromJson(raw);
    } catch (_) {
      return null;
    }
  }

  InstalledApp copyWith({
    String? id,
    String? name,
    String? description,
    String? version,
    String? repoUrl,
    String? iconUrl,
    String? localIconPath,
    String? installedPath,
    String? webRootRelative,
    String? entryHtml,
    String? framework,
    Object? backendRequirement = _unset,
    DateTime? installedAt,
    int? sizeBytes,
    Object? manifest = _unset,
    String? source,
  }) {
    return InstalledApp(
      id: id ?? this.id,
      name: name ?? this.name,
      description: description ?? this.description,
      version: version ?? this.version,
      repoUrl: repoUrl ?? this.repoUrl,
      iconUrl: iconUrl ?? this.iconUrl,
      localIconPath: localIconPath ?? this.localIconPath,
      installedPath: installedPath ?? this.installedPath,
      webRootRelative: webRootRelative ?? this.webRootRelative,
      entryHtml: entryHtml ?? this.entryHtml,
      framework: framework ?? this.framework,
      backendRequirement: identical(backendRequirement, _unset)
          ? this.backendRequirement
          : backendRequirement as BackendRequirement?,
      installedAt: installedAt ?? this.installedAt,
      sizeBytes: sizeBytes ?? this.sizeBytes,
      manifest: identical(manifest, _unset) ? this.manifest : manifest as WebDeckManifest?,
      source: source ?? this.source,
    );
  }
}

const Object _unset = Object();
