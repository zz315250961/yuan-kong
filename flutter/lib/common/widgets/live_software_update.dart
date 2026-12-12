import 'package:flutter/material.dart';
import 'package:flutter_hbb/common.dart';
import 'package:flutter_hbb/desktop/widgets/update_progress.dart';
import 'package:flutter_hbb/models/platform_model.dart';
import 'package:flutter_hbb/models/state_model.dart';
import 'package:get/get.dart';
import 'package:url_launcher/url_launcher.dart';

import 'software_update_action.dart';

Future<void> triggerSoftwareUpdate(String updateUrl) async {
  final target =
      updateUrl.trim().isNotEmpty ? updateUrl.trim() : 'https://zperme.top/';
  if ((isWindows || isMacOS) && bind.mainIsInstalled()) {
    handleUpdate(target);
    return;
  }
  await launchUrl(
    Uri.parse(target),
    mode: LaunchMode.externalApplication,
  );
}

class LiveSoftwareUpdateCompactButton extends StatelessWidget {
  const LiveSoftwareUpdateCompactButton({super.key});

  @override
  Widget build(BuildContext context) {
    return Obx(() {
      final url = stateGlobal.updateUrl.value;
      return SoftwareUpdateBannerButton(
        currentVersion: version,
        updateUrl: url,
        updateVersion: stateGlobal.updateVersion.value,
        checking: stateGlobal.updateChecking.value,
        statusMessage: stateGlobal.updateStatusMessage.value,
        hasError: stateGlobal.updateHasError.value,
        onCheckUpdate: requestManualSoftwareUpdateCheck,
        onStartUpdate: () => triggerSoftwareUpdate(url),
      );
    });
  }
}

class LiveSoftwareUpdateCard extends StatelessWidget {
  const LiveSoftwareUpdateCard({super.key});

  @override
  Widget build(BuildContext context) {
    return Obx(() {
      final url = stateGlobal.updateUrl.value;
      return SoftwareUpdateCard(
        currentVersion: version,
        updateUrl: url,
        updateVersion: stateGlobal.updateVersion.value,
        checking: stateGlobal.updateChecking.value,
        statusMessage: stateGlobal.updateStatusMessage.value,
        hasError: stateGlobal.updateHasError.value,
        onCheckUpdate: requestManualSoftwareUpdateCheck,
        onStartUpdate: () => triggerSoftwareUpdate(url),
      );
    });
  }
}
