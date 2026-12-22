import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../common.dart';
import '../remote_config_service.dart';

/// Shared default URL for the LinkRemote Web Controller (iPhone / HarmonyOS / Android / Desktop browsers).
const String kWebControlUrl = 'https://remote.zperme.top/';

/// Compact hint card informing users they can also control PCs from a mobile/desktop browser.
/// Driven by [RemoteConfigService] so URL/copy changes apply without reinstalling the app.
class WebControlHintCard extends StatelessWidget {
  const WebControlHintCard({
    Key? key,
    this.compact = false,
  }) : super(key: key);

  final bool compact;

  Future<void> _openWebControl(String url) async {
    final uri = Uri.parse(url);
    final launched = await launchUrl(uri, mode: LaunchMode.externalApplication);
    if (!launched) {
      await Clipboard.setData(ClipboardData(text: url));
      showToast('已复制网页远控地址');
    }
  }

  Future<void> _copyUrl(String url) async {
    await Clipboard.setData(ClipboardData(text: url));
    showToast('已复制网页远控地址');
  }

  @override
  Widget build(BuildContext context) {
    RemoteConfigService.instance.ensureStarted();
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;
    final bg = isDark
        ? const Color(0xFF1D2A3F).withOpacity(0.85)
        : const Color(0xFFEFF6FF);
    final border = isDark
        ? const Color(0xFF3B82F6).withOpacity(0.35)
        : const Color(0xFFBFDBFE);
    final accent = isDark ? const Color(0xFF93C5FD) : const Color(0xFF1D4ED8);

    return ValueListenableBuilder<RemoteClientConfig>(
      valueListenable: RemoteConfigService.instance.config,
      builder: (context, cfg, _) {
        final targetUrl = cfg.webControlUrl.isNotEmpty
            ? cfg.webControlUrl
            : kWebControlUrl;
        return Container(
          margin: compact
              ? const EdgeInsets.fromLTRB(12, 4, 12, 8)
              : const EdgeInsets.fromLTRB(4, 6, 4, 8),
          padding: EdgeInsets.symmetric(
            horizontal: compact ? 10 : 12,
            vertical: compact ? 8 : 9,
          ),
          decoration: BoxDecoration(
            color: bg,
            borderRadius: BorderRadius.circular(10),
            border: Border.all(color: border),
          ),
          child: InkWell(
            borderRadius: BorderRadius.circular(8),
            onTap: () => _openWebControl(targetUrl),
            child: Row(
              children: [
                Icon(Icons.language_rounded,
                    size: compact ? 16 : 18, color: accent),
                const SizedBox(width: 8),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        cfg.webControlTitle,
                        style: TextStyle(
                          fontSize: compact ? 11.5 : 12.5,
                          fontWeight: FontWeight.w600,
                          color: theme.textTheme.bodyLarge?.color,
                        ),
                      ),
                      const SizedBox(height: 1),
                      Text(
                        cfg.webControlSubtitle,
                        style: TextStyle(
                          fontSize: compact ? 10.5 : 11,
                          color: theme.textTheme.bodySmall?.color
                              ?.withOpacity(0.82),
                        ),
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ],
                  ),
                ),
                IconButton(
                  icon: Icon(Icons.copy_rounded, size: 15, color: accent),
                  tooltip: '复制网页远控地址',
                  padding: EdgeInsets.zero,
                  constraints:
                      const BoxConstraints(minWidth: 28, minHeight: 28),
                  onPressed: () => _copyUrl(targetUrl),
                ),
              ],
            ),
          ),
        );
      },
    );
  }
}
