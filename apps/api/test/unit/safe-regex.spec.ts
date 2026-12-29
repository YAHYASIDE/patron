import { readFileSync } from 'fs';
import { join } from 'path';
import { isSafeRegex } from '../../src/modules/catalog/dto/catalog.dto';

// الأنماط الخطرة في ملف JSON لا في الكود، كي لا يعدّها فاحص CodeQL تعبيرات منتظمة في المشروع
const { unsafe } = JSON.parse(readFileSync(join(__dirname, '../fixtures/unsafe-patterns.json'), 'utf8')) as { unsafe: string[] };
import { publicMetadata } from '../../src/modules/catalog/products.service';

describe('isSafeRegex (أنماط حقول اللعبة)', () => {
  it('يقبل أنماط المتجر المعتادة', () => {
    for (const r of ['^(\\+?222)?[234][0-9]{7}$', '^[0-9]{6,12}$', '^\\d{5,20}$', '^[A-Za-z0-9_]{3,32}$', '^(\\d{3})-\\d{4}$']) {
      expect(isSafeRegex(r)).toBe(true);
    }
  });

  it('يرفض نمطًا غير صالح أو قد يجمّد الخادم', () => {
    for (const r of [...unsafe, 'a'.repeat(201), 42]) {
      expect(isSafeRegex(r)).toBe(false);
    }
  });
});

describe('publicMetadata', () => {
  it('يمرّر الدليل والعلامة والمنطقة فقط، ويخفي سعر المورّد ومعرّفاته', () => {
    const meta = {
      guide: { ar: 'x' },
      cardBrand: { key: 'adidas' },
      area: { code: 'DE' },
      autoFrozen: { supplierPrice: 9, sellUsd: 10, marginPercent: 10 },
      gamesdropImport: { productId: 1 },
      gamesdropKey: { region: 'EU' },
      keyPaused: true,
    };
    expect(publicMetadata(meta)).toEqual({ guide: { ar: 'x' }, cardBrand: { key: 'adidas' }, area: { code: 'DE' } });
    expect(publicMetadata({ autoFrozen: {} })).toBeNull();
    expect(publicMetadata(null)).toBeNull();
    expect(publicMetadata([1])).toBeNull();
  });
});
