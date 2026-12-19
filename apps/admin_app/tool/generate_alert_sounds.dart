// يولّد نغمتَي التنبيه الأصليتين للتطبيق (لا صوت منزَّل من أي مصدر خارجي):
//   android/app/src/main/res/raw/patron_alert_urgent.wav  — «عاجل»: ثلاث نغمات صاعدة تتكرر مرتين
//   android/app/src/main/res/raw/patron_alert_normal.wav  — «عادي»: نغمتان هادئتان
//
// التشغيل من مجلد التطبيق:  dart run tool/generate_alert_sounds.dart
// الناتج WAV أحادي 16 بت بتردد 16 كيلوهرتز، وكل ملف أقل من 100 كيلوبايت.
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

const _rate = 16000;

/// نغمة جرس واحدة: موجة جيبية مع توافقيتين خفيفتين وتلاشٍ أسّي.
List<double> _bell(double freq, double seconds, {double decay = 6}) {
  final n = (seconds * _rate).round();
  final attack = (0.006 * _rate).round();
  return List<double>.generate(n, (i) {
    final t = i / _rate;
    final env = (i < attack ? i / attack : 1.0) * exp(-decay * t);
    final wave = sin(2 * pi * freq * t) + 0.35 * sin(2 * pi * 2 * freq * t) + 0.12 * sin(2 * pi * 3 * freq * t);
    return env * wave / 1.47;
  });
}

List<double> _silence(double seconds) => List<double>.filled((seconds * _rate).round(), 0);

/// يمزج النغمات بالتتابع مع تداخل بسيط ليبدو اللحن متصلًا.
List<double> _sequence(List<List<double>> parts, {double overlap = 0.0}) {
  final out = <double>[];
  final ov = (overlap * _rate).round();
  for (final p in parts) {
    final start = max(0, out.length - ov);
    for (var i = 0; i < p.length; i++) {
      final j = start + i;
      if (j < out.length) {
        out[j] += p[i];
      } else {
        out.add(p[i]);
      }
    }
  }
  return out;
}

Uint8List _wav(List<double> samples, double gain) {
  final peak = samples.fold<double>(0, (m, s) => max(m, s.abs()));
  final scale = peak == 0 ? 0 : gain / peak;
  final data = ByteData(44 + samples.length * 2);
  void ascii(int at, String s) {
    for (var i = 0; i < s.length; i++) {
      data.setUint8(at + i, s.codeUnitAt(i));
    }
  }

  ascii(0, 'RIFF');
  data.setUint32(4, 36 + samples.length * 2, Endian.little);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  data.setUint32(16, 16, Endian.little); // حجم مقطع fmt
  data.setUint16(20, 1, Endian.little); // PCM
  data.setUint16(22, 1, Endian.little); // قناة واحدة
  data.setUint32(24, _rate, Endian.little);
  data.setUint32(28, _rate * 2, Endian.little);
  data.setUint16(32, 2, Endian.little);
  data.setUint16(34, 16, Endian.little);
  ascii(36, 'data');
  data.setUint32(40, samples.length * 2, Endian.little);
  for (var i = 0; i < samples.length; i++) {
    final v = (samples[i] * scale * 32767).round().clamp(-32768, 32767);
    data.setInt16(44 + i * 2, v, Endian.little);
  }
  return data.buffer.asUint8List();
}

void main() {
  final dir = Directory('android/app/src/main/res/raw')..createSync(recursive: true);

  // عاجل: لا (A5) ← دو# (C#6) ← مي (E6) بسرعة، مرتين، ثم مي عالية أطول.
  List<double> rise() => _sequence([
        _bell(880, 0.17, decay: 9),
        _bell(1108.73, 0.17, decay: 9),
        _bell(1318.51, 0.30, decay: 7),
      ], overlap: 0.03);
  final urgent = _sequence([rise(), _silence(0.12), rise(), _silence(0.08), _bell(1760, 0.55, decay: 5)]);

  // عادي: مي (E5) ← لا (A5) هادئتان.
  final normal = _sequence([_bell(659.25, 0.28, decay: 7), _bell(880, 0.55, decay: 5)], overlap: 0.08);

  for (final (name, samples, gain) in [
    ('patron_alert_urgent', urgent, 0.95),
    ('patron_alert_normal', normal, 0.7),
  ]) {
    final bytes = _wav(samples, gain);
    File('${dir.path}/$name.wav').writeAsBytesSync(bytes);
    stdout.writeln('$name.wav  ${(bytes.length / 1024).toStringAsFixed(1)} KB  '
        '${(samples.length / _rate).toStringAsFixed(2)} s');
  }
}
