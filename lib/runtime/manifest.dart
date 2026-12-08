import 'dart:convert';
import 'dart:io';

import 'package:path/path.dart' as p;

/// Version of the Toolkit runtime API exposed to apps through `window.webdeck`.
const String kRuntimeApiVersion = '1.0.0';

/// Permissions an app can request in `webdeck.json`.
///
/// Storage (`webdeck.db` / `webdeck.kv`) is always granted and scoped to the app.
class RuntimePermission {
  static const net = 'net';
  static const files = 'files';
  static const notify = 'notify';
  static const jobs = 'jobs';
  static const tools = 'tools';
  static const localnet = 'localnet';
  static const shell = 'shell';
  static const link = 'link';
  static const location = 'location';

  static const all = [net, files, notify, jobs, tools, localnet, shell, link, location];

  static String describe(String permission) {
    switch (permission) {
      case net:
        return 'Fetch web pages and APIs on the internet';
      case files:
        return 'Open files you pick and save files to Downloads/Toolkit';
      case notify:
        return 'Show notifications';
      case jobs:
        return 'Run background checks on a schedule';
      case tools:
        return 'Run helper programs (yt-dlp, ffmpeg, pandoc, LibreOffice)';
      case localnet:
        return 'Connect to servers on this computer and your local network';
      case shell:
        return 'Run any command on this computer (full access to your files)';
      case link:
        return 'Connect with your paired devices and other AIO Tool Kit users (calls, messages, files, clipboard)';
      case location:
        return 'Use your device location (GPS) while the app is open';
      default:
        return permission;
    }
  }
}

/// A background job declared by an app.
class JobSpec {
  final String id;
  final String title;
  final Duration every;
  final String entry;

  const JobSpec({
    required this.id,
    required this.title,
    required this.every,
    this.entry = 'index.html',
  });

  factory JobSpec.fromJson(Map<String, dynamic> json) {
    final id = (json['id'] as String?)?.trim();
    if (id == null || id.isEmpty) {
      throw const FormatException('Job is missing an "id"');
    }
    return JobSpec(
      id: id,
      title: json['title'] as String? ?? id,
      every: parseInterval(json['every'] as String? ?? '6h'),
      entry: json['entry'] as String? ?? 'index.html',
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'title': title,
        'every': formatInterval(every),
        'entry': entry,
      };

  /// Parses "30m", "6h", "1d" style intervals. Minimum is 5 minutes.
  static Duration parseInterval(String raw) {
    final match = RegExp(r'^\s*(\d+)\s*([mhd])\s*$').firstMatch(raw.toLowerCase());
    if (match == null) {
      throw FormatException('Invalid job interval "$raw" (use e.g. 30m, 6h, 1d)');
    }
    final value = int.parse(match.group(1)!);
    final unit = match.group(2)!;
    final duration = switch (unit) {
      'm' => Duration(minutes: value),
      'h' => Duration(hours: value),
      _ => Duration(days: value),
    };
    return duration < const Duration(minutes: 5) ? const Duration(minutes: 5) : duration;
  }

  static String formatInterval(Duration d) {
    if (d.inMinutes % (60 * 24) == 0) return '${d.inDays}d';
    if (d.inMinutes % 60 == 0) return '${d.inHours}h';
    return '${d.inMinutes}m';
  }
}

/// A large asset an app fetches at install time instead of bundling it
/// (e.g. a WebAssembly engine). Archives are verified and unpacked into [target].
class AppResource {
  final String url;
  final String? sha256;
  final String target;
  final String? include;
  final String? strip;

  const AppResource({required this.url, this.sha256, required this.target, this.include, this.strip});

  factory AppResource.fromJson(Map<String, dynamic> j) {
    final url = j['url'] as String? ?? '';
    final target = (j['target'] as String? ?? '').replaceAll('\\', '/');
    if (!url.startsWith('https://')) throw const FormatException('webdeck.json: resource url must be https');
    if (target.isEmpty || target.startsWith('/') || target.split('/').contains('..')) {
      throw const FormatException('webdeck.json: resource target must be a relative folder');
    }
    return AppResource(url: url, sha256: j['sha256'] as String?, target: target, include: j['include'] as String?, strip: j['strip'] as String?);
  }

  Map<String, dynamic> toJson() => {
        'url': url,
        if (sha256 != null) 'sha256': sha256,
        'target': target,
        if (include != null) 'include': include,
        if (strip != null) 'strip': strip,
      };
}

/// The open-source project an app follows (`"upstream"` in webdeck.json). Toolkit checks
/// the repo for newer releases so the Store can show when an app has fallen behind.
class UpstreamInfo {
  /// GitHub `owner/name`.
  final String repo;
  final String license;

  /// The release (tag) the app was last brought in line with.
  final String baseline;

  /// `features`: re-implemented from the project's feature set (copyleft licences, no code
  /// reused), so new releases need a manual port. `code`: the app ships the project's own code.
  final String uses;

  const UpstreamInfo({required this.repo, this.license = '', this.baseline = '', this.uses = 'features'});

  static UpstreamInfo? fromJson(Object? json) {
    if (json is! Map) return null;
    final repo = (json['repo'] as String? ?? '').trim();
    if (!RegExp(r'^[\w.-]+/[\w.-]+$').hasMatch(repo)) return null;
    return UpstreamInfo(
      repo: repo,
      license: json['license'] as String? ?? '',
      baseline: json['baseline'] as String? ?? '',
      uses: json['uses'] == 'code' ? 'code' : 'features',
    );
  }

  String get url => 'https://github.com/$repo';
  String get name => repo.split('/').last;

  Map<String, dynamic> toJson() => {'repo': repo, if (license.isNotEmpty) 'license': license, if (baseline.isNotEmpty) 'baseline': baseline, 'uses': uses};
}

/// Parsed `webdeck.json`. Its presence marks a bundle as a Toolkit runtime app:
/// a static web app that uses the host for storage, network, files and jobs
/// instead of shipping its own backend.
class WebDeckManifest {
  final String id;
  final String name;
  final String version;
  final String description;
  final String category;
  final String icon;
  final String color;
  final String entry;
  final Set<String> permissions;
  final List<JobSpec> jobs;
  final List<String> platforms;

  /// Helper tools the app can't work without (e.g. `yt-dlp`, `ffmpeg`, `python`). Toolkit
  /// downloads them when the app is installed, so nothing large ships with Toolkit itself.
  final List<String> requires;
  final String? author;
  final List<AppResource> resources;
  final UpstreamInfo? upstream;

  const WebDeckManifest({
    required this.id,
    required this.name,
    required this.version,
    this.description = '',
    this.category = 'Utilities',
    this.icon = 'app',
    this.color = '#388BFD',
    this.entry = 'index.html',
    this.permissions = const {},
    this.jobs = const [],
    this.platforms = const [],
    this.requires = const [],
    this.author,
    this.resources = const [],
    this.upstream,
  });

  static const fileName = 'webdeck.json';

  bool has(String permission) => permissions.contains(permission);

  /// True when the app supports the current OS (an empty list means all).
  bool get supportsCurrentPlatform =>
      platforms.isEmpty || platforms.contains(currentPlatformId);

  static String get currentPlatformId {
    if (Platform.isMacOS) return 'macos';
    if (Platform.isWindows) return 'windows';
    if (Platform.isLinux) return 'linux';
    if (Platform.isAndroid) return 'android';
    if (Platform.isIOS) return 'ios';
    return 'unknown';
  }

  factory WebDeckManifest.fromJson(Map<String, dynamic> json) {
    final id = (json['id'] as String?)?.trim();
    final name = (json['name'] as String?)?.trim();
    if (id == null || id.isEmpty) throw const FormatException('webdeck.json: "id" is required');
    if (!RegExp(r'^[a-z0-9][a-z0-9_-]{1,63}$').hasMatch(id)) {
      throw FormatException('webdeck.json: invalid id "$id" (use lowercase letters, digits, - and _)');
    }
    if (name == null || name.isEmpty) throw const FormatException('webdeck.json: "name" is required');

    final rawPerms = (json['permissions'] as List?)?.cast<String>() ?? const <String>[];
    final unknown = rawPerms.where((perm) => !RuntimePermission.all.contains(perm)).toList();
    if (unknown.isNotEmpty) {
      throw FormatException('webdeck.json: unknown permissions ${unknown.join(', ')}');
    }

    return WebDeckManifest(
      id: id,
      name: name,
      version: json['version'] as String? ?? '1.0.0',
      description: json['description'] as String? ?? '',
      category: json['category'] as String? ?? 'Utilities',
      icon: json['icon'] as String? ?? 'app',
      color: json['color'] as String? ?? '#388BFD',
      entry: json['entry'] as String? ?? 'index.html',
      permissions: rawPerms.toSet(),
      jobs: ((json['jobs'] as List?) ?? const [])
          .map((j) => JobSpec.fromJson(j as Map<String, dynamic>))
          .toList(),
      platforms: (json['platforms'] as List?)?.cast<String>() ?? const [],
      requires: (json['requires'] as List?)?.cast<String>() ?? const [],
      author: json['author'] as String?,
      resources: ((json['resources'] as List?) ?? const [])
          .map((r) => AppResource.fromJson(r as Map<String, dynamic>))
          .toList(),
      upstream: UpstreamInfo.fromJson(json['upstream']),
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'version': version,
        'description': description,
        'category': category,
        'icon': icon,
        'color': color,
        'entry': entry,
        'permissions': permissions.toList(),
        'jobs': jobs.map((j) => j.toJson()).toList(),
        'platforms': platforms,
        if (requires.isNotEmpty) 'requires': requires,
        if (author != null) 'author': author,
        if (resources.isNotEmpty) 'resources': resources.map((r) => r.toJson()).toList(),
        if (upstream != null) 'upstream': upstream!.toJson(),
      };

  /// Loads `webdeck.json` from an app directory, or returns null when absent/invalid.
  static Future<WebDeckManifest?> tryLoad(String appDir) async {
    final file = File(p.join(appDir, fileName));
    if (!await file.exists()) return null;
    try {
      return WebDeckManifest.fromJson(
        jsonDecode(await file.readAsString()) as Map<String, dynamic>,
      );
    } catch (_) {
      return null;
    }
  }
}

/// Compares dotted versions ("1.2.10" > "1.2.9"). Non-numeric parts compare as 0.
int compareVersions(String a, String b) {
  List<int> parts(String v) =>
      v.split(RegExp(r'[.+-]')).map((s) => int.tryParse(s) ?? 0).toList();
  final pa = parts(a), pb = parts(b);
  for (var i = 0; i < (pa.length > pb.length ? pa.length : pb.length); i++) {
    final x = i < pa.length ? pa[i] : 0;
    final y = i < pb.length ? pb[i] : 0;
    if (x != y) return x.compareTo(y);
  }
  return 0;
}
