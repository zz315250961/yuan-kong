import 'package:flutter/material.dart';

String extractVersionFromUpdateUrl(String url) {
  final match = RegExp(r'(\d+\.\d+\.\d+)').firstMatch(url);
  return match?.group(1) ?? '';
}

String resolveDesktopUpdateDownloadUrl(
  String releasePageUrl, {
  required bool isWindows,
  required bool isMsiInstalled,
  required String Function(String version) fallbackDownloadFile,
}) {
  final trimmed = releasePageUrl.trim();
  if (trimmed.startsWith('https://zperme.top/download/LinkRemote-') &&
      (trimmed.endsWith('.exe') || trimmed.endsWith('.msi'))) {
    if (isWindows && isMsiInstalled && trimmed.endsWith('.exe')) {
      return '${trimmed.substring(0, trimmed.length - 4)}.msi';
    }
    return trimmed;
  }

  final baseDownloadUrl = trimmed.replaceAll('tag', 'download');
  final slashIndex = baseDownloadUrl.lastIndexOf('/');
  final version = slashIndex >= 0
      ? baseDownloadUrl.substring(slashIndex + 1)
      : baseDownloadUrl;
  final downloadFile = fallbackDownloadFile(version);
  if (downloadFile.startsWith('error:')) {
    return downloadFile;
  }
  return '$baseDownloadUrl/$downloadFile';
}

String formatReleaseChangelogUrl(String rawVersion) {
  final cleaned = rawVersion.trim().replaceFirst(RegExp(r'^[vV]'), '');
  if (cleaned.isEmpty) {
    return 'https://github.com/zz315250961/yuan-kong/releases';
  }
  return 'https://github.com/zz315250961/yuan-kong/releases/tag/v$cleaned';
}

String _displayVersion(String value) {
  final trimmed = value.trim();
  if (trimmed.isEmpty) return '';
  return trimmed.startsWith('v') || trimmed.startsWith('V')
      ? trimmed
      : 'v$trimmed';
}

class SoftwareUpdateBannerButton extends StatelessWidget {
  const SoftwareUpdateBannerButton({
    super.key,
    required this.currentVersion,
    required this.updateUrl,
    this.updateVersion = '',
    this.checking = false,
    this.statusMessage = '',
    this.hasError = false,
    required this.onCheckUpdate,
    required this.onStartUpdate,
  });

  final String currentVersion;
  final String updateUrl;
  final String updateVersion;
  final bool checking;
  final String statusMessage;
  final bool hasError;
  final VoidCallback onCheckUpdate;
  final VoidCallback onStartUpdate;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final hasUpdate = updateUrl.trim().isNotEmpty;
    final resolvedUpdateVer = updateVersion.trim().isNotEmpty
        ? updateVersion.trim()
        : extractVersionFromUpdateUrl(updateUrl);
    final actionLabel = checking
        ? '检查更新中…'
        : (hasUpdate
            ? (resolvedUpdateVer.isNotEmpty
                ? '更新到 v$resolvedUpdateVer'
                : '立即更新')
            : '检查更新');
    final versionText = currentVersion.trim().isNotEmpty
        ? '版本 ${_displayVersion(currentVersion)}'
        : '软件更新';

    return Container(
      decoration: BoxDecoration(
        color: Color.alphaBlend(
          scheme.primary.withOpacity(hasUpdate ? 0.12 : 0.05),
          scheme.surface,
        ),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(
          color: hasUpdate
              ? scheme.primary.withOpacity(0.45)
              : theme.dividerColor.withOpacity(0.35),
        ),
      ),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Icon(
                hasUpdate ? Icons.system_update_alt : Icons.update_outlined,
                size: 16,
                color: hasUpdate
                    ? scheme.primary
                    : theme.textTheme.bodyMedium?.color?.withOpacity(0.78),
              ),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  versionText,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.bodySmall?.copyWith(
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
              if (checking)
                const SizedBox(
                  width: 14,
                  height: 14,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
            ],
          ),
          if (statusMessage.trim().isNotEmpty) ...[
            const SizedBox(height: 4),
            Text(
              statusMessage,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: theme.textTheme.bodySmall?.copyWith(
                fontSize: 11.5,
                color: hasError
                    ? scheme.error
                    : (hasUpdate
                        ? scheme.primary
                        : theme.textTheme.bodySmall?.color?.withOpacity(0.75)),
              ),
            ),
          ],
          const SizedBox(height: 8),
          if (hasUpdate)
            FilledButton.icon(
              onPressed: checking ? null : onStartUpdate,
              style: FilledButton.styleFrom(
                minimumSize: const Size.fromHeight(34),
                padding:
                    const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
              ),
              icon: const Icon(Icons.download_rounded, size: 16),
              label: Text(
                actionLabel,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            )
          else
            OutlinedButton.icon(
              onPressed: checking ? null : onCheckUpdate,
              style: OutlinedButton.styleFrom(
                minimumSize: const Size.fromHeight(34),
                padding:
                    const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
              ),
              icon: const Icon(Icons.refresh_rounded, size: 16),
              label: Text(
                actionLabel,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ),
        ],
      ),
    );
  }
}

class SoftwareUpdateCard extends StatelessWidget {
  const SoftwareUpdateCard({
    super.key,
    required this.currentVersion,
    required this.updateUrl,
    this.updateVersion = '',
    this.checking = false,
    this.statusMessage = '',
    this.hasError = false,
    required this.onCheckUpdate,
    required this.onStartUpdate,
  });

  final String currentVersion;
  final String updateUrl;
  final String updateVersion;
  final bool checking;
  final String statusMessage;
  final bool hasError;
  final VoidCallback onCheckUpdate;
  final VoidCallback onStartUpdate;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final hasUpdate = updateUrl.trim().isNotEmpty;
    final resolvedUpdateVer = updateVersion.trim().isNotEmpty
        ? updateVersion.trim()
        : extractVersionFromUpdateUrl(updateUrl);
    final subtitleParts = <String>[
      if (currentVersion.trim().isNotEmpty)
        '当前版本 ${_displayVersion(currentVersion)}',
      if (statusMessage.trim().isNotEmpty)
        statusMessage.trim()
      else if (hasUpdate && resolvedUpdateVer.isNotEmpty)
        '发现新版本 v$resolvedUpdateVer'
      else
        '点击检查是否有新版本',
    ];

    return Material(
      color: scheme.surface,
      borderRadius: BorderRadius.circular(12),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
        child: LayoutBuilder(
          builder: (context, constraints) {
            final infoRow = Row(
              children: [
                Icon(
                  hasUpdate ? Icons.system_update_alt : Icons.update_outlined,
                  color: hasUpdate ? scheme.primary : null,
                ),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Text(
                        '软件更新',
                        style: TextStyle(
                            fontSize: 16, fontWeight: FontWeight.w500),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        subtitleParts.join(' · '),
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: hasError
                              ? scheme.error
                              : (hasUpdate
                                  ? scheme.primary
                                  : theme.textTheme.bodySmall?.color),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            );

            final actions = Wrap(
              spacing: 8,
              runSpacing: 8,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                OutlinedButton(
                  onPressed: checking ? null : onCheckUpdate,
                  child: Text(checking ? '检查中…' : '检查更新'),
                ),
                if (hasUpdate)
                  FilledButton.icon(
                    onPressed: checking ? null : onStartUpdate,
                    icon: const Icon(Icons.download_rounded, size: 18),
                    label: Text(resolvedUpdateVer.isNotEmpty
                        ? '更新到 v$resolvedUpdateVer'
                        : '立即更新'),
                  ),
              ],
            );

            if (constraints.maxWidth >= 520) {
              return Row(
                children: [
                  Expanded(child: infoRow),
                  const SizedBox(width: 16),
                  actions,
                ],
              );
            }
            return Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                infoRow,
                const SizedBox(height: 12),
                actions,
              ],
            );
          },
        ),
      ),
    );
  }
}
