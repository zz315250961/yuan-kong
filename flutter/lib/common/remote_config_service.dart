import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

const String _kDefaultClientConfigUrl = 'https://zperme.top/remote/api/client-config';

/// Lightweight server-driven config allowing small UX tweaks (URL, hint copy,
/// feature toggles, notices) to roll out immediately without reinstalling.
class RemoteClientConfig {
  const RemoteClientConfig({
    this.webControlUrl = 'https://remote.zperme.top/',
    this.webControlTitle = '支持手机 / 网页远控',
    this.webControlSubtitle = 'iPhone、鸿蒙浏览器打开即可控制',
    this.autoStartService = true,
    this.silentUpdateEnabled = true,
    this.notice = '',
  });

  final String webControlUrl;
  final String webControlTitle;
  final String webControlSubtitle;
  final bool autoStartService;
  final bool silentUpdateEnabled;
  final String notice;

  factory RemoteClientConfig.fromJson(Map<String, dynamic> json) {
    final url = (json['web_control_url'] as String?)?.trim() ?? '';
    final title = (json['web_control_title'] as String?)?.trim() ?? '';
    final subtitle = (json['web_control_subtitle'] as String?)?.trim() ?? '';
    final notice = (json['notice'] as String?)?.trim() ?? '';
    return RemoteClientConfig(
      webControlUrl:
          url.startsWith('https://') ? url : 'https://remote.zperme.top/',
      webControlTitle: title.isNotEmpty ? title : '支持手机 / 网页远控',
      webControlSubtitle:
          subtitle.isNotEmpty ? subtitle : 'iPhone、鸿蒙浏览器打开即可控制',
      autoStartService: json['auto_start_service'] is bool
          ? json['auto_start_service'] as bool
          : true,
      silentUpdateEnabled: json['silent_update_enabled'] is bool
          ? json['silent_update_enabled'] as bool
          : true,
      notice: notice,
    );
  }
}

class RemoteConfigService {
  RemoteConfigService._();

  static final RemoteConfigService instance = RemoteConfigService._();

  final ValueNotifier<RemoteClientConfig> config =
      ValueNotifier<RemoteClientConfig>(const RemoteClientConfig());

  Timer? _refreshTimer;
  bool _started = false;

  void ensureStarted({String configUrl = _kDefaultClientConfigUrl}) {
    if (_started) return;
    _started = true;
    unawaited(refresh(configUrl: configUrl));
    _refreshTimer = Timer.periodic(
      const Duration(minutes: 15),
      (_) => unawaited(refresh(configUrl: configUrl)),
    );
  }

  Future<void> refresh({String configUrl = _kDefaultClientConfigUrl}) async {
    try {
      final resp = await http
          .get(Uri.parse(configUrl))
          .timeout(const Duration(seconds: 6));
      if (resp.statusCode != 200) return;
      final decoded = jsonDecode(utf8.decode(resp.bodyBytes));
      if (decoded is Map<String, dynamic>) {
        config.value = RemoteClientConfig.fromJson(decoded);
      }
    } catch (_) {
      // Keep last known / default config silently when offline.
    }
  }
}
