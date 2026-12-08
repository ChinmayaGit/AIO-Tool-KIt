import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:path/path.dart' as p;

import '../../../../data/models/installed_app.dart';
import '../../../core/theme.dart';
import '../view_models/catalog_view_model.dart';

/// Installs a custom extension (a .zip or folder with a webdeck.json).
/// Plain web projects are refused by the repository.
Future<void> showUploadExtensionDialog(
  BuildContext context,
  CatalogViewModel viewModel, {
  void Function(InstalledApp app)? onInstalled,
}) {
  return showDialog<void>(
    context: context,
    barrierDismissible: !viewModel.isInstalling,
    builder: (_) => UploadExtensionDialog(
      viewModel: viewModel,
      onInstalled: onInstalled,
    ),
  );
}

class UploadExtensionDialog extends StatefulWidget {
  final CatalogViewModel viewModel;
  final void Function(InstalledApp app)? onInstalled;

  const UploadExtensionDialog({
    super.key,
    required this.viewModel,
    this.onInstalled,
  });

  @override
  State<UploadExtensionDialog> createState() => _UploadExtensionDialogState();
}

class _UploadExtensionDialogState extends State<UploadExtensionDialog> {
  bool _busy = false;

  bool get _isInstalling => _busy || widget.viewModel.isInstalling;

  InstalledApp? _findDuplicate(String name) {
    final clean = name.trim().toLowerCase();
    for (final a in widget.viewModel.apps) {
      if (a.name.toLowerCase() == clean || a.id.toLowerCase().endsWith(clean)) {
        return a;
      }
    }
    return null;
  }

  Future<bool> _confirmReplace(InstalledApp existing) async {
    final result = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: WebDeckTheme.surface,
        title: const Text('Replace extension?'),
        content: Text(
          '"${existing.name}" is already installed. Replace it with this version? Its saved data is kept.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Replace'),
          ),
        ],
      ),
    );
    return result ?? false;
  }

  Future<void> _install(String sourceName, Future<bool> Function() run) async {
    if (_isInstalling) return;
    final duplicate = _findDuplicate(sourceName);
    if (duplicate != null && !await _confirmReplace(duplicate)) return;
    if (!mounted) return;

    setState(() => _busy = true);
    var success = false;
    try {
      success = await run();
    } catch (_) {
      success = false;
    }
    if (!mounted) return;
    if (!success) {
      setState(() => _busy = false);
      return;
    }
    final installed = widget.viewModel.lastInstalledApp;
    final messenger = ScaffoldMessenger.of(context);
    Navigator.of(context).pop();
    messenger.showSnackBar(
      SnackBar(
        content: Text('${installed?.name ?? 'Extension'} installed'),
        backgroundColor: WebDeckTheme.accentGreen,
      ),
    );
    if (installed != null) widget.onInstalled?.call(installed);
  }

  Future<void> _pickZip() async {
    try {
      final result = await FilePicker.pickFile(
        type: FileType.custom,
        allowedExtensions: ['zip'],
      );
      final path = result?.path;
      if (!mounted || path == null) return;
      await _install(
        p.basenameWithoutExtension(path),
        () => widget.viewModel.installFromLocalZipFile(zipFile: File(path)),
      );
    } catch (e) {
      _showError('Could not open the file: $e');
    }
  }

  Future<void> _pickFolder() async {
    try {
      final path = await FilePicker.getDirectoryPath();
      if (!mounted || path == null) return;
      await _install(
        p.basename(path),
        () => widget.viewModel.installFromLocalDirectory(directory: Directory(path)),
      );
    } catch (e) {
      _showError('Could not open the folder: $e');
    }
  }

  void _showError(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.viewModel,
      builder: (context, _) {
        final busy = _isInstalling;
        final progress = widget.viewModel.currentInstallProgress;
        final error = widget.viewModel.errorMessage?.replaceFirst('Exception: ', '');

        final zipButton = OutlinedButton.icon(
          style: OutlinedButton.styleFrom(
            padding: const EdgeInsets.symmetric(vertical: 14),
            side: const BorderSide(color: WebDeckTheme.border),
          ),
          onPressed: busy ? null : _pickZip,
          icon: const Icon(Icons.archive),
          label: const Text('Pick .zip'),
        );
        final folderButton = OutlinedButton.icon(
          style: OutlinedButton.styleFrom(
            padding: const EdgeInsets.symmetric(vertical: 14),
            side: const BorderSide(color: WebDeckTheme.border),
          ),
          onPressed: busy ? null : _pickFolder,
          icon: const Icon(Icons.folder),
          label: const Text('Pick folder'),
        );

        return PopScope(
          canPop: !busy,
          child: Dialog(
            insetPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 20),
            backgroundColor: WebDeckTheme.surface,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(16),
              side: const BorderSide(color: WebDeckTheme.border),
            ),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 520),
              child: ListView(
                shrinkWrap: true,
                padding: const EdgeInsets.fromLTRB(20, 20, 20, 16),
                children: [
                  Row(
                    children: [
                      const Icon(Icons.upload_file, color: WebDeckTheme.primary),
                      const SizedBox(width: 10),
                      const Expanded(
                        child: Text(
                          'Upload extension',
                          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
                        ),
                      ),
                      if (!busy)
                        IconButton(
                          icon: const Icon(Icons.close, size: 20),
                          onPressed: () => Navigator.of(context).pop(),
                        ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  const Text(
                    'Pick a .zip or a folder that contains a webdeck.json. '
                    'Plain websites and web projects can\'t be installed.',
                    style: TextStyle(fontSize: 13, color: WebDeckTheme.textSecondary, height: 1.4),
                  ),
                  const SizedBox(height: 16),
                  if (busy) ...[
                    Text(
                      progress?.message ?? 'Installing…',
                      style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                    ),
                    const SizedBox(height: 10),
                    LinearProgressIndicator(
                      value: progress?.progress,
                      minHeight: 6,
                      borderRadius: BorderRadius.circular(4),
                    ),
                  ] else
                    LayoutBuilder(
                      builder: (context, constraints) => constraints.maxWidth < 360
                          ? Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [zipButton, const SizedBox(height: 8), folderButton],
                            )
                          : Row(
                              children: [
                                Expanded(child: zipButton),
                                const SizedBox(width: 12),
                                Expanded(child: folderButton),
                              ],
                            ),
                    ),
                  if (error != null && !busy) ...[
                    const SizedBox(height: 12),
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: WebDeckTheme.accentRed.withValues(alpha: 0.1),
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(color: WebDeckTheme.accentRed.withValues(alpha: 0.3)),
                      ),
                      child: Text(
                        error,
                        style: const TextStyle(fontSize: 12, color: WebDeckTheme.accentRed),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}
