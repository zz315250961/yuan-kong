import 'dart:convert';
import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_hbb/common.dart';
import 'package:flutter_hbb/desktop/widgets/tabbar_widget.dart';
import 'package:flutter_hbb/models/platform_model.dart';
import 'package:flutter_hbb/models/state_model.dart';
import 'package:get/get.dart';
import 'package:path/path.dart' as p;
import 'package:window_manager/window_manager.dart';

/// Normalize a Windows/POSIX directory path for case-insensitive comparison.
String normalizeInstallPath(String rawPath) {
  var cleaned = rawPath.trim().replaceAll('/', '\\');
  while (cleaned.length > 3 && cleaned.endsWith('\\')) {
    cleaned = cleaned.substring(0, cleaned.length - 1);
  }
  return cleaned.toLowerCase();
}

p.Context _pathContextFor(String candidate) {
  if (candidate.contains('\\') || RegExp(r'^[A-Za-z]:').hasMatch(candidate)) {
    return p.windows;
  }
  return p.context;
}

/// Append [appName] to [selectedDir] unless it already ends with [appName].
String appendAppNameIfNeeded(String selectedDir, String appName) {
  final trimmed = selectedDir.trim();
  if (trimmed.isEmpty || appName.trim().isEmpty) return trimmed;
  final ctx = _pathContextFor(trimmed);
  final base = ctx.basename(trimmed).toLowerCase();
  if (base == appName.trim().toLowerCase()) {
    return trimmed;
  }
  return ctx.join(trimmed, appName.trim());
}

/// Walk upward from [candidatePath] to find the nearest existing directory so
/// native folder pickers never fail when the default target path does not yet exist.
String? resolveNearestExistingDirectory(
  String candidatePath, {
  bool Function(String path)? existsCheck,
}) {
  final exists = existsCheck ?? (String dir) => Directory(dir).existsSync();
  var current = candidatePath.trim();
  final ctx = _pathContextFor(current);
  while (current.isNotEmpty) {
    if (exists(current)) {
      return current;
    }
    final parent = ctx.dirname(current);
    if (parent == current) {
      break;
    }
    current = parent;
  }
  return null;
}

class InstallPage extends StatefulWidget {
  const InstallPage({Key? key}) : super(key: key);

  @override
  State<InstallPage> createState() => _InstallPageState();
}

class _InstallPageState extends State<InstallPage> {
  final tabController = DesktopTabController(tabType: DesktopTabType.main);

  _InstallPageState() {
    Get.put<DesktopTabController>(tabController);
    const label = "Installation";
    tabController.add(TabInfo(
        key: label,
        label: label,
        closable: false,
        page: _InstallPageBody(
          key: const ValueKey(label),
        )));
  }

  @override
  void dispose() {
    super.dispose();
    Get.delete<DesktopTabController>();
  }

  @override
  Widget build(BuildContext context) {
    return DragToResizeArea(
      resizeEdgeSize: stateGlobal.resizeEdgeSize.value,
      enableResizeEdges: windowManagerEnableResizeEdges,
      child: Scaffold(
        backgroundColor: Theme.of(context).colorScheme.surface,
        body: DesktopTab(controller: tabController),
      ),
    );
  }
}

/// Pure, testable install/update/migrate wizard body with zero GetX Obx
/// dependencies (prevents release-mode gray ErrorWidget when flags short-circuit).
class InstallWizardView extends StatelessWidget {
  final TextEditingController controller;
  final bool isAlreadyInstalled;
  final bool isUpgrade;
  final String initialInstalledPath;
  final bool hideRunWithoutInstall;
  final bool startmenu;
  final bool desktopicon;
  final bool printer;
  final bool showProgress;
  final bool btnEnabled;
  final String pathError;
  final String appNameLabel;
  final String Function(String) translateText;
  final ValueChanged<bool> onStartMenuChanged;
  final ValueChanged<bool> onDesktopIconChanged;
  final ValueChanged<bool> onPrinterChanged;
  final VoidCallback onSelectPath;
  final VoidCallback onCancel;
  final VoidCallback onRunWithoutInstall;
  final VoidCallback onInstall;

  const InstallWizardView({
    Key? key,
    required this.controller,
    required this.isAlreadyInstalled,
    required this.isUpgrade,
    required this.initialInstalledPath,
    required this.hideRunWithoutInstall,
    required this.startmenu,
    required this.desktopicon,
    required this.printer,
    required this.showProgress,
    required this.btnEnabled,
    required this.pathError,
    required this.appNameLabel,
    this.translateText = translate,
    required this.onStartMenuChanged,
    required this.onDesktopIconChanged,
    required this.onPrinterChanged,
    required this.onSelectPath,
    required this.onCancel,
    required this.onRunWithoutInstall,
    required this.onInstall,
  }) : super(key: key);

  bool _isSameAsInstalledPath(String currentText) {
    if (!isAlreadyInstalled || initialInstalledPath.isEmpty) return false;
    return normalizeInstallPath(currentText) ==
        normalizeInstallPath(initialInstalledPath);
  }

  Widget _buildOptionTile(
    BuildContext context, {
    required bool value,
    required ValueChanged<bool> onChanged,
    required String label,
  }) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return InkWell(
      borderRadius: BorderRadius.circular(8),
      onTap: btnEnabled ? () => onChanged(!value) : null,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 5, horizontal: 4),
        child: Row(
          children: [
            Checkbox(
              visualDensity: const VisualDensity(horizontal: -4, vertical: -4),
              value: value,
              onChanged: btnEnabled ? (_) => onChanged(!value) : null,
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                label,
                style: TextStyle(
                  fontSize: 13.5,
                  color: isDark
                      ? const Color(0xFFE2E8F0)
                      : const Color(0xFF1E293B),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final primary = Theme.of(context).colorScheme.primary;
    final surfaceBg =
        isDark ? const Color(0xFF111827) : const Color(0xFFF8FAFC);
    final cardBg = isDark ? const Color(0xFF1E2430) : Colors.white;
    final borderColor =
        isDark ? const Color(0xFF334155) : const Color(0xFFE2E8F0);
    final mutedText =
        isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B);
    final strongText =
        isDark ? const Color(0xFFF1F5F9) : const Color(0xFF0F172A);

    final outlinedStyle = OutlinedButton.styleFrom(
      textStyle: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w500),
      padding: const EdgeInsets.symmetric(vertical: 13, horizontal: 16),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
      side: BorderSide(color: borderColor),
    );
    final primaryStyle = ElevatedButton.styleFrom(
      textStyle: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600),
      padding: const EdgeInsets.symmetric(vertical: 13, horizontal: 20),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
      elevation: 0,
    );

    final String headline = !isAlreadyInstalled
        ? '安装 LinkRemote'
        : (isUpgrade ? '更新 LinkRemote' : '安装 / 迁移 LinkRemote');
    final String subtitle = !isAlreadyInstalled
        ? '可自由选择安装位置（如 D 盘），安装后自动注册后台服务以支持无人值守连接。'
        : '本机已检测到旧安装，默认原地无损更新；如需更换安装目录，直接修改下方路径即可自动迁移并清理旧目录。';

    return Scaffold(
      backgroundColor: surfaceBg,
      body: ValueListenableBuilder<TextEditingValue>(
        valueListenable: controller,
        builder: (context, textValue, _) {
          final samePath = _isSameAsInstalledPath(textValue.text);
          final migrating = isAlreadyInstalled && !samePath;
          final String tip = !isAlreadyInstalled
              ? '支持直接输入或点击右侧「更改路径」选择任意盘符目录。'
              : migrating
                  ? '已更改目标目录：将安装到新位置并自动删除旧安装目录，原链接码、账号与设置保持不变。'
                  : '原地无损更新：保留原链接码、账号与全部设置，更新后自动清理旧版本临时缓存。';
          final String actionLabel = !isAlreadyInstalled
              ? translateText('Accept and Install')
              : (samePath
                  ? (isUpgrade ? '立即无损更新' : '覆盖更新当前目录')
                  : '迁移并安装到新位置');

          return SingleChildScrollView(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 32, vertical: 22),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Flexible(
                        child: Text(
                          headline,
                          style: TextStyle(
                            fontSize: 21,
                            fontWeight: FontWeight.w700,
                            color: strongText,
                          ),
                        ),
                      ),
                      if (isUpgrade) ...[
                        const SizedBox(width: 10),
                        Container(
                          padding: const EdgeInsets.symmetric(
                              horizontal: 8, vertical: 3),
                          decoration: BoxDecoration(
                            color: primary.withOpacity(isDark ? 0.22 : 0.10),
                            borderRadius: BorderRadius.circular(999),
                          ),
                          child: Text(
                            '发现新版本',
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.w600,
                              color: primary,
                            ),
                          ),
                        ),
                      ],
                    ],
                  ),
                  const SizedBox(height: 6),
                  Text(
                    subtitle,
                    style: TextStyle(
                        fontSize: 13, color: mutedText, height: 1.45),
                  ),
                  const SizedBox(height: 16),
                  Container(
                    padding: const EdgeInsets.all(16),
                    decoration: BoxDecoration(
                      color: cardBg,
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: borderColor),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          translateText('Installation Path'),
                          style: TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                            color: strongText,
                          ),
                        ),
                        const SizedBox(height: 8),
                        Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Expanded(
                              child: TextField(
                                controller: controller,
                                enabled: btnEnabled,
                                style: TextStyle(
                                    fontSize: 13.5, color: strongText),
                                decoration: InputDecoration(
                                  hintText: r'例如：D:\LinkRemote',
                                  isDense: true,
                                  contentPadding: const EdgeInsets.symmetric(
                                      horizontal: 12, vertical: 11),
                                  border: OutlineInputBorder(
                                    borderRadius: BorderRadius.circular(8),
                                    borderSide: BorderSide(color: borderColor),
                                  ),
                                  enabledBorder: OutlineInputBorder(
                                    borderRadius: BorderRadius.circular(8),
                                    borderSide: BorderSide(color: borderColor),
                                  ),
                                  errorText:
                                      pathError.isEmpty ? null : pathError,
                                ),
                              ).workaroundFreezeLinuxMint(),
                            ),
                            const SizedBox(width: 10),
                            OutlinedButton.icon(
                              icon: const Icon(Icons.folder_open_rounded,
                                  size: 17),
                              onPressed: btnEnabled ? onSelectPath : null,
                              style: outlinedStyle,
                              label: Text(translateText('Change Path')),
                            ),
                          ],
                        ),
                        Padding(
                          padding: const EdgeInsets.only(top: 8),
                          child: Row(
                            children: [
                              Icon(
                                migrating
                                    ? Icons.drive_file_move_outline
                                    : Icons.verified_user_outlined,
                                size: 15,
                                color: migrating ? primary : mutedText,
                              ),
                              const SizedBox(width: 6),
                              Expanded(
                                child: Text(
                                  tip,
                                  style: TextStyle(
                                    fontSize: 12,
                                    color: migrating ? primary : mutedText,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 10),
                        Divider(height: 1, color: borderColor),
                        const SizedBox(height: 6),
                        _buildOptionTile(
                          context,
                          value: startmenu,
                          onChanged: onStartMenuChanged,
                          label: translateText('Create start menu shortcuts'),
                        ),
                        _buildOptionTile(
                          context,
                          value: desktopicon,
                          onChanged: onDesktopIconChanged,
                          label: translateText('Create desktop icon'),
                        ),
                        _buildOptionTile(
                          context,
                          value: printer,
                          onChanged: onPrinterChanged,
                          label: translateText('Install {$appNameLabel} Printer'),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 12),
                  Container(
                    padding: const EdgeInsets.symmetric(
                        horizontal: 14, vertical: 10),
                    decoration: BoxDecoration(
                      color: isDark
                          ? const Color(0xFF172030)
                          : const Color(0xFFF1F5F9),
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: borderColor),
                    ),
                    child: Row(
                      children: [
                        Icon(Icons.info_outline_rounded,
                            size: 18, color: mutedText),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            translateText('agreement_tip'),
                            style: TextStyle(
                                fontSize: 12.5, color: mutedText, height: 1.4),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 16),
                  if (showProgress)
                    const Padding(
                      padding: EdgeInsets.only(bottom: 12),
                      child: LinearProgressIndicator(),
                    ),
                  SizedBox(
                    width: double.infinity,
                    child: Wrap(
                      alignment: WrapAlignment.end,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      spacing: 10,
                      runSpacing: 8,
                      children: [
                        OutlinedButton(
                          onPressed: btnEnabled ? onCancel : null,
                          style: outlinedStyle,
                          child: Text(translateText('Cancel')),
                        ),
                        if (!hideRunWithoutInstall)
                          OutlinedButton.icon(
                            icon: const Icon(Icons.play_arrow_rounded, size: 17),
                            label: Text(translateText('Run without install')),
                            onPressed: btnEnabled ? onRunWithoutInstall : null,
                            style: outlinedStyle,
                          ),
                        ElevatedButton.icon(
                          icon: Icon(
                            samePath
                                ? Icons.system_update_alt
                                : Icons.done_rounded,
                            size: 17,
                          ),
                          label: Text(actionLabel),
                          onPressed: btnEnabled ? onInstall : null,
                          style: primaryStyle,
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }
}

class _InstallPageBody extends StatefulWidget {
  const _InstallPageBody({Key? key}) : super(key: key);

  @override
  State<_InstallPageBody> createState() => _InstallPageBodyState();
}

class _InstallPageBodyState extends State<_InstallPageBody>
    with WindowListener {
  late final TextEditingController controller;
  late final bool isAlreadyInstalled;
  late final bool isUpgrade;
  late final String initialInstalledPath;

  bool startmenu = true;
  bool desktopicon = true;
  bool printer = false;
  bool showProgress = false;
  bool btnEnabled = true;
  String pathError = '';

  _InstallPageBodyState() {
    isAlreadyInstalled = bind.mainIsInstalled();
    isUpgrade = isAlreadyInstalled && bind.mainIsInstalledLowerVersion();
    initialInstalledPath = bind.installInstallPath().trim();
    controller = TextEditingController(text: initialInstalledPath);
    controller.addListener(() {
      if (pathError.isNotEmpty && controller.text.trim().isNotEmpty) {
        setState(() {
          pathError = '';
        });
      }
    });
    final installOptions = jsonDecode(bind.installInstallOptions());
    startmenu = installOptions['STARTMENUSHORTCUTS'] != '0';
    desktopicon = installOptions['DESKTOPSHORTCUTS'] != '0';
    printer = installOptions['PRINTER'] == '1';
  }

  bool get _isSameAsInstalledPath {
    if (!isAlreadyInstalled || initialInstalledPath.isEmpty) return false;
    return normalizeInstallPath(controller.text) ==
        normalizeInstallPath(initialInstalledPath);
  }

  @override
  void initState() {
    windowManager.addListener(this);
    super.initState();
  }

  @override
  void dispose() {
    controller.dispose();
    windowManager.removeListener(this);
    super.dispose();
  }

  @override
  void onWindowClose() {
    gFFI.close();
    super.onWindowClose();
    windowManager.setPreventClose(false);
    windowManager.close();
  }

  @override
  Widget build(BuildContext context) {
    return InstallWizardView(
      controller: controller,
      isAlreadyInstalled: isAlreadyInstalled,
      isUpgrade: isUpgrade,
      initialInstalledPath: initialInstalledPath,
      hideRunWithoutInstall:
          isAlreadyInstalled || bind.installShowRunWithoutInstall(),
      startmenu: startmenu,
      desktopicon: desktopicon,
      printer: printer,
      showProgress: showProgress,
      btnEnabled: btnEnabled,
      pathError: pathError,
      appNameLabel: appName,
      onStartMenuChanged: (v) => setState(() => startmenu = v),
      onDesktopIconChanged: (v) => setState(() => desktopicon = v),
      onPrinterChanged: (v) => setState(() => printer = v),
      onSelectPath: selectInstallPath,
      onCancel: () => windowManager.close(),
      onRunWithoutInstall: () => bind.installRunWithoutInstall(),
      onInstall: install,
    );
  }

  void install() {
    final targetPath = controller.text.trim();
    if (targetPath.isEmpty) {
      setState(() {
        pathError = '请输入或选择有效的安装目录';
      });
      return;
    }
    setState(() {
      pathError = '';
      btnEnabled = false;
      showProgress = true;
    });

    if (isAlreadyInstalled && _isSameAsInstalledPath) {
      final started = bind.mainUpdateMe();
      if (!started && mounted) {
        setState(() {
          btnEnabled = true;
          showProgress = false;
        });
      }
      return;
    }

    String args = '';
    if (startmenu) args += ' startmenu';
    if (desktopicon) args += ' desktopicon';
    if (printer) args += ' printer';
    bind.installInstallMe(options: args, path: targetPath);
  }

  void selectInstallPath() async {
    final initialDir = resolveNearestExistingDirectory(controller.text);
    final String? picked = await FilePicker.platform
        .getDirectoryPath(initialDirectory: initialDir);
    if (picked != null && picked.trim().isNotEmpty) {
      final resolvedAppName = await bind.mainGetAppName();
      controller.text = appendAppNameIfNeeded(picked, resolvedAppName);
    }
  }
}
