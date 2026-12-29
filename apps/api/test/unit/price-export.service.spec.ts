import { Logger } from '@nestjs/common';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { gunzipSync } from 'zlib';
import type { Readable } from 'stream';

import { GzipCsvWriter, PriceExportService, type ExportStatus } from '../../src/modules/providers/price-export.service';
import { GamesDropAdapter } from '../../src/modules/providers/adapters/gamesdrop.adapter';
import { ReloadlyAdapter } from '../../src/modules/providers/adapters/reloadly.adapter';
import { BulkEpinAdapter } from '../../src/modules/providers/adapters/bulkepin.adapter';
import { COLUMNS, PRICE_EXPORT_KEY, STORED_NOTE } from '../../src/modules/providers/price-export';

/** خطوة غير متزامنة صغيرة: الدوال المزيّفة تتصرف كطلب حقيقي. */
const tick = () => Promise.resolve();

const SECRET = 'gd-secret-token-123';
const RL_SECRET = 'rl-client-secret-456';

const offer = (i: number) => ({
  sku: String(i), productName: 'Steam Wallet', offerName: `Steam Wallet ${i} USD`, price: i / 10, currency: 'USD', inStock: true,
  needsPlayerId: false, needsServer: false, region: 'Global',
});

async function readAll(body: Readable) {
  const chunks: Buffer[] = [];
  for await (const c of body) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks).toString('utf8');
}

/** التصدير كاملًا بمحوّلات مزيّفة: قراءة فقط، صفحةً صفحةً، ملف مضغوط واحد بلا أسرار. */
describe('PriceExportService', () => {
  let dir: string;
  let prisma: any;
  let setting: { value: unknown } | null;
  let gd: GamesDropAdapter;
  let rl: ReloadlyAdapter;
  let events: string[];
  let providers: Record<string, { id: string; isActive: boolean; isHealthy: boolean } | null>;
  let service: PriceExportService;
  const forbidden = ['fulfil', 'testOrder', 'quote', 'quoteOffer', 'lookupByKey', 'checkStatus'] as const;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    dir = mkdtempSync(join(tmpdir(), 'price-export-test-'));
    process.env.PRICE_EXPORT_DIR = dir;
    events = [];
    setting = null;
    // لا أي طلب HTTP حقيقي: كل قراءة تمر بالدوال المزيّفة أدناه
    global.fetch = jest.fn(() => Promise.reject(new Error('network is not allowed in this test'))) as unknown as typeof fetch;

    gd = new GamesDropAdapter();
    rl = new ReloadlyAdapter();
    for (const m of forbidden) {
      if (typeof (gd as any)[m] === 'function') jest.spyOn(gd as any, m).mockRejectedValue(new Error(`purchase path ${m} must not be called`));
      if (typeof (rl as any)[m] === 'function') jest.spyOn(rl as any, m).mockRejectedValue(new Error(`purchase path ${m} must not be called`));
    }
    // GamesDrop: فئة «Top Up» صفحتان (1000 + 500)، «Gift Cards» صفحة، و«الكل» يعيد ما سبق + عرضًا جديدًا
    jest.spyOn(gd, 'searchCatalog').mockImplementation(async (_c, q: { category?: string; page?: number }) => {
      await tick();
      events.push(`gd:${q.category ?? 'all'}:${q.page}`);
      if (q.category === 'Top Up') {
        const start = q.page === 1 ? 0 : 1000;
        const n = q.page === 1 ? 1000 : 500;
        return { total: 1500, offers: Array.from({ length: n }, (_, i) => ({ ...offer(start + i + 1), needsPlayerId: true })) };
      }
      if (q.category === 'Gift Cards') return { total: 2, offers: [offer(5001), offer(5002)] };
      return { total: 3, offers: [offer(1), offer(5001), offer(9001)] };
    });
    jest.spyOn(rl, 'read').mockImplementation(async (_c, service: string, path: string) => {
      await tick();
      events.push(`rl:${service}:${path.split('?')[0]}`);
      if (service === 'giftcards') {
        return { totalPages: 1, content: [{ productId: 7, productName: 'PlayStation US', senderCurrencyCode: 'USD', recipientCurrencyCode: 'USD',
          fixedRecipientToSenderDenominationsMap: { '10': 10 }, country: { isoName: 'US' } }] } as never;
      }
      return { totalPages: 1, content: [{ operatorId: 55, name: 'Mattel', denominationType: 'RANGE', senderCurrencyCode: 'USD',
        destinationCurrencyCode: 'MRU', fx: { rate: 40 }, localMinAmount: 50, localMaxAmount: 1000, country: { isoName: 'MR' } }] } as never;
    });

    providers = {
      gamesdrop: { id: 'gd-1', isActive: true, isHealthy: true },
      reloadly: { id: 'rl-1', isActive: true, isHealthy: true },
      foxreload: { id: 'fx-1', isActive: true, isHealthy: false },
      fazercards: null,
    };
    prisma = {
      systemSetting: {
        findUnique: jest.fn(() => Promise.resolve(setting ? { key: PRICE_EXPORT_KEY, value: setting.value } : null)),
        update: jest.fn(async ({ data }: any) => {
          await tick();
          setting = { value: JSON.parse(JSON.stringify(data.value)) };
          events.push(`save:${(data.value as ExportStatus).totalRows}`);
          return {};
        }),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn(async (_s: TemplateStringsArray, value: string) => {
        await tick();
        setting = { value: JSON.parse(value) };
        return [{ key: PRICE_EXPORT_KEY }];
      }),
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      provider: { findFirst: jest.fn(({ where }: any) => Promise.resolve(providers[where.code] ?? null)) },
      productProvider: {
        findMany: jest.fn(async ({ where }: any) => {
          await tick();
          if (where.providerId === 'gd-1') return where.providerSku.in.includes('2') ? [{ providerSku: '2', product: { sku: 'GD-2' } }] : [];
          if (where.providerId === 'rl-1') return [{ providerSku: 'gc:7:10~alt', product: { sku: 'GC-PSN-US-10' } }, { providerSku: '55:100', product: { sku: 'TOP-MATTEL-100' } }];
          return [];
        }),
      },
    };
    const registry: any = {
      credentialsFor: jest.fn((id: string) => Promise.resolve(id === 'gd-1'
        ? { adapter: gd, creds: { baseUrl: 'x', apiKey: SECRET, config: { countryCode: 'MR' } }, code: 'gamesdrop' }
        : { adapter: rl, creds: { baseUrl: 'x', apiKey: 'rl-client', apiSecret: RL_SECRET, config: {} }, code: 'reloadly' })),
    };
    service = new PriceExportService(prisma, registry);
  });

  afterEach(async () => {
    await tick();
    // @ts-expect-error test cleanup
    delete global.fetch;
    delete process.env.PRICE_EXPORT_DIR;
    jest.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  async function runToEnd() {
    const res = await service.start('admin-1');
    expect(res.started).toBe(true);
    await service.running;
    return setting!.value as ExportStatus;
  }

  it('exports every supplier read-only into one gzip CSV without secrets', async () => {
    await tick();
    const original = GzipCsvWriter.prototype.write;
    const writes = jest.spyOn(GzipCsvWriter.prototype, 'write').mockImplementation(function (this: GzipCsvWriter, chunk: string) {
      events.push(`write:${chunk.split('\r\n').length - 1}`);
      return original.call(this, chunk);
    });
    const s = await runToEnd();

    expect(s.state).toBe('done');
    expect(s.suppliers.GamesDrop).toEqual({ state: 'done', rows: 1503 });
    expect(s.suppliers['Reloadly بطاقات']).toEqual({ state: 'done', rows: 1 });
    expect(s.suppliers['Reloadly شحن']).toEqual({ state: 'done', rows: 1 });
    expect(s.suppliers.FoxReload).toMatchObject({ state: 'skipped', reason: expect.stringContaining('غير متصل') });
    expect(s.suppliers.FazerCards).toMatchObject({ state: 'skipped', reason: expect.stringContaining('غير مربوط') });
    expect(s.totalRows).toBe(1505);
    expect(s.lastFile).toMatchObject({ name: s.fileName, rows: 1505 });

    // لا شراء ولا أي طلب شبكة
    for (const m of forbidden) {
      if ((gd as any)[m]?.mock) expect((gd as any)[m]).not.toHaveBeenCalled();
      if ((rl as any)[m]?.mock) expect((rl as any)[m]).not.toHaveBeenCalled();
    }
    expect(global.fetch).not.toHaveBeenCalled();

    // ملف واحد فقط في المجلد، مضغوط، يبدأ بـ BOM وسطر رأس واحد
    expect(readdirSync(dir)).toEqual([s.fileName]);
    const csv = gunzipSync(readFileSync(join(dir, s.fileName!))).toString('utf8');
    expect(csv.startsWith('\uFEFFالمورد,')).toBe(true);
    const lines = csv.trimEnd().split('\r\n');
    expect(lines).toHaveLength(1 + 1505);
    expect(lines.filter((l) => l.startsWith('GamesDrop,9001,'))).toHaveLength(1);
    expect(lines.find((l) => l.startsWith('GamesDrop,2,'))).toContain('GD-2');
    expect(lines.find((l) => l.startsWith('Reloadly,7,'))).toContain('GC-PSN-US-10');
    expect(lines.find((l) => l.startsWith('Reloadly,55,'))).toContain('TOP-MATTEL-100');
    expect(csv).not.toContain(SECRET);
    expect(csv).not.toContain(RL_SECRET);
    expect(JSON.stringify(s)).not.toMatch(new RegExp(`${SECRET}|${RL_SECRET}`));

    // مجرى: كل صفحة تُكتب قبل قراءة الصفحة التالية (رأس + 2 صفحات Top Up + Gift Cards + الكل + بطاقات + شحن)
    expect(writes).toHaveBeenCalledTimes(7);
    const order = events.filter((e) => e.startsWith('gd:') || e.startsWith('write:'));
    expect(order.slice(0, 7)).toEqual(['write:1', 'gd:Top Up:1', 'write:1000', 'gd:Top Up:2', 'write:500', 'gd:Gift Cards:1', 'write:2']);
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'providers.price_export.start', userId: 'admin-1' }) }));
  });

  it('exports the Bulk Epin catalog read-only, kind by kind, with linked SKUs and recipient fields', async () => {
    await tick();
    const BE_SECRET = 'be-secret-key-789';
    const be = new BulkEpinAdapter();
    for (const m of forbidden) {
      if (typeof (be as any)[m] === 'function') jest.spyOn(be as any, m).mockRejectedValue(new Error(`purchase path ${m} must not be called`));
    }
    const read = jest.spyOn(be, 'readProducts').mockImplementation(async (_c, kind) => {
      await tick();
      return kind === 'topups'
        ? { total: 1, items: [{ category_id: 'pubg', name: 'PUBG Mobile' }] }
        : kind === 'giftcards' ? { total: 1, items: [{ category_id: 'itunes_us', name: 'iTunes US' }] } : { total: 0, items: [] };
    });
    jest.spyOn(be, 'productOffers').mockImplementation(async (_c, kind) => {
      await tick();
      return kind === 'topups'
        ? [{ sku: 'topups:pubg:uc60', productName: 'PUBG Mobile', offerName: '60 UC', price: 0.88, currency: 'USD', inStock: true,
          needsPlayerId: true, needsServer: false, requiredFields: ['player_id'] }]
        : [{ sku: 'giftcards:itunes_us:c10', productName: 'iTunes US', offerName: 'iTunes 10 USD', price: 9.4, currency: 'USD', inStock: true,
          needsPlayerId: false, needsServer: false }];
    });
    providers.bulkepin = { id: 'be-1', isActive: true, isHealthy: true };
    const credentialsFor = (service as any).registry.credentialsFor as jest.Mock;
    const base = credentialsFor.getMockImplementation()!;
    credentialsFor.mockImplementation((id: string) => (id === 'be-1'
      ? Promise.resolve({ adapter: be, creds: { baseUrl: 'x', apiKey: BE_SECRET }, code: 'bulkepin' })
      : base(id)));
    const findMany = prisma.productProvider.findMany.getMockImplementation();
    prisma.productProvider.findMany.mockImplementation(async (args: any) => {
      await tick();
      if (args.where.providerId === 'be-1') return args.where.providerSku.in.includes('topups:pubg:uc60') ? [{ providerSku: 'topups:pubg:uc60', product: { sku: 'PUBG-60' } }] : [];
      return findMany(args);
    });
    service.bulkEpinPaceMs = 0;

    const s = await runToEnd();
    expect(s.suppliers['Bulk Epin']).toEqual({ state: 'done', rows: 2 });
    expect(read.mock.calls.map((c) => c[1])).toEqual(['topups', 'giftcards', 'gamekeys']);
    const csv = gunzipSync(readFileSync(join(dir, s.fileName!))).toString('utf8');
    const top = csv.split('\r\n').find((l) => l.startsWith('Bulk Epin,topups:pubg:uc60,'))!;
    expect(top).toContain('PUBG-60');
    expect(top).toContain('شحن مباشر');
    expect(top).toContain('player_id');
    expect(csv.split('\r\n').find((l) => l.startsWith('Bulk Epin,giftcards:itunes_us:c10,'))).toContain('9.4');
    expect(csv).not.toContain(BE_SECRET);
    for (const m of forbidden) if ((be as any)[m]?.mock) expect((be as any)[m]).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('writes stored legacy links with their saved cost when the legacy supplier is connected', async () => {
    await tick();
    providers.foxreload = { id: 'fx-1', isActive: true, isHealthy: true };
    prisma.productProvider.findMany.mockImplementation(async ({ where }: any) => {
      await tick();
      if (where.providerId === 'fx-1') {
        return [{ id: 'l1', providerSku: 'fox-9', providerCost: '3.2', isActive: true, updatedAt: new Date('2026-12-01T00:00:00Z'),
          product: { sku: 'TOP-FOX-9', nameAr: 'شحن', nameEn: 'Top up', type: 'GAME_TOPUP', isActive: true, category: null } }];
      }
      return [];
    });
    const s = await runToEnd();
    expect(s.suppliers.FoxReload).toEqual({ state: 'done', rows: 1 });
    const csv = gunzipSync(readFileSync(join(dir, s.fileName!))).toString('utf8');
    const line = csv.split('\r\n').find((l) => l.startsWith('FoxReload,'))!;
    expect(line).toContain('3.2');
    expect(line).toContain(STORED_NOTE);
    expect(line).toContain('2026-12-01T00:00:00.000Z');
  });

  it('keeps going when one supplier fails and records why', async () => {
    await tick();
    (rl.read as jest.Mock).mockImplementation(async (_c: unknown, svc: string) => {
      await tick();
      if (svc === 'giftcards') throw new Error('Reloadly 400 on /products');
      return { totalPages: 1, content: [] };
    });
    const s = await runToEnd();
    expect(s.state).toBe('done');
    expect(s.suppliers['Reloadly بطاقات']).toMatchObject({ state: 'failed', reason: 'Reloadly 400 on /products' });
    expect(s.suppliers['Reloadly شحن']).toEqual({ state: 'done', rows: 0 });
    expect(s.suppliers.GamesDrop.rows).toBe(1503);
  });

  it('does not start a second run while one holds the lock', async () => {
    await tick();
    prisma.$queryRaw.mockResolvedValueOnce([]);
    const res = await service.start('admin-1');
    expect(res.started).toBe(false);
    expect(gd.searchCatalog).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('removes older export files and serves the latest as gzip or plain CSV', async () => {
    await tick();
    writeFileSync(join(dir, 'supplier-prices-20260101T000000Z.csv.gz'), 'old');
    writeFileSync(join(dir, 'supplier-prices-20260101T000000Z.csv.gz.part'), 'stale');
    writeFileSync(join(dir, 'unrelated.txt'), 'keep');
    const s = await runToEnd();
    expect(readdirSync(dir).sort()).toEqual([s.fileName, 'unrelated.txt'].sort());

    const gz = await service.latestFile(false);
    expect(gz).toMatchObject({ name: s.fileName, size: s.sizeBytes });
    gz!.body.destroy();
    const plain = await service.latestFile(true);
    expect(plain!.name).toBe(s.fileName!.replace(/\.gz$/, ''));
    const text = await readAll(plain!.body);
    expect(text.split('\r\n')[0]).toBe(`\uFEFF${COLUMNS.map(([, l]) => l).join(',')}`);
  });

  it('has no file to serve before the first export', async () => {
    await tick();
    await expect(service.latestFile()).resolves.toBeNull();
    setting = { value: { state: 'done', lastFile: { name: '../../etc/passwd' } } };
    await expect(service.latestFile()).resolves.toBeNull();
  });

  it('flags a run whose heartbeat stopped as stale', async () => {
    await tick();
    setting = { value: { state: 'running', heartbeatAt: new Date(Date.now() - 11 * 60_000).toISOString() } };
    await expect(service.status()).resolves.toMatchObject({ stale: true });
  });
});
