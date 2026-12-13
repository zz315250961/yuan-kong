import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_hbb/desktop/pages/install_page.dart';
import 'package:flutter_hbb/desktop/widgets/remote_toolbar.dart';
import 'package:flutter_test/flutter_test.dart';

double _relativeLuminance(Color c) {
  double linearize(int channel) {
    final v = channel / 255.0;
    return v <= 0.03928 ? v / 12.92 : math.pow((v + 0.055) / 1.055, 2.4).toDouble();
  }

  return 0.2126 * linearize(c.red) +
      0.7152 * linearize(c.green) +
      0.0722 * linearize(c.blue);
}

double _contrastRatio(Color a, Color b) {
  final la = _relativeLuminance(a);
  final lb = _relativeLuminance(b);
  final bright = math.max(la, lb);
  final dark = math.min(la, lb);
  return (bright + 0.05) / (dark + 0.05);
}

void main() {
  group('install_page path helpers', () {
    test('normalizeInstallPath trims slashes and ignores case', () {
      expect(
        normalizeInstallPath(r'  C:/Program Files/LinkRemote\\\  '),
        equals(r'c:\program files\linkremote'),
      );
      expect(
        normalizeInstallPath(r'C:\Program Files\LinkRemote'),
        equals(normalizeInstallPath(r'c:\program files\linkremote\')),
      );
      expect(normalizeInstallPath(r'D:\'), equals(r'd:\'));
    });

    test('appendAppNameIfNeeded appends once without duplicating folder', () {
      expect(
        appendAppNameIfNeeded(r'D:\Tools', 'LinkRemote'),
        equals(r'D:\Tools\LinkRemote'),
      );
      expect(
        appendAppNameIfNeeded(r'D:\Tools\LinkRemote', 'LinkRemote'),
        equals(r'D:\Tools\LinkRemote'),
      );
      expect(
        appendAppNameIfNeeded(r'D:\Tools\linkremote', 'LinkRemote'),
        equals(r'D:\Tools\linkremote'),
      );
    });

    test('resolveNearestExistingDirectory walks upward to existing parent', () {
      final existing = <String>{r'D:\', r'D:\Apps'};
      expect(
        resolveNearestExistingDirectory(
          r'D:\Apps\NewFolder\LinkRemote',
          existsCheck: (dir) => existing.contains(dir),
        ),
        equals(r'D:\Apps'),
      );
      expect(
        resolveNearestExistingDirectory(
          r'D:\Missing\Sub\LinkRemote',
          existsCheck: (dir) => existing.contains(dir),
        ),
        equals(r'D:\'),
      );
    });
  });

  group('RemoteToolbarStyle contrast & readability', () {
    for (final brightness in Brightness.values) {
      test('all button tones meet WCAG AA (>= 4.5:1) in $brightness mode', () {
        final style = RemoteToolbarStyle.of(brightness);

        for (final tone in ToolbarButtonTone.values) {
          for (final hovered in const [false, true]) {
            final bg = style.tileBackground(tone, hovered);
            final iconFg = style.iconForeground(tone, hovered);
            final labelFg = style.labelForeground(tone, hovered);

            final iconContrast = _contrastRatio(iconFg, bg);
            final labelContrast = _contrastRatio(labelFg, bg);

            expect(
              iconContrast,
              greaterThanOrEqualTo(4.5),
              reason: '$brightness $tone hovered=$hovered icon contrast $iconContrast < 4.5',
            );
            expect(
              labelContrast,
              greaterThanOrEqualTo(4.5),
              reason: '$brightness $tone hovered=$hovered label contrast $labelContrast < 4.5',
            );
          }
        }
      });
    }

    test('light mode neutral label is high-contrast dark ink, never white on white', () {
      final light = RemoteToolbarStyle.of(Brightness.light);
      expect(light.labelRest, isNot(equals(Colors.white)));
      expect(
        _contrastRatio(light.labelRest, light.surface),
        greaterThanOrEqualTo(7.0),
      );
      expect(
        _contrastRatio(light.labelRest, light.tileRest),
        greaterThanOrEqualTo(7.0),
      );
    });
  });
}
