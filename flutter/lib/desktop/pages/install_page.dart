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

  final RxBool startmenu = true.obs;
  final RxBool desktopicon = true.obs;
  final RxBool printer = false.obs;
  final RxBool showProgress = false.obs;
  final RxBool btnEnabled = true.obs;
  final RxString currentPath = ''.obs;
  final RxString pathError = ''.obs;

  _InstallPageBodyState() {
    isAlreadyInstalled = bind.mainIsInstalled();
    isUpgrade = isAlreadyInstalled && bind.mainIsInstalledLowerVersion();
    initialInstalledPath = bind.installInstallPath().trim();
    controller = TextEditingController(text: initialInstalledPath);
    currentPath.value = initialInstalledPath;
    controller.addListener(() {
      currentPath.value = controller.text;
      if (pathError.value.isNotEmpty && controller.text.trim().isNotEmpty) {
        pathError.value = '';
      }
    });
    final installOptions = jsonDecode(bind.installInstallOptions());
    startmenu.value = installOptions['STARTMENUSHORTCUTS'] != '0';
    desktopicon.value = installOptions['DESKTOPSHORTCUTS'] != '0';
    printer.value = installOptions['PRINTER'] == '1';
  }

  bool get _isSameAsInstalledPath {
    if (!isAlreadyInstalled || initialInstalledPath.isEmpty) return false;
    return normalizeInstallPath(currentPath.value) ==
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

  Widget _buildOptionTile(RxBool option, {required String label}) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return InkWell(
      borderRadius: BorderRadius.circular(8),
      onTap: () => btnEnabled.value ? option.value = !option.value : null,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 4),
        child: Row(
          children: [
            Obx(
              () => Checkbox(
                visualDensity: const VisualDensity(horizontal: -4, vertical: -4),
                value: option.value,
                onChanged: (v) =>
                    btnEnabled.value ? option.value = !option.value : null,
              ).marginOnly(right: 10),
            ),
            Expanded(
              child: Text(
                translate(label),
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
      padding: const EdgeInsets.symmetric(vertical: 14, horizontal: 16),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
      side: BorderSide(color: borderColor),
    );
    final primaryStyle = ElevatedButton.styleFrom(
      textStyle: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600),
      padding: const EdgeInsets.symmetric(vertical: 14, horizontal: 20),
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
      body: SingleChildScrollView(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 36, vertical: 28),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Text(
                    headline,
                    style: TextStyle(
                      fontSize: 22,
                      fontWeight: FontWeight.w700,
                      color: strongText,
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
                style: TextStyle(fontSize: 13, color: mutedText, height: 1.45),
              ),
              const SizedBox(height: 20),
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
                      translate('Installation Path'),
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                        color: strongText,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Row(
                      children: [
                        Expanded(
                          child: Obx(
                            () => TextField(
                              controller: controller,
                              enabled: btnEnabled.value,
                              style: TextStyle(fontSize: 13.5, color: strongText),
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
                                errorText: pathError.value.isEmpty
                                    ? null
                                    : pathError.value,
                              ),
                            ).workaroundFreezeLinuxMint(),
                          ),
                        ),
                        const SizedBox(width: 10),
                        Obx(
                          () => OutlinedButton.icon(
                            icon: const Icon(Icons.folder_open_rounded,
                                size: 17),
                            onPressed:
                                btnEnabled.value ? selectInstallPath : null,
                            style: outlinedStyle,
                            label: Text(translate('Change Path')),
                          ),
                        ),
                      ],
                    ),
                    Obx(() {
                      final bool migrating =
                          isAlreadyInstalled && !_isSameAsInstalledPath;
                      final String tip = !isAlreadyInstalled
                          ? '支持直接输入或点击右侧「更改路径」选择任意盘符目录。'
                          : migrating
                              ? '已更改目标目录：将安装到新位置并自动删除旧安装目录，原链接码、账号与设置保持不变。'
                              : '原地无损更新：保留原链接码、账号与全部设置，更新后自动清理旧版本临时缓存。';
                      return Padding(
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
                      );
                    }),
                    const SizedBox(height: 12),
                    Divider(height: 1, color: borderColor),
                    const SizedBox(height: 8),
                    _buildOptionTile(startmenu,
                        label: 'Create start menu shortcuts'),
                    _buildOptionTile(desktopicon, label: 'Create desktop icon'),
                    _buildOptionTile(printer,
                        label: 'Install {$appName} Printer'),
                  ],
                ),
              ),
              const SizedBox(height: 14),
              Container(
                padding:
                    const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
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
                        translate('agreement_tip'),
                        style: TextStyle(
                            fontSize: 12.5, color: mutedText, height: 1.4),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 20),
              Row(
                children: [
                  Expanded(
                    // Do not wrap LinearProgressIndicator in Offstage
                    child: Obx(() => showProgress.value
                        ? const LinearProgressIndicator().marginOnly(right: 12)
                        : const SizedBox.shrink()),
                  ),
                  Obx(
                    () => OutlinedButton(
                      onPressed:
                          btnEnabled.value ? () => windowManager.close() : null,
                      style: outlinedStyle,
                      child: Text(translate('Cancel')),
                    ).marginOnly(right: 10),
                  ),
                  Offstage(
                    offstage: isAlreadyInstalled ||
                        bind.installShowRunWithoutInstall(),
                    child: Obx(
                      () => OutlinedButton.icon(
                        icon: const Icon(Icons.play_arrow_rounded, size: 17),
                        label: Text(translate('Run without install')),
                        onPressed: btnEnabled.value
                            ? () => bind.installRunWithoutInstall()
                            : null,
                        style: outlinedStyle,
                      ).marginOnly(right: 10),
                    ),
                  ),
                  Obx(() {
                    final bool samePath = _isSameAsInstalledPath;
                    final String actionLabel = !isAlreadyInstalled
                        ? translate('Accept and Install')
                        : (samePath
                            ? (isUpgrade ? '立即无损更新' : '覆盖更新当前目录')
                            : '迁移并安装到新位置');
                    return ElevatedButton.icon(
                      icon: Icon(
                        samePath ? Icons.system_update_alt : Icons.done_rounded,
                        size: 17,
                      ),
                      label: Text(actionLabel),
                      onPressed: btnEnabled.value ? install : null,
                      style: primaryStyle,
                    );
                  }),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  void install() {
    final targetPath = controller.text.trim();
    if (targetPath.isEmpty) {
      pathError.value = '请输入或选择有效的安装目录';
      return;
    }
    pathError.value = '';
    btnEnabled.value = false;
    showProgress.value = true;

    if (isAlreadyInstalled && _isSameAsInstalledPath) {
      final started = bind.mainUpdateMe();
      if (!started) {
        btnEnabled.value = true;
        showProgress.value = false;
      }
      return;
    }

    String args = '';
    if (startmenu.value) args += ' startmenu';
    if (desktopicon.value) args += ' desktopicon';
    if (printer.value) args += ' printer';
    bind.installInstallMe(options: args, path: targetPath);
  }

  void selectInstallPath() async {
    final initialDir = resolveNearestExistingDirectory(controller.text);
    final String? picked = await FilePicker.platform
        .getDirectoryPath(initialDirectory: initialDir);
    if (picked != null && picked.trim().isNotEmpty) {
      final appName = await bind.mainGetAppName();
      controller.text = appendAppNameIfNeeded(picked, appName);
    }
  }
}
