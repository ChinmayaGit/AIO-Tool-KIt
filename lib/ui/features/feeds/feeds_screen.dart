import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../data/services/feed_service.dart';
import '../../../data/services/storage_service.dart';
import '../../../runtime/settings_service.dart';
import '../../core/theme.dart';

class FeedItem {
  final String id;
  final String title;
  final String category;
  final String source;
  final String summary;
  final List<String> takeaways;
  final String readTime;
  final String date;
  final String url;
  final String level;
  final String? imageUrl;
  final bool isVideo;
  final DateTime? published;

  const FeedItem({
    required this.id,
    required this.title,
    required this.category,
    required this.source,
    required this.summary,
    required this.takeaways,
    required this.readTime,
    required this.date,
    required this.url,
    this.level = 'Deep Dive',
    this.imageUrl,
    this.isVideo = false,
    this.published,
  });

  factory FeedItem.fromLive(LiveFeedItem l) => FeedItem(
    id: l.id,
    title: l.title,
    category: l.category,
    source: l.source,
    summary: l.summary,
    takeaways: const [],
    readTime: l.isVideo
        ? 'Video'
        : (l.readMinutes > 0 ? '${l.readMinutes} min read' : 'Article'),
    date: _ago(l.published),
    url: l.url,
    level: l.isVideo ? 'Video' : 'Latest',
    imageUrl: l.imageUrl,
    isVideo: l.isVideo,
    published: l.published,
  );

  static String _ago(DateTime t) {
    final d = DateTime.now().difference(t);
    if (d.inMinutes < 60) return '${d.inMinutes.clamp(1, 59)}m ago';
    if (d.inHours < 24) return '${d.inHours}h ago';
    if (d.inDays == 1) return 'Yesterday';
    if (d.inDays < 30) return '${d.inDays}d ago';
    return '${t.year}-${t.month.toString().padLeft(2, '0')}-${t.day.toString().padLeft(2, '0')}';
  }
}

class FeedsScreen extends StatefulWidget {
  const FeedsScreen({super.key});

  @override
  State<FeedsScreen> createState() => _FeedsScreenState();
}

class _FeedsScreenState extends State<FeedsScreen> {
  String _selectedCategory = 'All';
  String _query = '';
  String _view = 'full'; // full | grid | list
  String _textPos = 'auto'; // auto | left | right | bottom
  final Set<String> _bookmarked = {};
  final Set<String> _expanded = {};

  FeedService? _service;
  List<LiveFeedItem> _live = const [];
  final Map<String, LiveFeedItem> _savedLive = {};
  bool _loading = false;
  String? _error;
  DateTime? _updatedAt;
  final _refreshKey = GlobalKey<RefreshIndicatorState>();

  @override
  void initState() {
    super.initState();
    final settings = context.read<SettingsService>();
    _selectedCategory = settings.ui<String>('feeds.category') ?? 'All';
    _view = settings.ui<String>('feeds.view') ?? 'full';
    _textPos = settings.ui<String>('feeds.textPos') ?? 'auto';
    _bookmarked.addAll(
      (settings.ui<List>('feeds.saved') ?? const []).cast<String>(),
    );
    for (final j in (settings.ui<List>('feeds.savedItems') ?? const [])) {
      try {
        final item = LiveFeedItem.fromJson((j as Map).cast<String, dynamic>());
        _savedLive[item.id] = item;
      } catch (_) {}
    }
    _service = FeedService(context.read<StorageService>().getBaseDirectory);
    _service!.cached().then((items) {
      if (mounted && items.isNotEmpty && _live.isEmpty) {
        setState(() => _live = items);
      }
    });
    WidgetsBinding.instance.addPostFrameCallback((_) => _refresh());
  }

  Future<void> _refresh() async {
    if (_loading) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final items = await _service!.refresh();
      if (!mounted) return;
      setState(() {
        _live = items;
        _updatedAt = DateTime.now();
      });
    } catch (e) {
      if (mounted) {
        setState(
          () => _error = _live.isEmpty
              ? 'Could not load new feeds. Check your connection.'
              : 'Offline: showing saved feeds',
        );
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _setCategory(String c) {
    setState(() => _selectedCategory = c);
    context.read<SettingsService>().setUi('feeds.category', c);
  }

  void _toggleBookmark(FeedItem item) {
    setState(() {
      if (!_bookmarked.remove(item.id)) {
        _bookmarked.add(item.id);
        final live = _live.where((l) => l.id == item.id).firstOrNull;
        if (live != null) _savedLive[live.id] = live;
      } else {
        _savedLive.remove(item.id);
      }
    });
    final settings = context.read<SettingsService>();
    settings.setUi('feeds.saved', _bookmarked.toList());
    settings.setUi(
      'feeds.savedItems',
      _savedLive.values.map((e) => e.toJson()).toList(),
    );
  }

  List<FeedItem> get _allItems {
    final liveIds = _live.map((l) => l.id).toSet();
    return [
      ..._live.map(FeedItem.fromLive),
      ..._savedLive.values
          .where((l) => !liveIds.contains(l.id))
          .map(FeedItem.fromLive),
      ..._allFeeds,
    ];
  }

  static const _categories = [
    'All',
    'Videos',
    'AI & Research',
    'Tech & Dev',
    'Space & Science',
    'Web & Frontend',
    'Backend & Systems',
    'Databases',
    'Mobile & Android',
    'CS Concepts',
    'Saved',
  ];

  static const List<FeedItem> _allFeeds = [
    FeedItem(
      id: 'ai-transformer-attention',
      title: 'Attention Mechanisms in Large Language Models: From Scaled Dot-Product to FlashAttention-3',
      category: 'AI & Research',
      source: 'arXiv / Stanford AI Lab',
      summary: 'A mathematical and architectural breakdown of self-attention complexity, memory bandwidth bottlenecks in GPUs, and how FlashAttention optimizes SRAM tiles to achieve 3-5x throughput.',
      takeaways: [
        'Standard attention requires O(N²) memory bandwidth due to intermediate NxN attention matrices.',
        'FlashAttention tiles query, key, and value vectors into high-speed GPU SRAM, avoiding HBM round-trips.',
        'FlashAttention-3 leverages asynchronous Tensor Core hardware operations on modern Hopper architectures.',
      ],
      readTime: '8 min read',
      date: 'Today',
      url: 'https://arxiv.org/abs/2307.08691',
      level: 'Research Paper',
    ),
    FeedItem(
      id: 'db-lsm-vs-btree',
      title: 'LSM-Trees vs B+ Trees: Write Amplification and Storage Engine Tradeoffs',
      category: 'Databases',
      source: 'Database Systems Architecture',
      summary: 'Comparative analysis of RocksDB/Cassandra log-structured merge trees against PostgreSQL/InnoDB B+ trees for write-intensive workloads versus point-read low latency.',
      takeaways: [
        'B+ trees provide predictable O(log B N) reads with localized page cache hits.',
        'LSM trees turn random writes into sequential appends via MemTable and write-ahead log (WAL).',
        'Compaction strategies (leveled vs size-tiered) directly balance space amplification vs read amplification.',
      ],
      readTime: '6 min read',
      date: 'Yesterday',
      url: 'https://en.wikipedia.org/wiki/Log-structured_merge-tree',
      level: 'Concept',
    ),
    FeedItem(
      id: 'backend-raft-consensus',
      title: 'The Raft Consensus Algorithm: Leader Election and Replicated State Machines Explained',
      category: 'Backend & Systems',
      source: 'Distributed Systems Journal',
      summary: 'Understand quorum-based consensus, randomized split-vote timers, log replication invariant safety checks, and joint consensus configuration changes.',
      takeaways: [
        'Leader election uses randomized heartbeats (150-300ms) to prevent split-brain vote stalemates.',
        'Logs are strictly monotonic: entries committed by the majority are guaranteed to survive leader crashes.',
        'Raft guarantees state machine safety by ensuring a candidate with stale logs can never win an election.',
      ],
      readTime: '10 min read',
      date: '2 days ago',
      url: 'https://raft.github.io/',
      level: 'Deep Dive',
    ),
    FeedItem(
      id: 'space-jwst-redshift',
      title: 'James Webb Space Telescope Uncovers Galaxy Candidates at Redshift z > 14',
      category: 'Space & Science',
      source: 'NASA / ESA Astrophysics',
      summary: 'Observations from JWST NIRCam reveal early universe stellar populations forming merely 300 million years after the Big Bang, challenging standard primordial star formation models.',
      takeaways: [
        'High redshift (z > 14) stretches ultraviolet light into infrared wavelengths detectable only by NIRCam.',
        'Spectroscopic confirmation reveals metallicity ratios indicating early supermassive black hole seeds.',
        'Revises cosmological simulations regarding cosmic reionization epochs.',
      ],
      readTime: '5 min read',
      date: '2 days ago',
      url: 'https://www.nasa.gov/mission/webb-space-telescope/',
      level: 'Research Paper',
    ),
    FeedItem(
      id: 'cs-zero-knowledge-snarks',
      title: 'Zero-Knowledge Proofs: How zk-SNARKs and Plonk Verify Computation Without Revealing Secrets',
      category: 'CS Concepts',
      source: 'Cryptography & Theoretical CS',
      summary: 'Interactive and non-interactive zero-knowledge proofs explained through arithmetic circuits, polynomial commitments (KZG), and elliptic curve pairings.',
      takeaways: [
        'Computations are expressed as R1CS (Rank-1 Constraint Systems) or custom PLONK gates.',
        'The Prover evaluates polynomials at secret evaluation points using elliptic curve homomorphic encryption.',
        'The Verifier checks proof validity in sub-second time without learning witness data.',
      ],
      readTime: '12 min read',
      date: '3 days ago',
      url: 'https://zcash.github.io/halo2/',
      level: 'Deep Dive',
    ),
    FeedItem(
      id: 'web-wasm-gc-thread',
      title: 'WebAssembly GC and Multi-Threading: Native Speed on the Modern Web Platform',
      category: 'Web & Frontend',
      source: 'Web Standards & V8 Team',
      summary: 'How WasmGC enables garbage-collected languages (Dart, Kotlin, Java) to run without bundling heavy runtime VMs, utilizing browser memory management directly.',
      takeaways: [
        'WasmGC passes object references to the host browser garbage collector, preventing duplicate heaps.',
        'SharedArrayBuffer and WebAssembly threads enable true parallel processing in Web Workers.',
        'Direct DOM interop avoids serialization overhead for 60fps canvas and UI pipelines.',
      ],
      readTime: '7 min read',
      date: '4 days ago',
      url: 'https://webassembly.org/',
      level: 'Concept',
    ),
    FeedItem(
      id: 'android-art-profile-guided',
      title: 'Android ART Runtime & Profile-Guided Compilation (PGO): App Startup Optimization',
      category: 'Mobile & Android',
      source: 'Android Developers Blog',
      summary: 'Deep dive into Android Runtime (ART) dex2oat compiler, baseline profiles, ahead-of-time (AOT) compilation, and reducing app launch latency by up to 40%.',
      takeaways: [
        'Baseline profiles pre-compile critical execution paths before first app launch via Google Play.',
        'Cloud profiles aggregate user trace data across fleet devices to guide JIT warmup heuristics.',
        'Reduces frame jank during cold starts by avoiding runtime bytecode interpretation.',
      ],
      readTime: '6 min read',
      date: '5 days ago',
      url: 'https://developer.android.com/topic/performance/baselineprofiles/overview',
      level: 'Deep Dive',
    ),
    FeedItem(
      id: 'tech-ebpf-linux-kernel',
      title: 'eBPF in Modern Linux: Safe Kernel Space Programmability Without Modifying Core Modules',
      category: 'Tech & Dev',
      source: 'Linux Systems & Cloud Native',
      summary: 'Extended Berkeley Packet Filter (eBPF) allows verified sandboxed bytecode execution directly inside the Linux kernel for observability, low-latency networking, and security auditing.',
      takeaways: [
        'In-kernel in-flight verifier guarantees bytecode safety (no infinite loops or unprivileged memory access).',
        'eBPF maps provide lock-free shared memory between kernel space probes and user space agents.',
        'Powers high-performance packet routing (XDP) capable of handling millions of packets per second.',
      ],
      readTime: '9 min read',
      date: '6 days ago',
      url: 'https://ebpf.io/',
      level: 'Deep Dive',
    ),
  ];

  @override
  Widget build(BuildContext context) {
    final filtered = _allItems.where((f) {
      if (_selectedCategory == 'Saved') {
        if (!_bookmarked.contains(f.id)) return false;
      } else if (_selectedCategory != 'All' &&
          f.category != _selectedCategory) {
        return false;
      }
      if (_query.isEmpty) return true;
      final q = _query.toLowerCase();
      return f.title.toLowerCase().contains(q) ||
          f.summary.toLowerCase().contains(q) ||
          f.source.toLowerCase().contains(q);
    }).toList();

    return Scaffold(
      backgroundColor: WebDeckTheme.background,
      body: SafeArea(
        child: Column(
          children: [
            // Header
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 16, 20, 12),
              child: Row(
                children: [
                  Container(
                    width: 38,
                    height: 38,
                    decoration: BoxDecoration(
                      color: WebDeckTheme.primary.withValues(alpha: 0.15),
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(
                        color: WebDeckTheme.primary.withValues(alpha: 0.3),
                      ),
                    ),
                    child: const Icon(
                      Icons.school,
                      color: WebDeckTheme.primary,
                      size: 20,
                    ),
                  ),
                  const SizedBox(width: 12),
                  const Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Learning Feeds',
                          style: TextStyle(
                            fontSize: 18,
                            fontWeight: FontWeight.w700,
                            color: WebDeckTheme.textPrimary,
                          ),
                        ),
                        Text(
                          'Latest articles and videos · pull down to refresh',
                          style: TextStyle(
                            fontSize: 12,
                            color: WebDeckTheme.textSecondary,
                          ),
                        ),
                      ],
                    ),
                  ),
                  _viewMenu(),
                  if (_loading)
                    const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  else
                    IconButton(
                      tooltip: _updatedAt == null
                          ? 'Refresh'
                          : 'Refresh (updated ${FeedItem._ago(_updatedAt!)})',
                      onPressed: () => _refreshKey.currentState?.show(),
                      icon: const Icon(Icons.refresh),
                    ),
                ],
              ),
            ),

            // Search Bar
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 4),
              child: TextField(
                style: const TextStyle(
                  fontSize: 13,
                  color: WebDeckTheme.textPrimary,
                ),
                decoration: InputDecoration(
                  hintText: 'Search concepts, research papers, topics…',
                  hintStyle: const TextStyle(
                    color: WebDeckTheme.textSecondary,
                    fontSize: 13,
                  ),
                  prefixIcon: const Icon(
                    Icons.search,
                    size: 18,
                    color: WebDeckTheme.textSecondary,
                  ),
                  suffixIcon: _query.isNotEmpty
                      ? IconButton(
                          icon: const Icon(Icons.clear, size: 16),
                          onPressed: () => setState(() => _query = ''),
                        )
                      : null,
                  isDense: true,
                  contentPadding: const EdgeInsets.symmetric(
                    horizontal: 14,
                    vertical: 10,
                  ),
                  filled: true,
                  fillColor: WebDeckTheme.surface,
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(10),
                    borderSide: const BorderSide(color: WebDeckTheme.border),
                  ),
                  enabledBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(10),
                    borderSide: const BorderSide(color: WebDeckTheme.border),
                  ),
                ),
                onChanged: (v) => setState(() => _query = v.trim()),
              ),
            ),

            // Category Filter Pills
            SizedBox(
              height: 46,
              child: ListView.separated(
                padding: const EdgeInsets.symmetric(
                  horizontal: 20,
                  vertical: 8,
                ),
                scrollDirection: Axis.horizontal,
                itemCount: _categories.length,
                separatorBuilder: (_, _) => const SizedBox(width: 8),
                itemBuilder: (ctx, i) {
                  final cat = _categories[i];
                  final isSelected = _selectedCategory == cat;
                  return ChoiceChip(
                    label: Text(
                      cat == 'Saved' ? '★ Saved (${_bookmarked.length})' : cat,
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: isSelected
                            ? FontWeight.w600
                            : FontWeight.w500,
                        color: isSelected
                            ? Colors.white
                            : WebDeckTheme.textSecondary,
                      ),
                    ),
                    selected: isSelected,
                    selectedColor: WebDeckTheme.primary,
                    backgroundColor: WebDeckTheme.surface,
                    showCheckmark: false,
                    padding: const EdgeInsets.symmetric(horizontal: 10),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(20),
                      side: BorderSide(
                        color: isSelected
                            ? WebDeckTheme.primary
                            : WebDeckTheme.border,
                      ),
                    ),
                    onSelected: (_) => _setCategory(cat),
                  );
                },
              ),
            ),

            const Divider(height: 1, color: WebDeckTheme.border),
            if (_error != null)
              Container(
                width: double.infinity,
                color: WebDeckTheme.accentRed.withValues(alpha: 0.12),
                padding: const EdgeInsets.symmetric(
                  horizontal: 20,
                  vertical: 6,
                ),
                child: Text(
                  _error!,
                  style: const TextStyle(
                    fontSize: 12,
                    color: WebDeckTheme.accentRed,
                  ),
                ),
              ),

            // Articles List
            Expanded(
              child: RefreshIndicator(
                key: _refreshKey,
                onRefresh: _refresh,
                child: filtered.isEmpty
                    ? ListView(
                        physics: const AlwaysScrollableScrollPhysics(),
                        children: [
                          const SizedBox(height: 80),
                          Center(
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(
                                  _selectedCategory == 'Saved'
                                      ? Icons.bookmark_border
                                      : Icons.article_outlined,
                                  size: 40,
                                  color: WebDeckTheme.textSecondary,
                                ),
                                const SizedBox(height: 10),
                                Text(
                                  _selectedCategory == 'Saved'
                                      ? 'No saved articles yet. Bookmark feeds to read offline!'
                                      : 'No learning feeds found for this filter.',
                                  style: const TextStyle(
                                    color: WebDeckTheme.textSecondary,
                                    fontSize: 13,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      )
                    : LayoutBuilder(
                        builder: (ctx, c) => _buildFeed(filtered, c.maxWidth),
                      ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  // ------------------------------------------------------------ layouts

  /// Where the text sits next to the picture: 'left' (picture on the right),
  /// 'right' (picture on the left) or 'bottom' (picture above).
  String _placement(double width, {required bool grid}) {
    if (_textPos != 'auto') return _textPos;
    if (grid) return 'bottom';
    return width >= 720 ? 'right' : 'bottom';
  }

  Widget _buildFeed(List<FeedItem> items, double width) {
    const pad = EdgeInsets.all(20);
    final inner = width - pad.horizontal;
    switch (_view) {
      case 'list':
        return ListView.separated(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: pad,
          itemCount: items.length,
          separatorBuilder: (_, _) => const SizedBox(height: 8),
          itemBuilder: (_, i) =>
              _listRow(items[i], imageRight: _textPos == 'left'),
        );
      case 'grid':
        final place = _placement(inner, grid: true);
        // Side-by-side tiles need more room than stacked ones.
        final minTile = place == 'bottom' ? 300.0 : 520.0;
        final cols = (inner / minTile).floor().clamp(1, 6);
        final rows = (items.length / cols).ceil();
        return ListView.separated(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: pad,
          itemCount: rows,
          separatorBuilder: (_, _) => const SizedBox(height: 14),
          itemBuilder: (_, r) => IntrinsicHeight(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                for (var c = 0; c < cols; c++) ...[
                  if (c > 0) const SizedBox(width: 14),
                  Expanded(
                    child: r * cols + c < items.length
                        ? _card(items[r * cols + c], place, compact: true)
                        : const SizedBox.shrink(),
                  ),
                ],
              ],
            ),
          ),
        );
      default:
        final place = _placement(inner, grid: false);
        return ListView.separated(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: pad,
          itemCount: items.length,
          separatorBuilder: (_, _) => const SizedBox(height: 14),
          itemBuilder: (_, i) => Center(
            child: ConstrainedBox(
              constraints: BoxConstraints(
                maxWidth: place == 'bottom' ? 820 : 1100,
              ),
              child: _card(items[i], place),
            ),
          ),
        );
    }
  }

  /// A full card: picture plus text, the text left of, right of or below the picture.
  Widget _card(FeedItem item, String place, {bool compact = false}) {
    final hasImage = item.imageUrl != null && item.imageUrl!.isNotEmpty;
    final body = _cardBody(item, compact: compact);
    Widget content;
    if (!hasImage) {
      content = body;
    } else if (place == 'bottom') {
      content = Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _FeedMedia(item: item, onOpen: () => _open(item)),
          body,
        ],
      );
    } else {
      final media = SizedBox(
        width: compact ? 200 : 320,
        child: _FeedMedia(
          item: item,
          onOpen: () => _open(item),
          bottomGap: false,
        ),
      );
      content = Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: place == 'right'
            ? [media, const SizedBox(width: 16), Expanded(child: body)]
            : [Expanded(child: body), const SizedBox(width: 16), media],
      );
    }
    return Container(
      decoration: BoxDecoration(
        color: WebDeckTheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: WebDeckTheme.border),
      ),
      padding: EdgeInsets.all(compact ? 12 : 16),
      child: content,
    );
  }

  /// One compact line per item: thumbnail, title, source and date.
  Widget _listRow(FeedItem item, {required bool imageRight}) {
    final isBookmarked = _bookmarked.contains(item.id);
    final hasImage = item.imageUrl != null && item.imageUrl!.isNotEmpty;
    final thumb = SizedBox(
      width: 112,
      child: hasImage
          ? _FeedMedia(
              item: item,
              onOpen: () => _open(item),
              bottomGap: false,
              small: true,
            )
          : AspectRatio(
              aspectRatio: 16 / 9,
              child: Container(
                decoration: BoxDecoration(
                  color: WebDeckTheme.surfaceSubtle,
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Icon(
                  item.isVideo ? Icons.ondemand_video : Icons.article_outlined,
                  color: WebDeckTheme.textSecondary,
                  size: 20,
                ),
              ),
            ),
    );
    final text = Expanded(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            item.title,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
              fontSize: 14,
              fontWeight: FontWeight.w700,
              color: WebDeckTheme.textPrimary,
              height: 1.3,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            '${item.category} · ${item.source} · ${item.readTime} · ${item.date}',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
              fontSize: 11.5,
              color: WebDeckTheme.textSecondary,
            ),
          ),
        ],
      ),
    );
    return Material(
      color: WebDeckTheme.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: const BorderSide(color: WebDeckTheme.border),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => _open(item),
        child: Padding(
          padding: const EdgeInsets.all(10),
          child: Row(
            children: [
              if (!imageRight) ...[thumb, const SizedBox(width: 12)],
              text,
              if (imageRight) ...[const SizedBox(width: 12), thumb],
              IconButton(
                icon: Icon(
                  isBookmarked ? Icons.bookmark : Icons.bookmark_border,
                  color: isBookmarked
                      ? WebDeckTheme.accentGreen
                      : WebDeckTheme.textSecondary,
                  size: 18,
                ),
                tooltip: isBookmarked ? 'Remove Bookmark' : 'Bookmark to Saved',
                visualDensity: VisualDensity.compact,
                onPressed: () => _toggleBookmark(item),
              ),
            ],
          ),
        ),
      ),
    );
  }

  /// Category, title, source, summary, takeaways and actions.
  Widget _cardBody(FeedItem item, {bool compact = false}) {
    final isBookmarked = _bookmarked.contains(item.id);
    final isExpanded = _expanded.contains(item.id);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        // Source & Category & Level (wraps onto a second line in narrow cards)
        Wrap(
          spacing: 8,
          runSpacing: 6,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
              decoration: BoxDecoration(
                color: WebDeckTheme.primary.withValues(alpha: 0.15),
                borderRadius: BorderRadius.circular(6),
              ),
              child: Text(
                item.category,
                style: const TextStyle(
                  color: WebDeckTheme.primary,
                  fontSize: 11,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
              decoration: BoxDecoration(
                color: WebDeckTheme.surfaceSubtle,
                borderRadius: BorderRadius.circular(6),
                border: Border.all(color: WebDeckTheme.border),
              ),
              child: Text(
                item.level,
                style: const TextStyle(
                  color: WebDeckTheme.textSecondary,
                  fontSize: 10,
                  fontWeight: FontWeight.w500,
                ),
              ),
            ),
            Text(
              '${item.readTime} · ${item.date}',
              style: const TextStyle(
                color: WebDeckTheme.textSecondary,
                fontSize: 11,
              ),
            ),
          ],
        ),
        const SizedBox(height: 10),

        // Title
        GestureDetector(
          onTap: () => _open(item),
          child: Text(
            item.title,
            style: const TextStyle(
              fontSize: 15,
              fontWeight: FontWeight.w700,
              color: WebDeckTheme.textPrimary,
              height: 1.35,
            ),
          ),
        ),
        const SizedBox(height: 6),

        // Source
        Text(
          'Source: ${item.source}',
          style: const TextStyle(
            fontSize: 11,
            color: WebDeckTheme.textSecondary,
            fontStyle: FontStyle.italic,
          ),
        ),
        const SizedBox(height: 10),

        // Summary
        Text(
          item.summary,
          maxLines: isExpanded ? null : (compact ? 3 : 4),
          overflow: isExpanded ? null : TextOverflow.ellipsis,
          style: const TextStyle(
            fontSize: 13,
            color: WebDeckTheme.textSecondary,
            height: 1.45,
          ),
        ),

        // Key Takeaways expandable
        if (isExpanded && item.takeaways.isNotEmpty) ...[
          const SizedBox(height: 12),
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: WebDeckTheme.surfaceSubtle,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: WebDeckTheme.border),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Row(
                  children: [
                    Icon(
                      Icons.lightbulb_outline,
                      size: 15,
                      color: WebDeckTheme.accentGreen,
                    ),
                    SizedBox(width: 6),
                    Text(
                      'Key Learnings & Takeaways:',
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w700,
                        color: WebDeckTheme.textPrimary,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                for (final point in item.takeaways)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 6),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          '• ',
                          style: TextStyle(color: WebDeckTheme.primary),
                        ),
                        Expanded(
                          child: Text(
                            point,
                            style: const TextStyle(
                              fontSize: 12,
                              color: WebDeckTheme.textPrimary,
                              height: 1.4,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
              ],
            ),
          ),
        ],

        const SizedBox(height: 12),

        // Action Buttons
        Row(
          children: [
            if (item.takeaways.isEmpty)
              Flexible(
                child: TextButton.icon(
                  icon: Icon(
                    item.isVideo
                        ? Icons.play_circle_outline
                        : Icons.article_outlined,
                    size: 16,
                  ),
                  label: Text(
                    item.isVideo ? 'Watch' : 'Read',
                    overflow: TextOverflow.ellipsis,
                  ),
                  style: TextButton.styleFrom(
                    foregroundColor: WebDeckTheme.primary,
                    visualDensity: VisualDensity.compact,
                  ),
                  onPressed: () => _open(item),
                ),
              )
            else
              Flexible(
                child: TextButton.icon(
                  icon: Icon(
                    isExpanded ? Icons.expand_less : Icons.expand_more,
                    size: 16,
                  ),
                  label: Text(
                    isExpanded ? 'Hide Notes' : 'Key Takeaways',
                    overflow: TextOverflow.ellipsis,
                  ),
                  style: TextButton.styleFrom(
                    foregroundColor: WebDeckTheme.primary,
                    visualDensity: VisualDensity.compact,
                  ),
                  onPressed: () {
                    setState(() {
                      if (isExpanded) {
                        _expanded.remove(item.id);
                      } else {
                        _expanded.add(item.id);
                      }
                    });
                  },
                ),
              ),
            const Spacer(),
            IconButton(
              icon: Icon(
                isBookmarked ? Icons.bookmark : Icons.bookmark_border,
                color: isBookmarked
                    ? WebDeckTheme.accentGreen
                    : WebDeckTheme.textSecondary,
                size: 18,
              ),
              tooltip: isBookmarked ? 'Remove Bookmark' : 'Bookmark to Saved',
              visualDensity: VisualDensity.compact,
              onPressed: () => _toggleBookmark(item),
            ),
            IconButton(
              icon: const Icon(
                Icons.open_in_new,
                size: 16,
                color: WebDeckTheme.textSecondary,
              ),
              tooltip: 'Read Original Publication',
              visualDensity: VisualDensity.compact,
              onPressed: () => _open(item),
            ),
          ],
        ),
      ],
    );
  }

  Widget _viewMenu() => PopupMenuButton<String>(
    tooltip: 'View options',
    icon: Icon(switch (_view) {
      'grid' => Icons.grid_view_rounded,
      'list' => Icons.view_list_rounded,
      _ => Icons.view_agenda_outlined,
    }),
    onSelected: (v) {
      final settings = context.read<SettingsService>();
      if (v.startsWith('text:')) {
        setState(() => _textPos = v.substring(5));
        settings.setUi('feeds.textPos', _textPos);
      } else {
        setState(() => _view = v);
        settings.setUi('feeds.view', _view);
      }
    },
    itemBuilder: (_) => [
      const PopupMenuItem<String>(
        enabled: false,
        height: 28,
        child: Text(
          'View',
          style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
        ),
      ),
      for (final (v, icon, label) in [
        ('full', Icons.view_agenda_outlined, 'Full cards'),
        ('grid', Icons.grid_view_rounded, 'Grid'),
        ('list', Icons.view_list_rounded, 'List'),
      ])
        CheckedPopupMenuItem(
          value: v,
          checked: _view == v,
          child: Row(
            children: [
              Icon(icon, size: 18),
              const SizedBox(width: 10),
              Text(label),
            ],
          ),
        ),
      const PopupMenuDivider(),
      const PopupMenuItem<String>(
        enabled: false,
        height: 28,
        child: Text(
          'Text position',
          style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
        ),
      ),
      for (final (v, label) in [
        ('auto', 'Auto (fits the screen)'),
        ('left', 'Text on the left'),
        ('right', 'Text on the right'),
        ('bottom', 'Text below the picture'),
      ])
        CheckedPopupMenuItem(
          value: 'text:$v',
          checked: _textPos == v,
          // A list row is a single line: the picture sits left or right of the text.
          enabled: !(_view == 'list' && v == 'bottom'),
          child: Text(label),
        ),
    ],
  );

  Future<void> _open(FeedItem item) async {
    final uri = Uri.tryParse(item.url);
    if (uri == null) return;
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  }
}

/// 16:9 cover image; videos get a play badge.
class _FeedMedia extends StatelessWidget {
  final FeedItem item;
  final VoidCallback onOpen;
  final bool bottomGap;
  final bool small;
  const _FeedMedia({
    required this.item,
    required this.onOpen,
    this.bottomGap = true,
    this.small = false,
  });

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.only(bottom: bottomGap ? 12 : 0),
      child: GestureDetector(
        onTap: onOpen,
        child: ClipRRect(
          borderRadius: BorderRadius.circular(small ? 8 : 10),
          child: AspectRatio(
            aspectRatio: 16 / 9,
            child: Stack(
              fit: StackFit.expand,
              children: [
                Image.network(
                  item.imageUrl!,
                  fit: BoxFit.cover,
                  errorBuilder: (_, _, _) => Container(
                    color: WebDeckTheme.surfaceSubtle,
                    child: Icon(
                      item.isVideo
                          ? Icons.ondemand_video
                          : Icons.image_not_supported_outlined,
                      color: WebDeckTheme.textSecondary,
                    ),
                  ),
                  loadingBuilder: (_, child, progress) => progress == null
                      ? child
                      : Container(color: WebDeckTheme.surfaceSubtle),
                ),
                if (item.isVideo)
                  Center(
                    child: Container(
                      padding: EdgeInsets.all(small ? 4 : 10),
                      decoration: BoxDecoration(
                        color: Colors.black.withValues(alpha: 0.6),
                        shape: BoxShape.circle,
                      ),
                      child: Icon(
                        Icons.play_arrow_rounded,
                        color: Colors.white,
                        size: small ? 18 : 36,
                      ),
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
