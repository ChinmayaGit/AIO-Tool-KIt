// ignore_for_file: prefer_initializing_formals
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:path/path.dart' as p;

import 'manifest.dart';
import 'tools_service.dart';

/// What Toolkit knows about one tracked open-source project.
class UpstreamStatus {
  /// App id, or `tool:<id>` for a helper tool.
  final String key;
  final String name;
  final String repo;
  final String baseline;
  final String? latest;
  final DateTime? publishedAt;
  final String? releaseUrl;
  final DateTime? checkedAt;
  final String? error;

  /// Helper tools are swapped for the new release by Toolkit itself; apps that only
  /// follow a project's features need a developer to port the changes.
  final bool automatic;

  /// Set when Toolkit updated the tool on its own after this release came out.
  final String? autoUpdatedTo;

  const UpstreamStatus({
    required this.key,
    required this.name,
    required this.repo,
    required this.baseline,
    this.latest,
    this.publishedAt,
    this.releaseUrl,
    this.checkedAt,
    this.error,
    this.automatic = false,
    this.autoUpdatedTo,
  });

  /// The project has a release newer than the one the app/tool is built on.
  bool get behind => latest != null && baseline.isNotEmpty && _norm(latest!) != _norm(baseline);

  /// An app that must be updated by hand (it re-implements the project, so code can't be pulled in).
  bool get needsManualUpdate => behind && !automatic;

  static String _norm(String v) => v.trim().toLowerCase().replaceFirst(RegExp(r'^v(?=\d)'), '');

  UpstreamStatus copyWith({String? latest, DateTime? publishedAt, String? releaseUrl, DateTime? checkedAt, String? error, String? baseline, String? autoUpdatedTo, bool clearError = false}) =>
      UpstreamStatus(
        key: key,
        name: name,
        repo: repo,
        baseline: baseline ?? this.baseline,
        latest: latest ?? this.latest,
        publishedAt: publishedAt ?? this.publishedAt,
        releaseUrl: releaseUrl ?? this.releaseUrl,
        checkedAt: checkedAt ?? this.checkedAt,
        error: clearError ? null : (error ?? this.error),
        automatic: automatic,
        autoUpdatedTo: autoUpdatedTo ?? this.autoUpdatedTo,
      );

  Map<String, dynamic> toCache() => {
        'repo': repo,
        if (latest != null) 'latest': latest,
        if (publishedAt != null) 'publishedAt': publishedAt!.toIso8601String(),
        if (releaseUrl != null) 'releaseUrl': releaseUrl,
        if (checkedAt != null) 'checkedAt': checkedAt!.toIso8601String(),
        if (error != null) 'error': error,
        if (autoUpdatedTo != null) 'autoUpdatedTo': autoUpdatedTo,
      };
}

/// The newest release of a GitHub repo (or its newest commit when it publishes no releases).
class UpstreamRelease {
  final String tag;
  final DateTime? publishedAt;
  final String url;
  const UpstreamRelease(this.tag, this.publishedAt, this.url);
}

/// Watches the GitHub projects Toolkit's apps follow (`upstream` in webdeck.json) and the
/// helper tools apps run on. Checks at most once a day, caches results in
/// `<Toolkit>/upstream.json`, updates helper tools by itself, and tells the Store which
/// apps need a manual port because their project moved on.
class UpstreamService extends ChangeNotifier {
  final Future<Directory> Function() _baseDir;
  final http.Client _http;
  final ToolsService? _tools;

  UpstreamService(this._baseDir, {ToolsService? tools, http.Client? httpClient})
      : _tools = tools,
        _http = httpClient ?? http.Client();

  static const checkEvery = Duration(hours: 24);

  /// Helper tools whose GitHub releases Toolkit can install on its own.
  /// Only Toolkit-managed copies are replaced; a system-wide install is the user's to update.
  static const trackedTools = {'yt-dlp': 'yt-dlp/yt-dlp'};

  final Map<String, UpstreamStatus> _status = {};
  Map<String, dynamic> _cache = {};
  bool _checking = false;
  bool _loaded = false;

  bool get checking => _checking;
  UpstreamStatus? forApp(String appId) => _status[appId];
  UpstreamStatus? forTool(String toolId) => _status['tool:$toolId'];
  List<UpstreamStatus> get all => _status.values.toList()..sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));
  List<UpstreamStatus> get manualUpdates => all.where((s) => s.needsManualUpdate).toList();

  DateTime? get lastChecked {
    final t = _cache['checkedAt'];
    return t is String ? DateTime.tryParse(t) : null;
  }

  Future<File> _file() async => File(p.join((await _baseDir()).path, 'upstream.json'));

  Future<void> _load() async {
    if (_loaded) return;
    _loaded = true;
    try {
      final f = await _file();
      if (await f.exists()) _cache = (jsonDecode(await f.readAsString()) as Map).cast<String, dynamic>();
    } catch (_) {
      _cache = {};
    }
  }

  Future<void> _save() async {
    try {
      final f = await _file();
      await f.parent.create(recursive: true);
      await f.writeAsString(jsonEncode({
        'checkedAt': _cache['checkedAt'],
        'items': {for (final e in _status.entries) e.key: e.value.toCache()},
      }));
    } catch (e) {
      debugPrint('Could not save upstream.json: $e');
    }
  }

  /// Registers what to track (apps from the Store catalog, plus helper tools) and fills
  /// in what the last check found. Call [check] afterwards to look for news.
  Future<void> track(Iterable<WebDeckManifest> manifests) async {
    await _load();
    final items = (_cache['items'] as Map?)?.cast<String, dynamic>() ?? const {};
    final next = <String, UpstreamStatus>{};
    UpstreamStatus withCache(UpstreamStatus s) {
      final c = items[s.key];
      if (c is! Map || c['repo'] != s.repo) return s;
      return s.copyWith(
        latest: c['latest'] as String?,
        publishedAt: DateTime.tryParse(c['publishedAt'] as String? ?? ''),
        releaseUrl: c['releaseUrl'] as String?,
        checkedAt: DateTime.tryParse(c['checkedAt'] as String? ?? ''),
        error: c['error'] as String?,
        autoUpdatedTo: c['autoUpdatedTo'] as String?,
      );
    }

    for (final m in manifests) {
      final u = m.upstream;
      if (u == null) continue;
      next[m.id] = withCache(UpstreamStatus(key: m.id, name: m.name, repo: u.repo, baseline: u.baseline, automatic: u.uses == 'code'));
    }
    for (final t in trackedTools.entries) {
      final key = 'tool:${t.key}';
      final prev = _status[key];
      next[key] = withCache(UpstreamStatus(
        key: key,
        name: ToolsService.spec(t.key)?.name ?? t.key,
        repo: t.value,
        baseline: prev?.baseline ?? '',
        automatic: true,
      ));
    }
    _status
      ..clear()
      ..addAll(next);
    notifyListeners();
  }

  /// Looks up each tracked repo's newest release. Skipped when the last check is under
  /// [checkEvery] old, unless [force]. Returns how many projects have moved on.
  Future<int> check({bool force = false}) async {
    await _load();
    if (_checking) return manualUpdates.length;
    final last = lastChecked;
    if (!force && last != null && DateTime.now().difference(last) < checkEvery) {
      await _refreshToolBaselines();
      return manualUpdates.length;
    }
    _checking = true;
    notifyListeners();
    try {
      // One request per repo, even when several apps follow the same project.
      final repos = _status.values.map((s) => s.repo).toSet();
      final found = <String, Object>{};
      await Future.wait(repos.map((r) async {
        try {
          found[r] = await latestRelease(r);
        } catch (e) {
          found[r] = e;
        }
      }));
      final now = DateTime.now();
      for (final key in _status.keys.toList()) {
        final s = _status[key]!;
        final r = found[s.repo];
        _status[key] = r is UpstreamRelease
            ? s.copyWith(latest: r.tag, publishedAt: r.publishedAt, releaseUrl: r.url, checkedAt: now, clearError: true)
            : s.copyWith(checkedAt: now, error: _describe(r));
      }
      // Only remember a successful round, so a network blip retries on the next start.
      if (found.values.any((v) => v is UpstreamRelease)) _cache['checkedAt'] = now.toIso8601String();
      await _refreshToolBaselines();
      await _updateTools();
      await _save();
    } finally {
      _checking = false;
      notifyListeners();
    }
    return manualUpdates.length;
  }

  String _describe(Object? e) {
    if (e is HttpException) return e.message;
    if (e is TimeoutException) return 'GitHub did not answer in time';
    if (e is SocketException) return 'No connection';
    return '$e';
  }

  /// GitHub's latest release; repos without releases fall back to their newest tag, then
  /// their newest commit (shown as its short hash).
  Future<UpstreamRelease> latestRelease(String repo) async {
    final base = 'https://api.github.com/repos/$repo';
    final rel = await _get('$base/releases/latest');
    if (rel.statusCode == 200) {
      final j = jsonDecode(rel.body) as Map<String, dynamic>;
      return UpstreamRelease(j['tag_name'] as String, DateTime.tryParse(j['published_at'] as String? ?? ''), j['html_url'] as String? ?? 'https://github.com/$repo/releases');
    }
    if (rel.statusCode != 404) throw HttpException(_httpError(rel));
    final tags = await _get('$base/tags?per_page=1');
    if (tags.statusCode == 200) {
      final list = jsonDecode(tags.body) as List;
      if (list.isNotEmpty) {
        final t = (list.first as Map)['name'] as String;
        return UpstreamRelease(t, null, 'https://github.com/$repo/releases/tag/$t');
      }
    }
    final commits = await _get('$base/commits?per_page=1');
    if (commits.statusCode != 200) throw HttpException(_httpError(commits));
    final c = (jsonDecode(commits.body) as List).first as Map<String, dynamic>;
    final sha = (c['sha'] as String).substring(0, 7);
    return UpstreamRelease(sha, DateTime.tryParse(((c['commit'] as Map)['committer'] as Map)['date'] as String? ?? ''), 'https://github.com/$repo/commit/$sha');
  }

  Future<http.Response> _get(String url) => _http.get(Uri.parse(url), headers: const {
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'AIO-Tool-Kit-upstream-check',
      }).timeout(const Duration(seconds: 20));

  String _httpError(http.Response r) {
    if (r.statusCode == 403 || r.statusCode == 429) return 'GitHub rate limit reached; try again later';
    if (r.statusCode == 404) return 'Repository not found';
    return 'GitHub returned HTTP ${r.statusCode}';
  }

  /// A tool's baseline is the version installed on this device.
  Future<void> _refreshToolBaselines() async {
    final tools = _tools;
    if (tools == null) return;
    for (final id in trackedTools.keys) {
      final key = 'tool:$id';
      final s = _status[key];
      if (s == null) continue;
      try {
        final st = await tools.status(id, withVersion: true);
        _status[key] = s.copyWith(baseline: st.version ?? '');
      } catch (_) {}
    }
  }

  /// Installs a newer release of each tracked tool when Toolkit manages the tool's copy.
  Future<void> _updateTools() async {
    final tools = _tools;
    if (tools == null) return;
    for (final id in trackedTools.keys) {
      final key = 'tool:$id';
      final s = _status[key];
      if (s == null || !s.behind || tools.isInstalling(id)) continue;
      final st = await tools.status(id);
      if (st.source != 'managed') continue;
      try {
        await tools.install(id);
        final now = await tools.status(id, withVersion: true);
        _status[key] = _status[key]!.copyWith(baseline: now.version ?? s.latest, autoUpdatedTo: s.latest);
      } catch (e) {
        _status[key] = _status[key]!.copyWith(error: 'Automatic update failed: $e');
      }
    }
  }

  @override
  void dispose() {
    _http.close();
    super.dispose();
  }
}
