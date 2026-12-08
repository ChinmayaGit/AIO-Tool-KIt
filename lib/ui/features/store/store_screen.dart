import 'dart:async';
import 'dart:ui';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../data/models/installed_app.dart';
import '../../../runtime/app_icons.dart';
import '../../../runtime/manifest.dart';
import '../../../runtime/settings_service.dart';
import '../../../runtime/store_service.dart';
import '../../../runtime/tools_service.dart';
import '../../../runtime/upstream_service.dart';
import '../../core/theme.dart';
import '../catalog/view_models/catalog_view_model.dart';
import '../shell/app_launcher.dart';
import 'extension_builder_sheet.dart';

enum _StoreView { grid, list, icons }

enum _StoreTab {
  all('All'),
  essentials('Essentials'),
  discover('Discover'),
  connectExplore('Connect & Explore'),
  comingSoon('Coming Soon');

  final String label;
  const _StoreTab(this.label);
}

class _TabSection {
  final String title;
  final List<String> appIds;
  const _TabSection(this.title, this.appIds);
}

const _essentialsSections = [
  _TabSection('Utilities', [
    'pdf-toolkit',
    'image-converter',
    'zip-tool',
    'camscanner',
    'ocr-scanner',
    'font-converter',
    'equation-image',
    'model-converter',
    'password-vault',
    'compass',
  ]),
  _TabSection('Productivity', [
    'notes',
    'resume-builder',
    'bills-tracker',
    'cards-insurance',
    'bookings',
    'invoice-generator',
    'workout',
    'health',
  ]),
  _TabSection('Development', [
    'developer-toolkit',
    'api-client',
    'terminal',
    'database-studio',
    'alpine-host',
  ]),
];

const _discoverSections = [
  _TabSection('Creative', [
    'video-toolkit',
    'audio-converter',
  ]),
  _TabSection('Entertainment', [
    'music',
    'video-player',
    'iptv',
    'radio',
    'movies',
    'books',
    'manga',
    'vedas',
  ]),
  _TabSection('Games', [
    'chess',
    'tic-tac-toe',
    'game-2048',
    'flash-player',
    'games',
    'free-games',
    'game-prices',
  ]),
];

const _connectExploreSections = [
  _TabSection('Connectivity', [
    'calls',
    'messages',
    'nearby-share',
    'screen-share',
    'clipboard-sync',
    'file-transfer',
    'network-monitor',
  ]),
  _TabSection('Shopping & Finance', [
    'price-tracker',
    'free-apps',
  ]),
  _TabSection('Downloads', [
    'media-downloader',
    'audio-downloader',
    'torrent-downloader',
  ]),
  _TabSection('Monitoring', [
    'ticket-watcher',
  ]),
];

class StoreScreen extends StatefulWidget {
  const StoreScreen({super.key});

  @override
  State<StoreScreen> createState() => _StoreScreenState();
}

class _StoreScreenState extends State<StoreScreen> {
  String _query = '';
  String? _category;
  _StoreTab _tab = _StoreTab.all;

  /// Most recent install/update, surfaced in the app bar instead of a sticky snackbar.
  InstalledApp? _recent;
  bool _recentWasUpdate = false;
  Timer? _recentTimer;

  @override
  void initState() {
    super.initState();
    final settings = context.read<SettingsService>();
    _category = settings.ui<String>('store.category');
    final savedTab = settings.ui<String>('store.tab');
    if (savedTab != null) {
      _tab = _StoreTab.values.firstWhere(
        (t) => t.name == savedTab,
        orElse: () => _StoreTab.all,
      );
    }
  }

  void _setCategory(String? c) {
    setState(() => _category = c);
    context.read<SettingsService>().setUi('store.category', c);
  }

  void _setTab(_StoreTab t) {
    setState(() {
      _tab = t;
      if (_category != null) _category = null;
    });
    final settings = context.read<SettingsService>();
    settings.setUi('store.tab', t == _StoreTab.all ? null : t.name);
    settings.setUi('store.category', null);
  }

  @override
  void dispose() {
    _recentTimer?.cancel();
    super.dispose();
  }

  void _showRecent(InstalledApp app, {required bool update}) {
    _recentTimer?.cancel();
    setState(() {
      _recent = app;
      _recentWasUpdate = update;
    });
    _recentTimer = Timer(const Duration(seconds: 8), () {
      if (mounted) setState(() => _recent = null);
    });
  }

  void _clearRecent() {
    _recentTimer?.cancel();
    setState(() => _recent = null);
  }

  @override
  Widget build(BuildContext context) {
    final store = context.watch<StoreService>();
    final catalog = context.watch<CatalogViewModel>();
    final settings = context.watch<SettingsService>();
    final view = _StoreView.values.firstWhere(
      (v) => v.name == settings.storeView,
      orElse: () => _StoreView.grid,
    );
    // List view is always vertical, so it never needs squeezing.
    final squeeze = settings.storeSqueeze || view == _StoreView.list;
    final installed = {for (final a in catalog.apps) a.id: a};
    final browsingAll =
        _tab == _StoreTab.all && _category == null && _query.isEmpty;

    bool matchesQuery(StoreEntry e) {
      if (_query.isEmpty) return true;
      final q = _query.toLowerCase();
      final m = e.manifest;
      return m.name.toLowerCase().contains(q) ||
          m.description.toLowerCase().contains(q) ||
          m.category.toLowerCase().contains(q);
    }

    final entries =
        store.entries.where((e) {
          if (_category != null && e.manifest.category != _category) return false;
          return matchesQuery(e);
        }).toList()..sort((a, b) {
          if (a.featured != b.featured) return a.featured ? -1 : 1;
          return a.manifest.name.compareTo(b.manifest.name);
        });

    final updates = store.entries.where((e) {
      final app = installed[e.id];
      return app != null &&
          compareVersions(e.manifest.version, app.version) > 0;
    }).toList();

    Widget item(StoreEntry e) {
      final args = (
        installed: installed[e.id],
        installing: store.isInstalling(e.id),
        onDetails: () => _showDetails(context, e),
        onInstall: () => _install(context, e),
        onOpen: () => openRuntimeApp(context, catalog, installed[e.id]!),
      );
      return switch (view) {
        _StoreView.grid => _AppTile(
          entry: e,
          installed: args.installed,
          installing: args.installing,
          onDetails: args.onDetails,
          onInstall: args.onInstall,
          onOpen: args.onOpen,
        ),
        _StoreView.list => _ListRow(
          entry: e,
          installed: args.installed,
          installing: args.installing,
          onDetails: args.onDetails,
          onInstall: args.onInstall,
          onOpen: args.onOpen,
        ),
        _StoreView.icons => _IconTile(
          entry: e,
          installed: args.installed,
          installing: args.installing,
          onDetails: args.onDetails,
        ),
      };
    }

    // Size of one item for the current view: (width, height).
    final itemSize = switch (view) {
      _StoreView.grid => (250.0, 150.0),
      _StoreView.list => (520.0, 72.0),
      _StoreView.icons => (104.0, 118.0),
    };

    Widget section(List<Widget> tiles, {(double, double)? size}) =>
        _row(tiles, size ?? itemSize, squeeze: squeeze);

    final featured = store.entries.where((e) => e.featured).toList();
    final mine = store.entries
        .where((e) => installed.containsKey(e.id))
        .toList();

    return Scaffold(
      body: Stack(
        children: [
          RefreshIndicator(
            onRefresh: store.refresh,
            child: CustomScrollView(
              slivers: [
                _appBar(
                  context,
                  view: view,
                  squeeze: settings.storeSqueeze,
                  settings: settings,
                  updates: updates,
                  store: store,
                  catalog: catalog,
                ),
                SliverToBoxAdapter(
                  child: _Hero(
                    appCount: store.entries.length,
                    categoryCount: store.categories.length,
                    installedCount: mine.length,
                    query: _query,
                    onSearch: (v) => setState(() => _query = v.trim()),
                  ),
                ),
                if (_category != null)
                  SliverToBoxAdapter(
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(20, 10, 20, 4),
                      child: Align(
                        alignment: Alignment.centerLeft,
                        child: Chip(
                          label: Text('Category: $_category'),
                          onDeleted: () => _setCategory(null),
                          deleteIcon: const Icon(Icons.close, size: 14),
                        ),
                      ),
                    ),
                  ),
            for (final err in store.catalogErrors.entries)
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(20, 8, 20, 0),
                  child: Text(
                    'Could not load catalog ${err.key}: ${err.value}',
                    style: const TextStyle(
                      color: WebDeckTheme.accentRed,
                      fontSize: 12,
                    ),
                  ),
                ),
              ),
            if (store.loading && store.entries.isEmpty)
              const SliverFillRemaining(
                child: Center(child: CircularProgressIndicator()),
              )
            else if (browsingAll) ...[
              // ---- Browse: categories, featured, rows per category, coming soon.
              // Categories: one row of icon + name pills (never squeezed).
              const SliverToBoxAdapter(child: SizedBox(height: 14)),
              SliverToBoxAdapter(
                child: SizedBox(
                  height: 40,
                  child: ListView.separated(
                    padding: const EdgeInsets.symmetric(horizontal: 20),
                    scrollDirection: Axis.horizontal,
                    itemCount: store.categories.length,
                    separatorBuilder: (_, _) => const SizedBox(width: 8),
                    itemBuilder: (_, i) {
                      final c = store.categories[i];
                      return _CategoryPill(
                        category: store.category(c),
                        count: store.entries
                            .where((e) => e.manifest.category == c)
                            .length,
                        onTap: () => _setCategory(c),
                      );
                    },
                  ),
                ),
              ),
              if (featured.isNotEmpty) ...[
                _sectionTitle('Featured'),
                SliverToBoxAdapter(
                  child: _FeaturedCarousel(
                    cards: [
                      for (final f in featured)
                        _FeaturedCard(
                          entry: f,
                          installed: installed[f.id],
                          installing: store.isInstalling(f.id),
                          onDetails: () => _showDetails(context, f),
                          onInstall: () => _install(context, f),
                          onOpen: () => openRuntimeApp(
                            context,
                            catalog,
                            installed[f.id]!,
                          ),
                        ),
                    ],
                  ),
                ),
              ],
              // if (mine.isNotEmpty) ...[
              //   _sectionTitle(
              //     'Your apps',
              //     trailing: '${mine.length} installed',
              //   ),
              //   section([for (final e in mine) item(e)]),
              // ],
              for (final cat in store.categories) ...[
                _sectionTitle(
                  cat,
                  category: store.category(cat),
                  onSeeAll: () => _setCategory(cat),
                ),
                section([
                  for (final e in entries.where(
                    (e) => e.manifest.category == cat,
                  ))
                    item(e),
                ]),
              ],
              if (store.upcoming.isNotEmpty) ...[
                _sectionTitle('Coming soon', trailing: 'In development'),
                _row(
                  [for (final u in store.upcoming) _UpcomingTile(upcoming: u)],
                  (250, 150),
                  squeeze: squeeze,
                ),
              ],
              const SliverToBoxAdapter(child: SizedBox(height: 40)),
            ] else if (_category == null && _tab == _StoreTab.comingSoon) ...[
              ...() {
                final q = _query.toLowerCase();
                final filteredUpcoming = _query.isEmpty
                    ? store.upcoming
                    : store.upcoming
                          .where(
                            (u) =>
                                u.name.toLowerCase().contains(q) ||
                                u.category.toLowerCase().contains(q) ||
                                u.description.toLowerCase().contains(q),
                          )
                          .toList();
                if (filteredUpcoming.isEmpty) {
                  return <Widget>[
                    SliverFillRemaining(
                      hasScrollBody: false,
                      child: Center(
                        child: Text(
                          _query.isEmpty
                              ? 'No upcoming apps right now.'
                              : 'No upcoming apps match.',
                          style: const TextStyle(
                            color: WebDeckTheme.textSecondary,
                          ),
                        ),
                      ),
                    ),
                  ];
                }
                return <Widget>[
                  _sectionTitle(
                    'Coming soon',
                    trailing: '${filteredUpcoming.length} in development',
                  ),
                  _row(
                    [
                      for (final u in filteredUpcoming)
                        _UpcomingTile(upcoming: u),
                    ],
                    (250, 150),
                    squeeze: true,
                  ),
                  const SliverToBoxAdapter(child: SizedBox(height: 40)),
                ];
              }(),
            ] else if (_category == null &&
                (_tab == _StoreTab.essentials ||
                    _tab == _StoreTab.discover ||
                    _tab == _StoreTab.connectExplore)) ...[
              ...() {
                final byId = {for (final e in store.entries) e.id: e};
                final sections = switch (_tab) {
                  _StoreTab.essentials => _essentialsSections,
                  _StoreTab.discover => _discoverSections,
                  _StoreTab.connectExplore => _connectExploreSections,
                  _ => const <_TabSection>[],
                };
                final slivers = <Widget>[];
                if (_tab == _StoreTab.essentials && _query.isEmpty) {
                  slivers.add(
                    const SliverToBoxAdapter(
                      child: Padding(
                        padding: EdgeInsets.fromLTRB(20, 14, 20, 0),
                        child: Text(
                          'Core apps',
                          style: TextStyle(
                            color: WebDeckTheme.textSecondary,
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                            letterSpacing: 0.3,
                          ),
                        ),
                      ),
                    ),
                  );
                }
                for (final sec in sections) {
                  final secEntries = [
                    for (final id in sec.appIds)
                      if (byId[id] != null && matchesQuery(byId[id]!))
                        byId[id]!,
                  ];
                  if (secEntries.isEmpty) continue;
                  slivers.add(
                    _sectionTitle(
                      sec.title,
                      trailing:
                          '${secEntries.length} app${secEntries.length == 1 ? '' : 's'}',
                    ),
                  );
                  slivers.add(section([for (final e in secEntries) item(e)]));
                }
                if (slivers.isEmpty ||
                    (_tab == _StoreTab.essentials &&
                        _query.isEmpty &&
                        slivers.length == 1)) {
                  return <Widget>[
                    const SliverFillRemaining(
                      hasScrollBody: false,
                      child: Center(
                        child: Text(
                          'No apps match.',
                          style: TextStyle(color: WebDeckTheme.textSecondary),
                        ),
                      ),
                    ),
                  ];
                }
                slivers.add(const SliverToBoxAdapter(child: SizedBox(height: 40)));
                return slivers;
              }(),
            ] else ...[
              // ---- Filtered: a category or a search in All.
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 14, 20, 4),
                  child: Row(
                    children: [
                      IconButton(
                        tooltip: 'Back to Store',
                        onPressed: () {
                          setState(() => _query = '');
                          _setCategory(null);
                        },
                        icon: const Icon(Icons.arrow_back),
                      ),
                      if (_category != null) ...[
                        AppGlyphTile(
                          glyph: store.category(_category!).icon,
                          color: store.category(_category!).color,
                          size: 30,
                        ),
                        const SizedBox(width: 10),
                      ],
                      Expanded(
                        child: Text(
                          _category ?? 'Results for “$_query”',
                          style: const TextStyle(
                            fontSize: 20,
                            fontWeight: FontWeight.w700,
                          ),
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      Text(
                        '${entries.length} app${entries.length == 1 ? '' : 's'}',
                        style: const TextStyle(
                          color: WebDeckTheme.textSecondary,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              if (entries.isEmpty)
                const SliverFillRemaining(
                  hasScrollBody: false,
                  child: Center(
                    child: Text(
                      'No apps match.',
                      style: TextStyle(color: WebDeckTheme.textSecondary),
                    ),
                  ),
                )
              else if (view == _StoreView.grid)
                _grid(context, entries, installed, store, catalog, bottom: 32)
              else ...[
                _row(
                  [for (final e in entries) item(e)],
                  itemSize,
                  squeeze: true,
                ),
                const SliverToBoxAdapter(child: SizedBox(height: 32)),
              ],
            ],
                const SliverToBoxAdapter(child: SizedBox(height: 96)),
              ],
            ),
          ),
          Positioned(
            left: 16,
            right: 16,
            bottom: 16,
            child: SafeArea(
              top: false,
              child: Center(
                child: _FloatingStoreTabs(
                  selected: _tab,
                  onSelected: _setTab,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _appBar(
    BuildContext context, {
    required _StoreView view,
    required bool squeeze,
    required SettingsService settings,
    required List<StoreEntry> updates,
    required StoreService store,
    required CatalogViewModel catalog,
  }) {
    final narrow = MediaQuery.sizeOf(context).width < 600;
    final recent = _recent;

    Widget viewToggle() => SegmentedButton<_StoreView>(
      showSelectedIcon: false,
      style: const ButtonStyle(visualDensity: VisualDensity.compact),
      segments: const [
        ButtonSegment(
          value: _StoreView.grid,
          icon: Icon(Icons.grid_view_rounded, size: 18),
          tooltip: 'Grid',
        ),
        ButtonSegment(
          value: _StoreView.list,
          icon: Icon(Icons.view_list_rounded, size: 18),
          tooltip: 'List',
        ),
        ButtonSegment(
          value: _StoreView.icons,
          icon: Icon(Icons.apps_rounded, size: 18),
          tooltip: 'Apps (icons)',
        ),
      ],
      selected: {view},
      onSelectionChanged: (s) => settings.setStoreView(s.first.name),
    );

    Widget squeezeToggle() => IconButton(
      tooltip: view == _StoreView.list
          ? 'List view never scrolls sideways'
          : squeeze
          ? 'Squeeze: on (wrap rows, no sideways scrolling)'
          : 'Squeeze: off (rows scroll sideways)',
      isSelected: squeeze,
      onPressed: view == _StoreView.list
          ? null
          : () => settings.setStoreSqueeze(!squeeze),
      icon: const Icon(Icons.view_carousel_outlined),
      selectedIcon: const Icon(Icons.wrap_text_rounded),
      style: IconButton.styleFrom(
        backgroundColor: squeeze && view != _StoreView.list
            ? WebDeckTheme.primary.withValues(alpha: 0.2)
            : null,
      ),
    );

    Widget recentChip() => ConstrainedBox(
      constraints: BoxConstraints(maxWidth: narrow ? 150 : 280),
      child: InputChip(
        avatar: const Icon(
          Icons.check_circle,
          size: 18,
          color: WebDeckTheme.accentGreen,
        ),
        label: Text(
          narrow
              ? 'Open ${recent!.name}'
              : '${recent!.name} ${_recentWasUpdate ? 'updated' : 'installed'} · Open',
          overflow: TextOverflow.ellipsis,
        ),
        tooltip: 'Open ${recent.name}',
        backgroundColor: WebDeckTheme.accentGreen.withValues(alpha: 0.15),
        side: BorderSide(
          color: WebDeckTheme.accentGreen.withValues(alpha: 0.5),
        ),
        onPressed: () {
          _clearRecent();
          openRuntimeApp(context, catalog, recent);
        },
        onDeleted: _clearRecent,
        deleteIcon: const Icon(Icons.close, size: 16),
      ),
    );

    Widget updateButton() => narrow
        ? IconButton(
            tooltip: 'Update ${updates.length} app(s)',
            onPressed: () => _updateAll(context, updates),
            icon: Badge(
              label: Text('${updates.length}'),
              child: const Icon(Icons.system_update_alt),
            ),
          )
        : FilledButton.tonalIcon(
            onPressed: () => _updateAll(context, updates),
            icon: const Icon(Icons.system_update_alt, size: 18),
            label: Text('Update ${updates.length}'),
          );

    return SliverAppBar(
      pinned: true,
      backgroundColor: Colors.transparent,
      surfaceTintColor: Colors.transparent,
      scrolledUnderElevation: 0,
      elevation: 0,
      titleSpacing: 16,
      title: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Icon(Icons.storefront, color: WebDeckTheme.primary),
          const SizedBox(width: 10),
          Text(
            narrow ? 'Store' : '${WebDeckTheme.appName} Store',
            style: const TextStyle(fontWeight: FontWeight.w800),
          ),
        ],
      ),
      actions: [
        if (recent != null) ...[recentChip(), const SizedBox(width: 6)],
        if (updates.isNotEmpty) ...[updateButton(), const SizedBox(width: 6)],
        if (narrow)
          PopupMenuButton<String>(
            tooltip: 'View options',
            icon: Icon(switch (view) {
              _StoreView.grid => Icons.grid_view_rounded,
              _StoreView.list => Icons.view_list_rounded,
              _StoreView.icons => Icons.apps_rounded,
            }),
            onSelected: (v) {
              if (v == 'squeeze') {
                settings.setStoreSqueeze(!squeeze);
              } else {
                settings.setStoreView(v);
              }
            },
            itemBuilder: (_) => [
              for (final (v, icon, label) in [
                (_StoreView.grid, Icons.grid_view_rounded, 'Grid'),
                (_StoreView.list, Icons.view_list_rounded, 'List'),
                (_StoreView.icons, Icons.apps_rounded, 'Apps (icons)'),
              ])
                CheckedPopupMenuItem(
                  value: v.name,
                  checked: view == v,
                  child: Row(
                    children: [
                      Icon(icon, size: 18),
                      const SizedBox(width: 10),
                      Text(label),
                    ],
                  ),
                ),
              const PopupMenuDivider(),
              CheckedPopupMenuItem(
                value: 'squeeze',
                checked: squeeze,
                enabled: view != _StoreView.list,
                child: const Text('Squeeze (no sideways scroll)'),
              ),
            ],
          )
        else ...[
          viewToggle(),
          const SizedBox(width: 4),
          squeezeToggle(),
        ],
        if (context.watch<UpstreamService?>() case final up? when up.all.isNotEmpty)
          IconButton(
            tooltip: up.manualUpdates.isEmpty
                ? 'Upstream projects: all up to date'
                : 'Upstream projects: ${up.manualUpdates.length} app(s) need a manual update',
            onPressed: () => showUpstreamDialog(context),
            icon: Badge(
              isLabelVisible: up.manualUpdates.isNotEmpty,
              backgroundColor: WebDeckTheme.amber,
              label: Text('${up.manualUpdates.length}'),
              child: up.checking
                  ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.account_tree_outlined),
            ),
          ),
        IconButton(
          tooltip: 'Refresh catalogs',
          onPressed: store.loading ? null : store.refresh,
          icon: const Icon(Icons.refresh),
        ),
        if (narrow)
          IconButton.filledTonal(
            tooltip: 'Build an extension',
            onPressed: () => showExtensionBuilder(context),
            icon: const Icon(Icons.add),
          )
        else
          FilledButton.tonalIcon(
            onPressed: () => showExtensionBuilder(context),
            icon: const Icon(Icons.add, size: 18),
            label: const Text('Build extension'),
          ),
        const SizedBox(width: 8),
      ],
    );
  }

  Future<void> _updateAll(
    BuildContext context,
    List<StoreEntry> updates,
  ) async {
    for (final e in updates) {
      await _install(context, e, confirmPermissions: false);
    }
  }

  Widget _sectionTitle(
    String title, {
    StoreCategory? category,
    VoidCallback? onSeeAll,
    String? trailing,
  }) {
    final seeAll = onSeeAll == null
        ? null
        : TextButton(onPressed: onSeeAll, child: const Text('See all'));
    return SliverToBoxAdapter(
      child: LayoutBuilder(
        builder: (context, constraints) {
          // On wide screens the right edge is far from the title, so "See all"
          // sits next to the title; on phones it stays in the right corner.
          final wide = constraints.maxWidth >= 700;
          return Padding(
            padding: const EdgeInsets.fromLTRB(20, 26, 12, 10),
            child: Row(
              children: [
                if (category != null) ...[
                  AppGlyphTile(
                    glyph: category.icon,
                    color: category.color,
                    size: 26,
                  ),
                  const SizedBox(width: 10),
                ],
                Flexible(
                  child: Text(
                    title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: 18,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                if (wide && seeAll != null) ...[
                  const SizedBox(width: 8),
                  seeAll,
                ],
                const Spacer(),
                if (trailing != null)
                  Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: Text(
                      trailing,
                      style: const TextStyle(
                        color: WebDeckTheme.textSecondary,
                        fontSize: 12,
                      ),
                    ),
                  ),
                if (!wide && seeAll != null) seeAll,
              ],
            ),
          );
        },
      ),
    );
  }

  /// A row of tiles: scrolls sideways normally, or wraps onto new lines
  /// when [squeeze] is on so everything fits the screen width.
  Widget _row(
    List<Widget> tiles,
    (double, double) size, {
    required bool squeeze,
    double spacing = 12,
  }) {
    final (width, height) = size;
    if (squeeze) {
      return SliverPadding(
        padding: const EdgeInsets.symmetric(horizontal: 20),
        sliver: SliverGrid(
          gridDelegate: SliverGridDelegateWithMaxCrossAxisExtent(
            maxCrossAxisExtent: width + spacing,
            mainAxisExtent: height,
            crossAxisSpacing: spacing,
            mainAxisSpacing: spacing,
          ),
          delegate: SliverChildListDelegate(tiles),
        ),
      );
    }
    return SliverToBoxAdapter(
      child: SizedBox(
        height: height,
        child: ListView.separated(
          padding: const EdgeInsets.symmetric(horizontal: 20),
          scrollDirection: Axis.horizontal,
          itemCount: tiles.length,
          separatorBuilder: (_, _) => SizedBox(width: spacing),
          itemBuilder: (_, i) => SizedBox(width: width, child: tiles[i]),
        ),
      ),
    );
  }

  Widget _grid(
    BuildContext context,
    List<StoreEntry> list,
    Map<String, InstalledApp> installed,
    StoreService store,
    CatalogViewModel catalog, {
    double bottom = 0,
  }) {
    return SliverPadding(
      padding: EdgeInsets.fromLTRB(20, 8, 20, bottom),
      sliver: SliverGrid(
        gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
          maxCrossAxisExtent: 360,
          mainAxisExtent: 196,
          crossAxisSpacing: 14,
          mainAxisSpacing: 14,
        ),
        delegate: SliverChildBuilderDelegate(
          (ctx, i) => _StoreCard(
            entry: list[i],
            installed: installed[list[i].id],
            installing: store.isInstalling(list[i].id),
            onDetails: () => _showDetails(context, list[i]),
            onInstall: () => _install(context, list[i]),
            onOpen: () =>
                openRuntimeApp(context, catalog, installed[list[i].id]!),
          ),
          childCount: list.length,
        ),
      ),
    );
  }

  Future<void> _install(
    BuildContext context,
    StoreEntry entry, {
    bool confirmPermissions = true,
  }) async {
    final store = context.read<StoreService>();
    final catalog = context.read<CatalogViewModel>();
    final messenger = ScaffoldMessenger.of(context);
    final existing = catalog.apps.where((a) => a.id == entry.id).firstOrNull;

    // Ask again only when the update asks for new permissions.
    final newPerms = entry.manifest.permissions.difference(
      existing?.manifest?.permissions ?? const {},
    );
    final newTools = _toolsToDownload(entry.manifest).where(
      (t) => !(existing?.manifest?.requires ?? const []).contains(t),
    );
    if (confirmPermissions && (newPerms.isNotEmpty || newTools.isNotEmpty)) {
      final ok = await _confirmPermissions(
        context,
        entry,
        newPerms,
        isUpdate: existing != null,
      );
      if (!ok) return;
    }
    try {
      final app = await store.install(entry);
      await catalog.loadApps();
      if (mounted) _showRecent(app, update: existing != null);
    } catch (e) {
      messenger.showSnackBar(
        SnackBar(
          content: Text('Could not install ${entry.manifest.name}: $e'),
          backgroundColor: WebDeckTheme.accentRed,
        ),
      );
    }
  }

  Future<bool> _confirmPermissions(
    BuildContext context,
    StoreEntry entry,
    Set<String> perms, {
    required bool isUpdate,
  }) async {
    final result = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: WebDeckTheme.surface,
        title: Text(
          isUpdate
              ? 'Update ${entry.manifest.name}?'
              : 'Install ${entry.manifest.name}?',
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              isUpdate
                  ? 'This update needs new permissions:'
                  : 'This app will be able to:',
            ),
            const SizedBox(height: 12),
            for (final p in perms) _PermissionRow(permission: p),
            if (_toolsToDownload(entry.manifest) case final tools
                when tools.isNotEmpty) ...[
              const SizedBox(height: 4),
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Icon(Icons.download_for_offline_outlined, size: 20),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Text(
                      'Also downloads ${tools.map((t) => ToolsService.spec(t)?.name ?? t).join(', ')} '
                      '(once, shared by all apps; removable in Settings → Tools)',
                    ),
                  ),
                ],
              ),
            ],
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Cancel'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(isUpdate ? 'Update' : 'Install'),
          ),
        ],
      ),
    );
    return result ?? false;
  }

  /// Helper tools the app needs that Toolkit can download on this device.
  static List<String> _toolsToDownload(WebDeckManifest m) => [
    for (final t in m.requires)
      if (ToolsService.availableHere(t) && (ToolsService.spec(t)?.installable ?? false)) t,
  ];

  void _showDetails(BuildContext context, StoreEntry entry) {
    final m = entry.manifest;
    showDialog(
      context: context,
      builder: (ctx) {
        final catalog = ctx.watch<CatalogViewModel>();
        final store = ctx.watch<StoreService>();
        final installed = catalog.apps
            .where((a) => a.id == entry.id)
            .firstOrNull;
        return AlertDialog(
          backgroundColor: WebDeckTheme.surface,
          titlePadding: const EdgeInsets.fromLTRB(24, 24, 24, 0),
          title: Row(
            children: [
              AppGlyphTile(glyph: m.icon, color: m.color, size: 52),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      m.name,
                      style: const TextStyle(
                        fontSize: 18,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    Text(
                      '${m.category} · v${m.version} · ${entry.catalog}',
                      style: const TextStyle(
                        fontSize: 12,
                        color: WebDeckTheme.textSecondary,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          content: SizedBox(
            width: 460,
            child: SingleChildScrollView(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(m.description, style: const TextStyle(height: 1.45)),
                  const SizedBox(height: 18),
                  const _SectionLabel('Permissions'),
                  if (m.permissions.isEmpty)
                    const Text(
                      'Only its own storage.',
                      style: TextStyle(color: WebDeckTheme.textSecondary),
                    )
                  else
                    for (final p in m.permissions)
                      _PermissionRow(permission: p),
                  if (m.jobs.isNotEmpty) ...[
                    const SizedBox(height: 12),
                    const _SectionLabel('Background checks'),
                    for (final j in m.jobs)
                      Text(
                        '• ${j.title}: every ${JobSpec.formatInterval(j.every)}',
                        style: const TextStyle(
                          color: WebDeckTheme.textSecondary,
                        ),
                      ),
                  ],
                  if (m.upstream != null) ...[
                    const SizedBox(height: 12),
                    const _SectionLabel('Upstream project'),
                    _UpstreamDetails(appId: m.id, info: m.upstream!),
                  ],
                  const SizedBox(height: 12),
                  const _SectionLabel('Platforms'),
                  Text(
                    m.platforms.isEmpty
                        ? 'All platforms'
                        : m.platforms.join(', '),
                    style: const TextStyle(color: WebDeckTheme.textSecondary),
                  ),
                  if (!m.supportsCurrentPlatform)
                    const Padding(
                      padding: EdgeInsets.only(top: 8),
                      child: Text(
                        'Not available on this device.',
                        style: TextStyle(color: WebDeckTheme.accentRed),
                      ),
                    ),
                ],
              ),
            ),
          ),
          actions: [
            if (installed != null)
              TextButton(
                style: TextButton.styleFrom(
                  foregroundColor: WebDeckTheme.accentRed,
                ),
                onPressed: () async {
                  final ok = await showDialog<bool>(
                    context: ctx,
                    builder: (c2) => AlertDialog(
                      backgroundColor: WebDeckTheme.surface,
                      title: Text('Uninstall ${m.name}?'),
                      content: const Text(
                        'The app and everything it saved (tracked items, history, settings) will be deleted. '
                        'Files in your Downloads folder are kept.',
                      ),
                      actions: [
                        TextButton(
                          onPressed: () => Navigator.pop(c2, false),
                          child: const Text('Cancel'),
                        ),
                        ElevatedButton(
                          style: ElevatedButton.styleFrom(
                            backgroundColor: WebDeckTheme.accentRed,
                          ),
                          onPressed: () => Navigator.pop(c2, true),
                          child: const Text('Uninstall'),
                        ),
                      ],
                    ),
                  );
                  if (ok == true) await catalog.uninstallApp(entry.id);
                },
                child: const Text('Uninstall'),
              ),
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('Close'),
            ),
            if (installed != null)
              ElevatedButton(
                onPressed: () {
                  Navigator.pop(ctx);
                  openRuntimeApp(context, catalog, installed);
                },
                child: const Text('Open'),
              )
            else if (m.supportsCurrentPlatform)
              ElevatedButton(
                onPressed: store.isInstalling(entry.id)
                    ? null
                    : () {
                        Navigator.pop(ctx);
                        _install(context, entry);
                      },
                child: const Text('Install'),
              ),
          ],
        );
      },
    );
  }
}

class _SectionLabel extends StatelessWidget {
  final String text;
  const _SectionLabel(this.text);

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 6),
    child: Text(
      text.toUpperCase(),
      style: const TextStyle(
        fontSize: 11,
        fontWeight: FontWeight.w700,
        letterSpacing: 0.8,
        color: WebDeckTheme.textSecondary,
      ),
    ),
  );
}

IconData permissionIcon(String p) => switch (p) {
  RuntimePermission.shell => Icons.warning_amber_rounded,
  RuntimePermission.localnet => Icons.lan_outlined,
  RuntimePermission.net => Icons.public,
  RuntimePermission.files => Icons.folder_open,
  RuntimePermission.notify => Icons.notifications_none,
  RuntimePermission.jobs => Icons.schedule,
  RuntimePermission.tools => Icons.terminal,
  _ => Icons.shield_outlined,
};

class _PermissionRow extends StatelessWidget {
  final String permission;
  const _PermissionRow({required this.permission});

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 4),
    child: Row(
      children: [
        Icon(
          permissionIcon(permission),
          size: 18,
          color: permission == RuntimePermission.shell
              ? WebDeckTheme.accentRed
              : WebDeckTheme.primary,
        ),
        const SizedBox(width: 10),
        Expanded(
          child: Text(
            RuntimePermission.describe(permission),
            style: permission == RuntimePermission.shell
                ? const TextStyle(
                    color: WebDeckTheme.accentRed,
                    fontWeight: FontWeight.w600,
                  )
                : null,
          ),
        ),
      ],
    ),
  );
}

class _StoreCard extends StatelessWidget {
  final StoreEntry entry;
  final InstalledApp? installed;
  final bool installing;
  final VoidCallback onDetails;
  final VoidCallback onInstall;
  final VoidCallback onOpen;

  const _StoreCard({
    required this.entry,
    required this.installed,
    required this.installing,
    required this.onDetails,
    required this.onInstall,
    required this.onOpen,
  });

  @override
  Widget build(BuildContext context) {
    final m = entry.manifest;
    final hasUpdate =
        installed != null && compareVersions(m.version, installed!.version) > 0;

    Widget action;
    if (installing) {
      action = const SizedBox(
        width: 22,
        height: 22,
        child: CircularProgressIndicator(strokeWidth: 2),
      );
    } else if (!m.supportsCurrentPlatform) {
      action = const Text(
        'Desktop only',
        style: TextStyle(fontSize: 12, color: WebDeckTheme.textSecondary),
      );
    } else if (hasUpdate) {
      action = ElevatedButton(
        onPressed: onInstall,
        child: const Text('Update'),
      );
    } else if (installed != null) {
      action = OutlinedButton(onPressed: onOpen, child: const Text('Open'));
    } else {
      action = ElevatedButton(
        onPressed: onInstall,
        child: const Text('Install'),
      );
    }

    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onDetails,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  AppGlyphTile(glyph: m.icon, color: m.color, size: 46),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                m.name,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                  fontSize: 15,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                            ),
                            _UpstreamMark(appId: m.id),
                            if (entry.essential)
                              Container(
                                margin: const EdgeInsets.only(left: 6),
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 6,
                                  vertical: 2,
                                ),
                                decoration: BoxDecoration(
                                  color: WebDeckTheme.accentGreen.withValues(
                                    alpha: 0.15,
                                  ),
                                  borderRadius: BorderRadius.circular(4),
                                  border: Border.all(
                                    color: WebDeckTheme.accentGreen.withValues(
                                      alpha: 0.4,
                                    ),
                                  ),
                                ),
                                child: const Text(
                                  '★ Essential',
                                  style: TextStyle(
                                    fontSize: 10,
                                    fontWeight: FontWeight.w700,
                                    color: WebDeckTheme.accentGreen,
                                  ),
                                ),
                              ),
                          ],
                        ),
                        Text(
                          entry.featured
                              ? '${m.category} · Featured'
                              : m.category,
                          style: const TextStyle(
                            fontSize: 12,
                            color: WebDeckTheme.textSecondary,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              Expanded(
                child: Text(
                  m.description,
                  maxLines: 3,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontSize: 13,
                    color: WebDeckTheme.textSecondary,
                    height: 1.4,
                  ),
                ),
              ),
              Row(
                children: [
                  for (final p in m.permissions)
                    Padding(
                      padding: const EdgeInsets.only(right: 6),
                      child: Tooltip(
                        message: RuntimePermission.describe(p),
                        child: Icon(
                          permissionIcon(p),
                          size: 15,
                          color: WebDeckTheme.textSecondary,
                        ),
                      ),
                    ),
                  const Spacer(),
                  if (installed != null && !hasUpdate)
                    const Padding(
                      padding: EdgeInsets.only(right: 8),
                      child: Icon(
                        Icons.check_circle,
                        size: 16,
                        color: WebDeckTheme.accentGreen,
                      ),
                    ),
                  action,
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

// --------------------------------------------------------------------- widgets

class _Hero extends StatefulWidget {
  final int appCount;
  final int categoryCount;
  final int installedCount;
  final String query;
  final ValueChanged<String> onSearch;

  const _Hero({
    required this.appCount,
    required this.categoryCount,
    required this.installedCount,
    required this.query,
    required this.onSearch,
  });

  @override
  State<_Hero> createState() => _HeroState();
}

class _HeroState extends State<_Hero> {
  final _controller = TextEditingController();

  @override
  void didUpdateWidget(_Hero old) {
    super.didUpdateWidget(old);
    if (widget.query.isEmpty && _controller.text.isNotEmpty) {
      _controller.clear();
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
      child: Row(
        children: [
          Expanded(
            child: TextField(
              controller: _controller,
              onChanged: widget.onSearch,
              style: const TextStyle(
                color: WebDeckTheme.textPrimary,
                fontSize: 14,
              ),
              decoration: InputDecoration(
                hintText: 'Search apps: PDF, music, downloader, tracker…',
                hintStyle: const TextStyle(color: WebDeckTheme.textSecondary),
                prefixIcon: const Icon(
                  Icons.search,
                  color: WebDeckTheme.textSecondary,
                ),
                suffixIcon: widget.query.isNotEmpty
                    ? IconButton(
                        tooltip: 'Clear search',
                        icon: const Icon(
                          Icons.close,
                          size: 18,
                          color: WebDeckTheme.textSecondary,
                        ),
                        onPressed: () {
                          _controller.clear();
                          widget.onSearch('');
                        },
                      )
                    : null,
                filled: true,
                fillColor: WebDeckTheme.surfaceSubtle,
                isDense: true,
                contentPadding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 12,
                ),
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(14),
                  borderSide: BorderSide(color: WebDeckTheme.glassBorder),
                ),
                enabledBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(14),
                  borderSide: BorderSide(color: WebDeckTheme.glassBorder),
                ),
                focusedBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(14),
                  borderSide: const BorderSide(color: WebDeckTheme.primary),
                ),
              ),
            ),
          ),
          const SizedBox(width: 8),
          Container(
            decoration: BoxDecoration(
              color: WebDeckTheme.surfaceSubtle,
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: WebDeckTheme.glassBorder),
            ),
            child: IconButton(
              tooltip: 'Store info',
              icon: const Icon(
                Icons.info_outline_rounded,
                color: WebDeckTheme.textSecondary,
              ),
              onPressed: () => _showInfo(context),
            ),
          ),
        ],
      ),
    );
  }

  void _showInfo(BuildContext context) {
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Row(
          children: [
            Icon(Icons.storefront, color: WebDeckTheme.primary, size: 22),
            SizedBox(width: 10),
            Text('${WebDeckTheme.appName} Store'),
          ],
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Free tools that run right on your device. No accounts, no servers, your files stay yours.',
              style: TextStyle(
                color: WebDeckTheme.textSecondary,
                height: 1.45,
              ),
            ),
            const SizedBox(height: 16),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                _pill(Icons.apps, '${widget.appCount} apps'),
                _pill(
                  Icons.category_outlined,
                  '${widget.categoryCount} categories',
                ),
                _pill(
                  Icons.check_circle_outline,
                  '${widget.installedCount} installed',
                ),
                _pill(Icons.wifi_off, 'Works offline'),
              ],
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Close'),
          ),
        ],
      ),
    );
  }

  Widget _pill(IconData icon, String text) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
    decoration: BoxDecoration(
      color: WebDeckTheme.glassStrong,
      borderRadius: BorderRadius.circular(999),
      border: Border.all(color: WebDeckTheme.glassBorder),
    ),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 14, color: WebDeckTheme.primary),
        const SizedBox(width: 6),
        Text(
          text,
          style: const TextStyle(
            color: WebDeckTheme.textPrimary,
            fontSize: 12,
            fontWeight: FontWeight.w600,
          ),
        ),
      ],
    ),
  );
}

class _CategoryPill extends StatelessWidget {
  final StoreCategory category;
  final int count;
  final VoidCallback onTap;
  const _CategoryPill({
    required this.category,
    required this.count,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final c = AppGlyphs.parseColor(category.color);
    return Material(
      color: c.withValues(alpha: 0.14),
      shape: StadiumBorder(side: BorderSide(color: c.withValues(alpha: 0.4))),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(6, 4, 14, 4),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              AppGlyphTile(
                glyph: category.icon,
                color: category.color,
                size: 26,
                circle: true,
              ),
              const SizedBox(width: 8),
              Text(
                category.name,
                style: const TextStyle(
                  fontWeight: FontWeight.w600,
                  fontSize: 13,
                ),
              ),
              const SizedBox(width: 6),
              Text(
                '$count',
                style: const TextStyle(
                  fontSize: 12,
                  color: WebDeckTheme.textSecondary,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Paged carousel of featured cards. Each page is a grid sized to the screen:
/// 1 large card on phones, 2×2 on tablets, 4×2 on wide screens.
class _FeaturedCarousel extends StatefulWidget {
  final List<Widget> cards;
  const _FeaturedCarousel({required this.cards});

  @override
  State<_FeaturedCarousel> createState() => _FeaturedCarouselState();
}

class _FeaturedCarouselState extends State<_FeaturedCarousel> {
  final _controller = PageController();
  Timer? _auto;
  DateTime _pausedUntil = DateTime.fromMillisecondsSinceEpoch(0);
  int _page = 0;
  int _pages = 1;

  @override
  void initState() {
    super.initState();
    _auto = Timer.periodic(
      const Duration(seconds: 6),
      (_) => _advance(1, auto: true),
    );
  }

  @override
  void dispose() {
    _auto?.cancel();
    _controller.dispose();
    super.dispose();
  }

  void _advance(int by, {bool auto = false}) {
    if (_pages < 2 || !_controller.hasClients) return;
    if (auto && DateTime.now().isBefore(_pausedUntil)) return;
    final next = (_page + by) % _pages;
    _controller.animateToPage(
      next < 0 ? _pages - 1 : next,
      duration: const Duration(milliseconds: 450),
      curve: Curves.easeOutCubic,
    );
  }

  void _pause() =>
      _pausedUntil = DateTime.now().add(const Duration(seconds: 12));

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final w = constraints.maxWidth;
        final (cols, rows, cardH) = w < 600
            ? (1, 1, 210.0)
            : w < 1100
            ? (2, 2, 176.0)
            : (4, 2, 176.0);
        final perPage = cols * rows;
        final cards = widget.cards;
        final pages = [
          for (var i = 0; i < cards.length; i += perPage)
            cards.sublist(i, (i + perPage).clamp(0, cards.length)),
        ];
        _pages = pages.length;
        if (_page >= _pages) _page = _pages - 1;
        // Don't leave empty rows when a page has few cards.
        final rowsUsed = pages
            .map((p) => (p.length / cols).ceil())
            .fold(1, (a, b) => b > a ? b : a);
        const gap = 12.0;
        final height = rowsUsed * cardH + (rowsUsed - 1) * gap;

        Widget page(List<Widget> items) => Padding(
          padding: const EdgeInsets.symmetric(horizontal: 20),
          child: Column(
            children: [
              for (var r = 0; r < rowsUsed; r++) ...[
                if (r > 0) const SizedBox(height: gap),
                SizedBox(
                  height: cardH,
                  child: Row(
                    children: [
                      for (var c = 0; c < cols; c++) ...[
                        if (c > 0) const SizedBox(width: gap),
                        Expanded(
                          child: r * cols + c < items.length
                              ? items[r * cols + c]
                              : const SizedBox(),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ],
          ),
        );

        return Listener(
          onPointerDown: (_) => _pause(),
          child: Column(
            children: [
              SizedBox(
                height: height,
                child: PageView.builder(
                  controller: _controller,
                  itemCount: pages.length,
                  onPageChanged: (i) => setState(() => _page = i),
                  itemBuilder: (_, i) => page(pages[i]),
                ),
              ),
              if (_pages > 1)
                Padding(
                  padding: const EdgeInsets.only(top: 10),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      if (w >= 600)
                        IconButton(
                          tooltip: 'Previous',
                          visualDensity: VisualDensity.compact,
                          onPressed: () {
                            _pause();
                            _advance(-1);
                          },
                          icon: const Icon(Icons.chevron_left),
                        ),
                      for (var i = 0; i < _pages; i++)
                        GestureDetector(
                          onTap: () {
                            _pause();
                            _controller.animateToPage(
                              i,
                              duration: const Duration(milliseconds: 400),
                              curve: Curves.easeOutCubic,
                            );
                          },
                          child: AnimatedContainer(
                            duration: const Duration(milliseconds: 250),
                            margin: const EdgeInsets.symmetric(horizontal: 3),
                            width: i == _page ? 22 : 8,
                            height: 8,
                            decoration: BoxDecoration(
                              color: i == _page
                                  ? WebDeckTheme.primary
                                  : WebDeckTheme.border,
                              borderRadius: BorderRadius.circular(4),
                            ),
                          ),
                        ),
                      if (w >= 600)
                        IconButton(
                          tooltip: 'Next',
                          visualDensity: VisualDensity.compact,
                          onPressed: () {
                            _pause();
                            _advance(1);
                          },
                          icon: const Icon(Icons.chevron_right),
                        ),
                    ],
                  ),
                ),
            ],
          ),
        );
      },
    );
  }
}

String _tagline(String description) {
  final i = description.indexOf('. ');
  return i > 0 ? description.substring(0, i + 1) : description;
}

class _FeaturedCard extends StatelessWidget {
  final StoreEntry entry;
  final InstalledApp? installed;
  final bool installing;
  final VoidCallback onDetails;
  final VoidCallback onInstall;
  final VoidCallback onOpen;

  const _FeaturedCard({
    required this.entry,
    required this.installed,
    required this.installing,
    required this.onDetails,
    required this.onInstall,
    required this.onOpen,
  });

  @override
  Widget build(BuildContext context) {
    final m = entry.manifest;
    final c = AppGlyphs.parseColor(m.color);
    final hsl = HSLColor.fromColor(c);
    return SizedBox(
      child: Material(
        borderRadius: BorderRadius.circular(18),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onDetails,
          child: Container(
            padding: const EdgeInsets.all(18),
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [
                  hsl
                      .withLightness((hsl.lightness * 0.55).clamp(0.0, 1.0))
                      .toColor(),
                  hsl
                      .withLightness((hsl.lightness * 0.25).clamp(0.0, 1.0))
                      .toColor(),
                ],
              ),
            ),
            child: Stack(
              children: [
                Positioned(
                  right: -18,
                  bottom: -26,
                  child: Icon(
                    AppGlyphs.of(m.icon),
                    size: 130,
                    color: Colors.white.withValues(alpha: 0.08),
                  ),
                ),
                Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        AppGlyphTile(glyph: m.icon, color: m.color, size: 50),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                m.name,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                  color: Colors.white,
                                  fontSize: 17,
                                  fontWeight: FontWeight.w800,
                                ),
                              ),
                              Text(
                                m.category,
                                style: TextStyle(
                                  color: Colors.white.withValues(alpha: 0.75),
                                  fontSize: 12,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    Expanded(
                      child: Text(
                        _tagline(m.description),
                        maxLines: 3,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          color: Colors.white.withValues(alpha: 0.88),
                          height: 1.35,
                          fontSize: 13,
                        ),
                      ),
                    ),
                    Align(
                      alignment: Alignment.centerRight,
                      child: _ActionButton(
                        entry: entry,
                        installed: installed,
                        installing: installing,
                        onInstall: onInstall,
                        onOpen: onOpen,
                        light: true,
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Compact tile used in the horizontal rows.
class _AppTile extends StatelessWidget {
  final StoreEntry entry;
  final InstalledApp? installed;
  final bool installing;
  final VoidCallback onDetails;
  final VoidCallback onInstall;
  final VoidCallback onOpen;

  const _AppTile({
    required this.entry,
    required this.installed,
    required this.installing,
    required this.onDetails,
    required this.onInstall,
    required this.onOpen,
  });

  @override
  Widget build(BuildContext context) {
    final m = entry.manifest;
    return SizedBox(
      child: Card(
        margin: EdgeInsets.zero,
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onDetails,
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    AppGlyphTile(glyph: m.icon, color: m.color, size: 44),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Expanded(
                                child: Text(
                                  m.name,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: const TextStyle(
                                    fontWeight: FontWeight.w700,
                                  ),
                                ),
                              ),
                              _UpstreamMark(appId: m.id),
                              if (entry.essential)
                                const Text(
                                  ' ★',
                                  style: TextStyle(
                                    fontSize: 11,
                                    fontWeight: FontWeight.bold,
                                    color: WebDeckTheme.accentGreen,
                                  ),
                                ),
                            ],
                          ),
                          Text(
                            m.supportsCurrentPlatform
                                ? m.category
                                : 'Desktop only',
                            style: const TextStyle(
                              fontSize: 12,
                              color: WebDeckTheme.textSecondary,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Expanded(
                  child: Text(
                    _tagline(m.description),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: 12,
                      color: WebDeckTheme.textSecondary,
                      height: 1.35,
                    ),
                  ),
                ),
                Align(
                  alignment: Alignment.centerRight,
                  child: _ActionButton(
                    entry: entry,
                    installed: installed,
                    installing: installing,
                    onInstall: onInstall,
                    onOpen: onOpen,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _ActionButton extends StatelessWidget {
  final StoreEntry entry;
  final InstalledApp? installed;
  final bool installing;
  final VoidCallback onInstall;
  final VoidCallback onOpen;
  final bool light;

  const _ActionButton({
    required this.entry,
    required this.installed,
    required this.installing,
    required this.onInstall,
    required this.onOpen,
    this.light = false,
  });

  @override
  Widget build(BuildContext context) {
    final m = entry.manifest;
    if (installing) {
      return const SizedBox(
        width: 20,
        height: 20,
        child: CircularProgressIndicator(strokeWidth: 2),
      );
    }
    if (!m.supportsCurrentPlatform) {
      return const Text(
        'Not on this device',
        style: TextStyle(fontSize: 12, color: WebDeckTheme.textSecondary),
      );
    }
    final style = light
        ? FilledButton.styleFrom(
            backgroundColor: Colors.white,
            foregroundColor: Colors.black87,
            visualDensity: VisualDensity.compact,
          )
        : FilledButton.styleFrom(visualDensity: VisualDensity.compact);
    if (installed != null &&
        compareVersions(m.version, installed!.version) > 0) {
      return FilledButton(
        style: style,
        onPressed: onInstall,
        child: const Text('Update'),
      );
    }
    if (installed != null) {
      return OutlinedButton(
        style: OutlinedButton.styleFrom(
          visualDensity: VisualDensity.compact,
          foregroundColor: light ? Colors.white : null,
          side: light ? const BorderSide(color: Colors.white70) : null,
        ),
        onPressed: onOpen,
        child: const Text('Open'),
      );
    }
    return FilledButton(
      style: style,
      onPressed: onInstall,
      child: const Text('Get'),
    );
  }
}

/// Compact single-line row used by the List view.
class _ListRow extends StatelessWidget {
  final StoreEntry entry;
  final InstalledApp? installed;
  final bool installing;
  final VoidCallback onDetails;
  final VoidCallback onInstall;
  final VoidCallback onOpen;

  const _ListRow({
    required this.entry,
    required this.installed,
    required this.installing,
    required this.onDetails,
    required this.onInstall,
    required this.onOpen,
  });

  @override
  Widget build(BuildContext context) {
    final m = entry.manifest;
    return Card(
      margin: EdgeInsets.zero,
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onDetails,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          child: Row(
            children: [
              AppGlyphTile(glyph: m.icon, color: m.color, size: 40),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            entry.essential ? '${m.name} ★' : m.name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(fontWeight: FontWeight.w700),
                          ),
                        ),
                        _UpstreamMark(appId: m.id),
                      ],
                    ),
                    Text(
                      _tagline(m.description),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 12,
                        color: WebDeckTheme.textSecondary,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              _ActionButton(
                entry: entry,
                installed: installed,
                installing: installing,
                onInstall: onInstall,
                onOpen: onOpen,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Launcher-style icon + name tile used by the Apps (icons) view.
class _IconTile extends StatelessWidget {
  final StoreEntry entry;
  final InstalledApp? installed;
  final bool installing;
  final VoidCallback onDetails;

  const _IconTile({
    required this.entry,
    required this.installed,
    required this.installing,
    required this.onDetails,
  });

  @override
  Widget build(BuildContext context) {
    final m = entry.manifest;
    final hasUpdate =
        installed != null && compareVersions(m.version, installed!.version) > 0;
    return Tooltip(
      message: m.name,
      child: InkWell(
        borderRadius: BorderRadius.circular(14),
        onTap: onDetails,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 4),
          child: Column(
            children: [
              Stack(
                clipBehavior: Clip.none,
                children: [
                  Opacity(
                    opacity: m.supportsCurrentPlatform ? 1 : 0.4,
                    child: AppGlyphTile(
                      glyph: m.icon,
                      color: m.color,
                      size: 58,
                    ),
                  ),
                  if (installing)
                    const Positioned.fill(
                      child: Padding(
                        padding: EdgeInsets.all(16),
                        child: CircularProgressIndicator(strokeWidth: 2),
                      ),
                    )
                  else if (installed != null)
                    Positioned(
                      right: -4,
                      bottom: -4,
                      child: Icon(
                        hasUpdate ? Icons.arrow_circle_up : Icons.check_circle,
                        size: 20,
                        color: hasUpdate
                            ? WebDeckTheme.primary
                            : WebDeckTheme.accentGreen,
                      ),
                    ),
                ],
              ),
              const SizedBox(height: 8),
              Text(
                m.name,
                maxLines: 2,
                textAlign: TextAlign.center,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontSize: 12, height: 1.2),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _UpcomingTile extends StatelessWidget {
  final StoreUpcoming upcoming;
  const _UpcomingTile({required this.upcoming});

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      child: Card(
        margin: EdgeInsets.zero,
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Opacity(
                    opacity: 0.6,
                    child: AppGlyphTile(
                      glyph: upcoming.icon,
                      color: upcoming.color,
                      size: 44,
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          upcoming.name,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontWeight: FontWeight.w700),
                        ),
                        Text(
                          upcoming.category,
                          style: const TextStyle(
                            fontSize: 12,
                            color: WebDeckTheme.textSecondary,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              Expanded(
                child: Text(
                  upcoming.description,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontSize: 12,
                    color: WebDeckTheme.textSecondary,
                    height: 1.35,
                  ),
                ),
              ),
              Align(
                alignment: Alignment.centerRight,
                child: Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 4,
                  ),
                  decoration: BoxDecoration(
                    color: WebDeckTheme.surfaceSubtle,
                    borderRadius: BorderRadius.circular(999),
                    border: Border.all(color: WebDeckTheme.border),
                  ),
                  child: const Text(
                    'Coming soon',
                    style: TextStyle(
                      fontSize: 11,
                      color: WebDeckTheme.textSecondary,
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

// --------------------------------------------------------------------- upstream

/// Small orange marker on a Store tile when the project an app follows has a newer release.
class _UpstreamMark extends StatelessWidget {
  final String appId;
  const _UpstreamMark({required this.appId});

  @override
  Widget build(BuildContext context) {
    final s = context.watch<UpstreamService?>()?.forApp(appId);
    if (s == null || !s.behind) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(left: 4),
      child: Tooltip(
        message: '${upstreamProjectName(s)} ${s.latest} is out (this app follows ${s.baseline}).\n'
            '${s.automatic ? 'Toolkit updates it by itself.' : 'Needs a manual update.'}',
        child: const Icon(Icons.update, size: 15, color: WebDeckTheme.amber),
      ),
    );
  }
}

String upstreamProjectName(UpstreamStatus s) => s.repo.split('/').last;

String _ago(DateTime? t) {
  if (t == null) return '';
  final d = DateTime.now().difference(t);
  if (d.inDays >= 1) return '${d.inDays} day${d.inDays == 1 ? '' : 's'} ago';
  if (d.inHours >= 1) return '${d.inHours} h ago';
  return '${d.inMinutes.clamp(0, 59)} min ago';
}

/// One line about where an app (or tool) stands against its project.
({String text, Color color, IconData icon}) _upstreamState(UpstreamStatus s) {
  if (s.latest == null) {
    return s.error != null
        ? (text: 'Could not check: ${s.error}', color: WebDeckTheme.accentRed, icon: Icons.error_outline)
        : (text: 'Not checked yet', color: WebDeckTheme.textSecondary, icon: Icons.schedule);
  }
  if (s.automatic) {
    if (s.baseline.isEmpty) return (text: 'Latest ${s.latest} · not installed on this device', color: WebDeckTheme.textSecondary, icon: Icons.info_outline);
    if (s.behind) return (text: '${s.latest} is out · installs automatically (now ${s.baseline})', color: WebDeckTheme.amber, icon: Icons.downloading);
    return (
      text: s.autoUpdatedTo != null ? 'Updated automatically to ${s.autoUpdatedTo}' : 'Up to date (${s.latest})',
      color: WebDeckTheme.accentGreen,
      icon: Icons.check_circle_outline,
    );
  }
  if (s.behind) return (text: '${s.latest} is out · built on ${s.baseline} · needs a manual update', color: WebDeckTheme.amber, icon: Icons.update);
  return (text: 'Up to date with ${s.latest}', color: WebDeckTheme.accentGreen, icon: Icons.check_circle_outline);
}

class _UpstreamDetails extends StatelessWidget {
  final String appId;
  final UpstreamInfo info;
  const _UpstreamDetails({required this.appId, required this.info});

  @override
  Widget build(BuildContext context) {
    final s = context.watch<UpstreamService?>()?.forApp(appId);
    final st = s == null ? null : _upstreamState(s);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        InkWell(
          onTap: () => launchUrl(Uri.parse(info.url), mode: LaunchMode.externalApplication),
          child: Text(
            '${info.repo}${info.license.isNotEmpty ? ' · ${info.license}' : ''}',
            style: const TextStyle(color: WebDeckTheme.primary, decoration: TextDecoration.underline),
          ),
        ),
        Text(
          info.uses == 'code'
              ? 'Ships the project\'s own code.'
              : 'Re-implements the project\'s features in Toolkit (no code copied), so its new releases are ported by hand.',
          style: const TextStyle(color: WebDeckTheme.textSecondary, fontSize: 12.5, height: 1.4),
        ),
        if (st != null)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Row(
              children: [
                Icon(st.icon, size: 16, color: st.color),
                const SizedBox(width: 6),
                Expanded(child: Text(st.text, style: TextStyle(color: st.color, fontSize: 12.5))),
              ],
            ),
          ),
      ],
    );
  }
}

/// Every project Toolkit follows, what changed, and which apps need a manual update.
Future<void> showUpstreamDialog(BuildContext context) => showDialog(
      context: context,
      builder: (ctx) {
        final up = ctx.watch<UpstreamService>();
        final manual = up.manualUpdates;
        final last = up.lastChecked;
        return AlertDialog(
          backgroundColor: WebDeckTheme.surface,
          title: const Text('Upstream projects'),
          content: SizedBox(
            width: 560,
            child: SingleChildScrollView(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    manual.isEmpty
                        ? 'Every app is in line with the latest release of the project it follows.'
                        : 'Needs a manual update: ${manual.map((s) => s.name).join(', ')}. '
                            'These apps re-implement their project, so new features are ported by hand.',
                    style: const TextStyle(height: 1.4),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Helper tools (yt-dlp) update by themselves. '
                    '${last == null ? 'Not checked yet.' : 'Last checked ${_ago(last)}.'}',
                    style: const TextStyle(color: WebDeckTheme.textSecondary, fontSize: 12.5),
                  ),
                  const SizedBox(height: 12),
                  for (final s in up.all) _UpstreamRow(s),
                ],
              ),
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Close')),
            ElevatedButton.icon(
              onPressed: up.checking ? null : () => up.check(force: true),
              icon: up.checking
                  ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.refresh, size: 18),
              label: Text(up.checking ? 'Checking…' : 'Check now'),
            ),
          ],
        );
      },
    );

class _UpstreamRow extends StatelessWidget {
  final UpstreamStatus s;
  const _UpstreamRow(this.s);

  @override
  Widget build(BuildContext context) {
    final st = _upstreamState(s);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(padding: const EdgeInsets.only(top: 2), child: Icon(st.icon, size: 18, color: st.color)),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('${s.name}${s.automatic ? ' (tool)' : ''}', style: const TextStyle(fontWeight: FontWeight.w700)),
                Text(s.repo, style: const TextStyle(color: WebDeckTheme.textSecondary, fontSize: 12)),
                Text(st.text, style: TextStyle(color: st.color, fontSize: 12.5)),
              ],
            ),
          ),
          if (s.releaseUrl != null)
            IconButton(
              tooltip: 'Open the release on GitHub',
              icon: const Icon(Icons.open_in_new, size: 18),
              onPressed: () => launchUrl(Uri.parse(s.releaseUrl!), mode: LaunchMode.externalApplication),
            ),
        ],
      ),
    );
  }
}

class _FloatingStoreTabs extends StatelessWidget {
  final _StoreTab selected;
  final ValueChanged<_StoreTab> onSelected;

  const _FloatingStoreTabs({
    required this.selected,
    required this.onSelected,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(999),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.45),
            blurRadius: 22,
            offset: const Offset(0, 8),
          ),
        ],
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(999),
        child: BackdropFilter(
          filter: ImageFilter.blur(sigmaX: 16, sigmaY: 16),
          child: Container(
            padding: const EdgeInsets.all(5),
            decoration: BoxDecoration(
              color: WebDeckTheme.surfaceSubtle.withValues(alpha: 0.9),
              borderRadius: BorderRadius.circular(999),
              border: Border.all(
                color: Colors.white.withValues(alpha: 0.12),
              ),
            ),
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  for (final tab in _StoreTab.values)
                    _TabPill(
                      label: tab.label,
                      selected: tab == selected,
                      onTap: () => onSelected(tab),
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _TabPill extends StatelessWidget {
  final String label;
  final bool selected;
  final VoidCallback onTap;

  const _TabPill({
    required this.label,
    required this.selected,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(999),
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 180),
          curve: Curves.easeOutCubic,
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 9),
          decoration: BoxDecoration(
            color: selected ? WebDeckTheme.primary : Colors.transparent,
            borderRadius: BorderRadius.circular(999),
            boxShadow: selected
                ? [
                    BoxShadow(
                      color: WebDeckTheme.primary.withValues(alpha: 0.35),
                      blurRadius: 12,
                      offset: const Offset(0, 2),
                    ),
                  ]
                : null,
          ),
          child: Text(
            label,
            style: TextStyle(
              color: selected ? Colors.white : WebDeckTheme.textSecondary,
              fontSize: 13.5,
              fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
              letterSpacing: 0.1,
            ),
          ),
        ),
      ),
    );
  }
}
