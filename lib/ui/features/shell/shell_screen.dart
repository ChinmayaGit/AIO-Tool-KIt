import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../../runtime/notification_service.dart';
import '../../../runtime/settings_service.dart';
import '../../../runtime/tools_service.dart';
import '../../core/theme.dart';
import '../activity/activity_screen.dart';
import '../catalog/views/home_screen.dart';
import '../feeds/feeds_screen.dart';
import '../settings/settings_screen.dart';
import '../store/store_screen.dart';
import 'app_launcher.dart';

/// Top-level navigation: installed Apps, Store, Activity and Settings.
class ShellScreen extends StatefulWidget {
  const ShellScreen({super.key});

  @override
  State<ShellScreen> createState() => _ShellScreenState();
}

class _ShellScreenState extends State<ShellScreen> {
  late final ShellNavigation _nav;

  @override
  void initState() {
    super.initState();
    _nav = context.read<ShellNavigation>();
    _nav.addListener(_onNav);
  }

  @override
  void dispose() {
    _nav.removeListener(_onNav);
    super.dispose();
  }

  int _previous = 0;

  void _onNav() {
    // Leaving Activity marks notifications as read.
    if (_previous == ShellNavigation.activity && _nav.value != ShellNavigation.activity) {
      context.read<NotificationService>().markAllRead();
    }
    _previous = _nav.value;
    setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final unread = context.select<NotificationService, int>((n) => n.unreadCount);
    final running = context.select<ToolsService, int>((t) => t.runningTaskCount);
    final showFeeds = context.select<SettingsService, bool>((s) => s.showFeeds);
    final activityBadge = unread + running;

    final destinations = [
      (const Icon(Icons.grid_view_outlined), const Icon(Icons.grid_view_rounded), 'Apps', ShellNavigation.apps),
      (const Icon(Icons.storefront_outlined), const Icon(Icons.storefront), 'Store', ShellNavigation.store),
      if (showFeeds)
        (const Icon(Icons.school_outlined), const Icon(Icons.school), 'Feeds', ShellNavigation.feeds),
      (const Icon(Icons.notifications_none), const Icon(Icons.notifications), 'Activity', ShellNavigation.activity),
      (const Icon(Icons.settings_outlined), const Icon(Icons.settings), 'Settings', ShellNavigation.settings),
    ];

    final body = IndexedStack(
      index: _nav.value.clamp(0, 4),
      children: const [
        HomeScreen(),
        StoreScreen(),
        ActivityScreen(),
        SettingsScreen(),
        FeedsScreen(),
      ],
    );

    final selectedIndex = destinations.indexWhere((d) => d.$4 == _nav.value);
    final activeIndex = selectedIndex >= 0 ? selectedIndex : 0;
    final items = [
      for (final d in destinations) _NavItem(icon: d.$1, selectedIcon: d.$2, label: d.$3, badge: d.$4 == ShellNavigation.activity ? activityBadge : 0),
    ];
    void go(int i) => _nav.value = destinations[i].$4;

    final wide = MediaQuery.sizeOf(context).width >= 720;
    if (wide) {
      return Scaffold(
        body: SafeArea(
          child: Row(
            children: [
              _SideRail(items: items, selected: activeIndex, onSelect: go),
              Expanded(child: body),
            ],
          ),
        ),
      );
    }
    return Scaffold(
      body: body,
      bottomNavigationBar: _BottomBar(items: items, selected: activeIndex, onSelect: go),
    );
  }
}

class _NavItem {
  const _NavItem({required this.icon, required this.selectedIcon, required this.label, this.badge = 0});
  final Widget icon;
  final Widget selectedIcon;
  final String label;
  final int badge;
}

/// Round icon button used by the sidebar and bottom bar: white when selected, glass otherwise.
class _NavButton extends StatelessWidget {
  const _NavButton({required this.item, required this.selected, required this.onTap, this.size = 48});
  final _NavItem item;
  final bool selected;
  final VoidCallback onTap;
  final double size;

  @override
  Widget build(BuildContext context) {
    final icon = IconTheme(
      data: IconThemeData(color: selected ? Colors.black : WebDeckTheme.textPrimary.withValues(alpha: 0.85), size: 21),
      child: selected ? item.selectedIcon : item.icon,
    );
    return Semantics(
      button: true,
      selected: selected,
      label: item.label,
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          customBorder: const CircleBorder(),
          onTap: onTap,
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 180),
            width: size,
            height: size,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: selected ? Colors.white : Colors.white.withValues(alpha: 0.05),
              border: Border.all(color: selected ? Colors.white : Colors.white.withValues(alpha: 0.12)),
              boxShadow: selected ? [BoxShadow(color: Colors.white.withValues(alpha: 0.18), blurRadius: 18)] : null,
            ),
            child: Center(
              child: item.badge > 0
                  ? Badge(label: Text('${item.badge}'), backgroundColor: WebDeckTheme.primary, child: icon)
                  : icon,
            ),
          ),
        ),
      ),
    );
  }
}

class _SideRail extends StatelessWidget {
  const _SideRail({required this.items, required this.selected, required this.onSelect});
  final List<_NavItem> items;
  final int selected;
  final ValueChanged<int> onSelect;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: 84,
      child: Column(
        children: [
          const SizedBox(height: 18),
          Tooltip(
            message: WebDeckTheme.appName,
            child: Container(
              width: 48,
              height: 48,
              decoration: const BoxDecoration(shape: BoxShape.circle, color: WebDeckTheme.primary),
              clipBehavior: Clip.antiAlias,
              child: Image.asset(
                'assets/icons/app_icon.png',
                fit: BoxFit.cover,
                errorBuilder: (_, _, _) => const Icon(Icons.bolt_rounded, color: Colors.white),
              ),
            ),
          ),
          const SizedBox(height: 28),
          for (var i = 0; i < items.length; i++)
            Padding(
              padding: const EdgeInsets.only(bottom: 14),
              child: Tooltip(
                message: items[i].label,
                preferBelow: false,
                verticalOffset: 0,
                margin: const EdgeInsets.only(left: 70),
                child: _NavButton(item: items[i], selected: i == selected, onTap: () => onSelect(i)),
              ),
            ),
        ],
      ),
    );
  }
}

class _BottomBar extends StatelessWidget {
  const _BottomBar({required this.items, required this.selected, required this.onSelect});
  final List<_NavItem> items;
  final int selected;
  final ValueChanged<int> onSelect;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      minimum: const EdgeInsets.fromLTRB(14, 0, 14, 10),
      child: GlassPanel(
        radius: 32,
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.spaceAround,
          children: [
            for (var i = 0; i < items.length; i++)
              Expanded(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    _NavButton(item: items[i], selected: i == selected, onTap: () => onSelect(i), size: 44),
                    const SizedBox(height: 4),
                    Text(
                      items[i].label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 10.5,
                        fontWeight: i == selected ? FontWeight.w700 : FontWeight.w500,
                        color: i == selected ? WebDeckTheme.textPrimary : WebDeckTheme.textSecondary,
                      ),
                    ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}
