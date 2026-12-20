/**
 * تجهيز أصول القراءة محليًا وقت البناء فقط. لا يشغّل سكربتات الحزم ولا يتصل
 * الزبون بأي شبكة خارجية. تثبيت البصمات هنا يسبق فكّ أي ملف أو نسخه إلى public.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const assets = [
  ['tesseract.js@7.0.0', 'exPBkd+z+wM1BuMkx/Bjv43OeLBxhL5kKWsz/9JY+DXcXdiBjiAch0V49QR3oAJqCaL5qURE0vx9Eo+G5YE7mA==',
    ['dist/tesseract.min.js', 'dist/worker.min.js', 'dist/tesseract.min.js.LICENSE.txt', 'dist/worker.min.js.LICENSE.txt', 'LICENSE.md']],
  ['tesseract.js-core@7.0.0', 'WnNH518NzmbSq9zgTPeoF8c+xmilS8rFIl1YKbk/ptuuc7p6cLNELNuPAzcmsYw450ca6bLa8j3t0VAtq435Vw==',
    ['tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js', 'LICENSE']],
  ['@tesseract.js-data/eng@1.0.0', 'mbTumm6KQPUHyzTPQaF3ObXYnx0SqqfV2nabqFVQBwD6Kl7PhGSLSzOlfFTWy0P3BjghaSKA2W9GB19Jk+ZcTg==',
    ['4.0.0_best_int/eng.traineddata.gz']],
  ['@tesseract.js-data/ara@1.0.0', 'bB60Av6dsv9LRUrlaM6SgnAwjUpdbanw9Jf3mbhDCZAhX7Cp8u7YjI8EWfCvMhH3R2QJT/2EA8cijqPANOhwaA==',
    ['4.0.0_best_int/ara.traineddata.gz']],
];

const target = resolve('public/ocr-v7');
const cwd = mkdtempSync(join(tmpdir(), 'patron-ocr-'));
try {
  const args = ['pack', '--ignore-scripts', '--workspaces=false', '--prefer-offline', '--json', ...assets.map(([name]) => name)];
  const output = process.env.npm_execpath
    ? execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, encoding: 'utf8' })
    : execFileSync('npm', args, { cwd, encoding: 'utf8' });
  const packs = JSON.parse(output);
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, '.gitignore'), '*\n');
  for (const [id, hash, files] of assets) {
    const file = basename(packs.find(p => p.id === id).filename);
    if (createHash('sha512').update(readFileSync(join(cwd, file))).digest('base64') !== hash) {
      throw new Error('بصمة حزمة قراءة الصور غير مطابقة.');
    }
    execFileSync('tar', ['-xzf', file, ...files.map(path => 'package/' + path)], { cwd });
    for (const path of files) copyFileSync(join(cwd, 'package', path), join(target, basename(path)));
  }
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
