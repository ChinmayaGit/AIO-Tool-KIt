import 'dart:ui';

import 'package:flutter/material.dart';

/// Shared look for AIO Tool Kit: warm near-black backdrop with soft orange glows,
/// translucent "glass" cards, pill buttons and an orange accent.
class WebDeckTheme {
  static const appName = 'AIO Tool Kit';

  static const primary = Color(0xFFFF6B2C);
  static const primaryDark = Color(0xFFE5541A);
  static const amber = Color(0xFFFBBF24);
  static const background = Color(0xFF0B0A09);
  static const surface = Color(0xFF1A1816);
  static const surfaceSubtle = Color(0xFF24211E);
  static const border = Color(0xFF34302B);
  /// Top bars: the backdrop with a dark veil, so content scrolling under stays readable.
  static const bar = Color(0xE00B0A09);
  static const textPrimary = Color(0xFFF7F4F0);
  static const textSecondary = Color(0xFFA8A29B);
  static const accentGreen = Color(0xFF4ADE80);
  static const accentRed = Color(0xFFF87171);

  /// Translucent card fill and edge used across the app.
  static Color get glass => Colors.white.withValues(alpha: 0.055);
  static Color get glassStrong => Colors.white.withValues(alpha: 0.09);
  static Color get glassBorder => Colors.white.withValues(alpha: 0.09);

  static BoxDecoration glassBox({double radius = 24, Color? color}) => BoxDecoration(
        color: color ?? glass,
        borderRadius: BorderRadius.circular(radius),
        border: Border.all(color: glassBorder),
      );

  static ThemeData get darkTheme {
    final pill = RoundedRectangleBorder(borderRadius: BorderRadius.circular(999));
    final base = ThemeData(useMaterial3: true, brightness: Brightness.dark);
    return base.copyWith(
      scaffoldBackgroundColor: Colors.transparent,
      canvasColor: surface,
      colorScheme: const ColorScheme.dark(
        primary: primary,
        secondary: amber,
        tertiary: accentGreen,
        surface: surface,
        surfaceContainerHighest: surfaceSubtle,
        surfaceContainerHigh: surfaceSubtle,
        surfaceContainer: surface,
        surfaceContainerLow: surface,
        error: accentRed,
        onPrimary: Colors.white,
        onSecondary: Colors.black,
        onSurface: textPrimary,
        onSurfaceVariant: textSecondary,
        outline: border,
        outlineVariant: border,
      ),
      textTheme: base.textTheme.apply(bodyColor: textPrimary, displayColor: textPrimary),
      dividerTheme: DividerThemeData(color: glassBorder, thickness: 1, space: 1),
      pageTransitionsTheme: PageTransitionsTheme(
        builders: {
          for (final p in TargetPlatform.values) p: const _FadeThroughTransitionsBuilder(),
        },
      ),
      appBarTheme: const AppBarTheme(
        backgroundColor: Colors.transparent,
        surfaceTintColor: Colors.transparent,
        scrolledUnderElevation: 0,
        elevation: 0,
        centerTitle: false,
        foregroundColor: textPrimary,
        titleTextStyle: TextStyle(
          color: textPrimary,
          fontSize: 22,
          fontWeight: FontWeight.w700,
          letterSpacing: -0.2,
        ),
      ),
      cardTheme: CardThemeData(
        color: glass,
        elevation: 0,
        margin: EdgeInsets.zero,
        surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(22),
          side: BorderSide(color: glassBorder, width: 1),
        ),
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: surface,
        surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(26),
          side: BorderSide(color: glassBorder),
        ),
      ),
      bottomSheetTheme: const BottomSheetThemeData(
        backgroundColor: surface,
        surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(26))),
      ),
      popupMenuTheme: PopupMenuThemeData(
        color: surface,
        surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(18),
          side: BorderSide(color: glassBorder),
        ),
      ),
      menuTheme: MenuThemeData(
        style: MenuStyle(
          backgroundColor: const WidgetStatePropertyAll(surface),
          surfaceTintColor: const WidgetStatePropertyAll(Colors.transparent),
          shape: WidgetStatePropertyAll(RoundedRectangleBorder(borderRadius: BorderRadius.circular(18))),
        ),
      ),
      snackBarTheme: SnackBarThemeData(
        behavior: SnackBarBehavior.floating,
        backgroundColor: surfaceSubtle,
        contentTextStyle: const TextStyle(color: textPrimary),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      ),
      tooltipTheme: TooltipThemeData(
        decoration: BoxDecoration(color: surfaceSubtle, borderRadius: BorderRadius.circular(10), border: Border.all(color: glassBorder)),
        textStyle: const TextStyle(color: textPrimary, fontSize: 12),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: glass,
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(16),
          borderSide: BorderSide(color: glassBorder),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(16),
          borderSide: BorderSide(color: glassBorder),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(16),
          borderSide: const BorderSide(color: primary, width: 1.5),
        ),
        hintStyle: const TextStyle(color: textSecondary, fontSize: 14),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: primary,
          foregroundColor: Colors.white,
          elevation: 0,
          shape: pill,
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
          textStyle: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: primary,
          foregroundColor: Colors.white,
          shape: pill,
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
          textStyle: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: textPrimary,
          backgroundColor: glass,
          side: BorderSide(color: glassBorder),
          shape: pill,
          padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(foregroundColor: primary, shape: pill),
      ),
      iconButtonTheme: IconButtonThemeData(
        style: IconButton.styleFrom(foregroundColor: textPrimary),
      ),
      chipTheme: ChipThemeData(
        backgroundColor: glass,
        selectedColor: primary.withValues(alpha: 0.22),
        side: BorderSide(color: glassBorder),
        shape: pill,
        labelStyle: const TextStyle(color: textPrimary, fontSize: 13),
      ),
      switchTheme: SwitchThemeData(
        thumbColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.selected) ? Colors.white : textSecondary),
        trackColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.selected) ? primary : surfaceSubtle),
        trackOutlineColor: WidgetStatePropertyAll(glassBorder),
      ),
      checkboxTheme: CheckboxThemeData(
        fillColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.selected) ? primary : Colors.transparent),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(5)),
      ),
      progressIndicatorTheme: const ProgressIndicatorThemeData(color: primary, linearTrackColor: surfaceSubtle),
      listTileTheme: const ListTileThemeData(iconColor: textSecondary),
      tabBarTheme: const TabBarThemeData(
        labelColor: textPrimary,
        unselectedLabelColor: textSecondary,
        indicatorColor: primary,
        dividerColor: Colors.transparent,
      ),
      navigationBarTheme: NavigationBarThemeData(
        backgroundColor: Colors.transparent,
        indicatorColor: Colors.white,
        iconTheme: WidgetStateProperty.resolveWith(
          (s) => IconThemeData(color: s.contains(WidgetState.selected) ? Colors.black : textSecondary),
        ),
      ),
    );
  }
}

/// Cross-fade between pages. Pages are see-through over the shared backdrop, so
/// sliding or zooming them would show two pages at once.
class _FadeThroughTransitionsBuilder extends PageTransitionsBuilder {
  const _FadeThroughTransitionsBuilder();

  @override
  Widget buildTransitions<T>(
    PageRoute<T> route,
    BuildContext context,
    Animation<double> animation,
    Animation<double> secondaryAnimation,
    Widget child,
  ) {
    final enter = CurvedAnimation(parent: animation, curve: const Interval(0.35, 1, curve: Curves.easeOut));
    final leave = CurvedAnimation(parent: secondaryAnimation, curve: const Interval(0, 0.35, curve: Curves.easeIn));
    return FadeTransition(
      opacity: enter,
      child: FadeTransition(opacity: ReverseAnimation(leave), child: child),
    );
  }
}

/// The dark backdrop with warm light glows that sits behind every page.
class AppBackdrop extends StatelessWidget {
  const AppBackdrop({super.key});

  @override
  Widget build(BuildContext context) {
    return const DecoratedBox(
      decoration: BoxDecoration(color: WebDeckTheme.background),
      child: Stack(
        fit: StackFit.expand,
        children: [
          _Glow(alignment: Alignment(0.1, -1.25), color: Color(0xFFB4501E), radius: 1.05, opacity: 0.55),
          _Glow(alignment: Alignment(1.2, 1.1), color: Color(0xFF8A5A12), radius: 0.9, opacity: 0.35),
          _Glow(alignment: Alignment(-1.3, 0.6), color: Color(0xFF5B2A12), radius: 0.8, opacity: 0.35),
          // Vignette keeps the edges dark like a lit stage.
          DecoratedBox(
            decoration: BoxDecoration(
              gradient: RadialGradient(
                radius: 1.15,
                colors: [Color(0x00000000), Color(0x99000000)],
                stops: [0.55, 1],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _Glow extends StatelessWidget {
  const _Glow({required this.alignment, required this.color, required this.radius, required this.opacity});
  final Alignment alignment;
  final Color color;
  final double radius;
  final double opacity;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: RadialGradient(
          center: alignment,
          radius: radius,
          colors: [color.withValues(alpha: opacity), color.withValues(alpha: 0)],
        ),
      ),
    );
  }
}

/// A frosted panel: blurred backdrop, translucent fill, hairline edge.
class GlassPanel extends StatelessWidget {
  const GlassPanel({super.key, required this.child, this.radius = 24, this.padding, this.blur = 18});
  final Widget child;
  final double radius;
  final EdgeInsetsGeometry? padding;
  final double blur;

  @override
  Widget build(BuildContext context) {
    return ClipRRect(
      borderRadius: BorderRadius.circular(radius),
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: blur, sigmaY: blur),
        child: Container(
          padding: padding,
          decoration: WebDeckTheme.glassBox(radius: radius, color: Colors.white.withValues(alpha: 0.06)),
          child: child,
        ),
      ),
    );
  }
}
