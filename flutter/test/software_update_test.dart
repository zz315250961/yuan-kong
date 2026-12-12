import 'package:flutter/material.dart';
import 'package:flutter_hbb/common/widgets/software_update_action.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('software update URL helpers', () {
    test('extractVersionFromUpdateUrl extracts semver from release assets', () {
      expect(
        extractVersionFromUpdateUrl(
            'https://zperme.top/download/LinkRemote-1.0.48-x86_64.exe'),
        '1.0.48',
      );
      expect(
        extractVersionFromUpdateUrl(
            'https://zperme.top/download/LinkRemote-1.0.48-android-signed.apk'),
        '1.0.48',
      );
      expect(
        extractVersionFromUpdateUrl(
            'https://github.com/rustdesk/rustdesk/releases/tag/1.4.0'),
        '1.4.0',
      );
      expect(extractVersionFromUpdateUrl('https://zperme.top/'), '');
      expect(extractVersionFromUpdateUrl(''), '');
    });

    test('resolveDesktopUpdateDownloadUrl keeps direct LinkRemote EXE/MSI assets',
        () {
      var fallbackCalled = false;
      String failFallback(String v) {
        fallbackCalled = true;
        return 'rustdesk-$v-x86_64.exe';
      }

      expect(
        resolveDesktopUpdateDownloadUrl(
          'https://zperme.top/download/LinkRemote-1.0.48-x86_64.exe',
          isWindows: true,
          isMsiInstalled: false,
          fallbackDownloadFile: failFallback,
        ),
        'https://zperme.top/download/LinkRemote-1.0.48-x86_64.exe',
      );
      expect(fallbackCalled, isFalse);

      expect(
        resolveDesktopUpdateDownloadUrl(
          'https://zperme.top/download/LinkRemote-1.0.48-x86_64.exe',
          isWindows: true,
          isMsiInstalled: true,
          fallbackDownloadFile: failFallback,
        ),
        'https://zperme.top/download/LinkRemote-1.0.48-x86_64.msi',
      );
      expect(fallbackCalled, isFalse);

      expect(
        resolveDesktopUpdateDownloadUrl(
          'https://zperme.top/download/LinkRemote-1.0.48-x86_64.msi',
          isWindows: true,
          isMsiInstalled: false,
          fallbackDownloadFile: failFallback,
        ),
        'https://zperme.top/download/LinkRemote-1.0.48-x86_64.msi',
      );
    });

    test('resolveDesktopUpdateDownloadUrl handles tag URLs and errors', () {
      expect(
        resolveDesktopUpdateDownloadUrl(
          'https://github.com/zz315250961/yuan-kong/releases/tag/1.0.48',
          isWindows: true,
          isMsiInstalled: false,
          fallbackDownloadFile: (v) => 'LinkRemote-$v-x86_64.exe',
        ),
        'https://github.com/zz315250961/yuan-kong/releases/download/1.0.48/LinkRemote-1.0.48-x86_64.exe',
      );
      expect(
        resolveDesktopUpdateDownloadUrl(
          'https://github.com/zz315250961/yuan-kong/releases/tag/1.0.48',
          isWindows: true,
          isMsiInstalled: false,
          fallbackDownloadFile: (_) => 'error:unsupported',
        ),
        'error:unsupported',
      );
    });

    test('formatReleaseChangelogUrl formats normal and empty versions', () {
      expect(
        formatReleaseChangelogUrl('1.0.48'),
        'https://github.com/zz315250961/yuan-kong/releases/tag/v1.0.48',
      );
      expect(
        formatReleaseChangelogUrl('v1.0.48'),
        'https://github.com/zz315250961/yuan-kong/releases/tag/v1.0.48',
      );
      expect(
        formatReleaseChangelogUrl(''),
        'https://github.com/zz315250961/yuan-kong/releases',
      );
    });
  });

  group('SoftwareUpdateBannerButton', () {
    testWidgets('renders idle/checking/latest/error/available states cleanly at 208px',
        (tester) async {
      for (final brightness in [Brightness.light, Brightness.dark]) {
        var checked = 0;
        var started = 0;

        Widget wrap(Widget child) => MaterialApp(
              theme: ThemeData(brightness: brightness),
              home: Scaffold(
                body: Center(
                  child: SizedBox(width: 208, child: child),
                ),
              ),
            );

        // Idle
        await tester.pumpWidget(wrap(SoftwareUpdateBannerButton(
          currentVersion: '1.0.47',
          updateUrl: '',
          onCheckUpdate: () => checked++,
          onStartUpdate: () => started++,
        )));
        expect(find.text('版本 v1.0.47'), findsOneWidget);
        expect(find.text('检查更新'), findsOneWidget);
        await tester.tap(find.text('检查更新'));
        expect(checked, 1);
        expect(tester.takeException(), isNull);

        // Checking (button disabled)
        await tester.pumpWidget(wrap(SoftwareUpdateBannerButton(
          currentVersion: '1.0.47',
          updateUrl: '',
          checking: true,
          statusMessage: '正在检查更新…',
          onCheckUpdate: () => checked++,
          onStartUpdate: () => started++,
        )));
        expect(find.text('检查更新中…'), findsOneWidget);
        await tester.tap(find.text('检查更新中…'));
        expect(checked, 1);
        expect(tester.takeException(), isNull);

        // Available
        await tester.pumpWidget(wrap(SoftwareUpdateBannerButton(
          currentVersion: '1.0.47',
          updateUrl:
              'https://zperme.top/download/LinkRemote-1.0.48-x86_64.exe',
          updateVersion: '1.0.48',
          statusMessage: '发现新版本 v1.0.48',
          onCheckUpdate: () => checked++,
          onStartUpdate: () => started++,
        )));
        expect(find.text('更新到 v1.0.48'), findsOneWidget);
        await tester.tap(find.text('更新到 v1.0.48'));
        expect(started, 1);
        expect(tester.takeException(), isNull);

        // Error
        await tester.pumpWidget(wrap(SoftwareUpdateBannerButton(
          currentVersion: '1.0.47',
          updateUrl: '',
          hasError: true,
          statusMessage: '检查更新失败，请稍后重试',
          onCheckUpdate: () => checked++,
          onStartUpdate: () => started++,
        )));
        expect(find.text('检查更新失败，请稍后重试'), findsOneWidget);
        expect(tester.takeException(), isNull);
      }
    });
  });

  group('SoftwareUpdateCard', () {
    testWidgets('supports narrow and wide layouts and invokes check/update callbacks',
        (tester) async {
      for (final width in [320.0, 720.0]) {
        var checked = 0;
        var started = 0;

        await tester.pumpWidget(MaterialApp(
          home: Scaffold(
            body: Center(
              child: SizedBox(
                width: width,
                child: SoftwareUpdateCard(
                  currentVersion: '1.0.47',
                  updateUrl:
                      'https://zperme.top/download/LinkRemote-1.0.48-x86_64.exe',
                  updateVersion: '1.0.48',
                  statusMessage: '发现新版本 v1.0.48',
                  onCheckUpdate: () => checked++,
                  onStartUpdate: () => started++,
                ),
              ),
            ),
          ),
        ));

        expect(find.text('软件更新'), findsOneWidget);
        expect(find.text('检查更新'), findsOneWidget);
        expect(find.text('更新到 v1.0.48'), findsOneWidget);
        await tester.tap(find.text('检查更新'));
        await tester.tap(find.text('更新到 v1.0.48'));
        expect(checked, 1);
        expect(started, 1);
        expect(tester.takeException(), isNull);
      }
    });
  });
}
