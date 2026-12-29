import { BadRequestException, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { Readable } from 'stream';

import { NO_EXPORT_REASON, SKIP_REASONS, STALE_EXPORT_REASON, SupplierMatchService } from '../../src/modules/providers/supplier-match.service';
import { headerLine, rowLine, type ExportRow } from '../../src/modules/providers/price-export';

const exportRow = (o: Partial<ExportRow>): ExportRow => ({
  supplier: 'GamesDrop', offerId: '1', name: '', category: 'شحن ألعاب وتطبيقات', value: '', country: '', region: 'عالمي', priceUsd: 1,
  feeUsd: null, feePercent: null, availability: 'متوفر', delivery: 'شحن مباشر', source: 'حي من API', pricedAt: '2026-12-18T00:00:00.000Z',
  linked: '', notes: '', ...o,
});

const FILE = headerLine() + [
  exportRow({ offerId: '371', name: 'PUBG Mobile 60 UC', priceUsd: 0.91, linked: 'TOP-PUBG-60' }),
  exportRow({ offerId: '125', name: 'PUBG Mobile 325 UC', priceUsd: 4.61, linked: 'TOP-PUBG-325' }),
  exportRow({ supplier: 'Bulk Epin', offerId: 'topups:pubg_mobile_auto:60_uc', name: 'PUBG Mobile (Auto) - 60 UC', priceUsd: 0.89 }),
  exportRow({ supplier: 'Bulk Epin', offerId: 'topups:pubg_mobile_auto:325_uc', name: 'PUBG Mobile (Auto) - 325 UC', priceUsd: 4.4676 }),
].map(rowLine).join('');

const FINISHED = new Date(Date.now() - 3 * 60 * 60_000).toISOString();

const P60 = '00000000-0000-4000-8000-000000000060';
const P325 = '00000000-0000-4000-8000-000000000325';
const BE = '00000000-0000-4000-8000-0000000000be';
const GD = '00000000-0000-4000-8000-0000000000d0';

describe('SupplierMatchService', () => {
  let prisma: any;
  let exportsSvc: any;
  let setup: any;
  let service: SupplierMatchService;
  /** روابط المورّد الجديد في «قاعدة البيانات» المزيّفة. */
  let beLinks: Array<{ productId: string; providerSku: string; id: string }>;
  let file: string | null;
  let gdPriority: number;

  const dbProduct = (id: string, sku: string) => ({
    id, sku, nameAr: `شدات ببجي ${sku}`, sellPrice: 12, currency: 'USD', delivery: 'AUTO_PROVIDER',
    game: { inputSchema: [{ key: 'player_id', labelAr: 'رقم اللاعب', required: true }] },
    providers: [
      { providerId: GD, isActive: true, priority: gdPriority, provider: { code: 'gamesdrop', isActive: true } },
      ...beLinks.filter((l) => l.productId === id).map(() => ({ providerId: BE, isActive: true, priority: 1, provider: { code: 'bulkepin', isActive: true } })),
    ],
  });

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    beLinks = [];
    file = FILE;
    gdPriority = 0;
    prisma = {
      provider: { findUnique: jest.fn(({ where }: any) => Promise.resolve(where.id === BE ? { id: BE, code: 'bulkepin', isActive: true } : where.id === GD ? { id: GD, code: 'gamesdrop', isActive: true } : null)) },
      product: {
        findMany: jest.fn(({ where }: any) => Promise.resolve([dbProduct(P60, 'TOP-PUBG-60'), dbProduct(P325, 'TOP-PUBG-325')].filter((p) => where.sku.in.includes(p.sku)))),
      },
      productProvider: {
        findMany: jest.fn(() => Promise.resolve(beLinks.map((l) => ({ providerSku: l.providerSku })))),
        findFirst: jest.fn(({ where }: any) => Promise.resolve(beLinks.find((l) => l.productId === where.productId) ?? null)),
      },
      auditLog: { create: jest.fn(() => Promise.resolve({})) },
    };
    exportsSvc = {
      status: jest.fn(() => Promise.resolve({ lastFile: { finishedAt: FINISHED } })),
      latestFile: jest.fn(() => Promise.resolve(file === null ? null : { name: 'x.csv', body: Readable.from([Buffer.from(file, 'utf8')]), size: null })),
    };
    setup = {
      link: jest.fn((_providerId: string, dto: any) => {
        if (beLinks.some((l) => l.providerSku === dto.providerSku && l.productId !== dto.productId)) return Promise.reject(new ConflictException('taken'));
        const row = { id: `link-${dto.productId}`, productId: dto.productId, providerSku: dto.providerSku };
        beLinks.push(row);
        return Promise.resolve(row);
      }),
      setAuto: jest.fn((id: string) => Promise.resolve({ id, autoDelivery: true })),
    };
    service = new SupplierMatchService(prisma, exportsSvc, setup);
  });

  it('lists cheaper offers from the latest export file, sorted by saving', async () => {
    const res = await service.suggestions(BE);
    expect(res.exportFinishedAt).toBe(FINISHED);
    expect(res.reason).toBeUndefined();
    expect(res.items).toEqual([
      expect.objectContaining({ productId: P325, productName: 'شدات ببجي TOP-PUBG-325', currentSupplier: 'GamesDrop', currentCost: 4.61, newCost: 4.4676, savingPercent: 3.1, sellPrice: 12, sellCurrency: 'USD' }),
      expect.objectContaining({ productId: P60, providerSku: 'topups:pubg_mobile_auto:60_uc', currentCost: 0.91, newCost: 0.89 }),
    ]);
  });

  it('no export file → empty list with the Arabic reason', async () => {
    file = null;
    exportsSvc.status.mockResolvedValue(null);
    expect(await service.suggestions(BE)).toEqual({ exportFinishedAt: null, reason: NO_EXPORT_REASON, items: [] });
  });

  it('only Bulk Epin and FazerCards (400 otherwise), 404 for an unknown supplier', async () => {
    await expect(service.suggestions(GD)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.suggestions('00000000-0000-4000-8000-000000000000')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('apply: recomputes, links at our current cost, after the existing links, turns automatic delivery on, audits', async () => {
    const res = await service.apply(BE, [
      { productId: P325, providerSku: 'topups:pubg_mobile_auto:325_uc' },
      { productId: P60, providerSku: 'topups:pubg_mobile_auto:999_uc' }, // ليس في الاقتراحات
      { productId: '00000000-0000-4000-8000-000000000999', providerSku: 'x' },
    ], 'owner');
    expect(res.linked).toBe(1);
    expect(res.skipped).toEqual([
      { productId: P60, reason: SKIP_REASONS.notSuggested },
      { productId: '00000000-0000-4000-8000-000000000999', reason: SKIP_REASONS.notSuggested },
    ]);
    // حدّ الشراء = تكلفتنا الحالية عند GamesDrop (لا سعر المورّد الجديد)، والأولوية بعد الرابط الحالي
    expect(setup.link).toHaveBeenCalledTimes(1);
    expect(setup.link).toHaveBeenCalledWith(BE, { productId: P325, providerSku: 'topups:pubg_mobile_auto:325_uc', providerCost: 4.61, priority: 1 }, 'owner');
    expect(setup.setAuto).toHaveBeenCalledWith(`link-${P325}`, true, 'owner');
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'providers.match_link', entityId: `link-${P325}`, after: expect.objectContaining({ providerCost: 4.61, newCost: 4.4676 }) }),
    });
  });

  it('apply twice is idempotent: the second run links nothing and says it is already linked', async () => {
    const pairs = [{ productId: P60, providerSku: 'topups:pubg_mobile_auto:60_uc' }];
    expect((await service.apply(BE, pairs, 'owner')).linked).toBe(1);
    const again = await service.apply(BE, pairs, 'owner');
    expect(again).toEqual({ linked: 0, items: [], skipped: [{ productId: P60, reason: SKIP_REASONS.alreadyLinked }] });
    expect(setup.link).toHaveBeenCalledTimes(1);
    expect(setup.setAuto).toHaveBeenCalledTimes(1);
  });

  it('apply: a duplicate product in one request and an offer taken meanwhile are skipped', async () => {
    setup.link.mockRejectedValueOnce(new ConflictException('taken'));
    const res = await service.apply(BE, [
      { productId: P60, providerSku: 'topups:pubg_mobile_auto:60_uc' },
      { productId: P60, providerSku: 'topups:pubg_mobile_auto:60_uc' },
    ], 'owner');
    expect(res.linked).toBe(0);
    expect(res.skipped).toEqual([
      { productId: P60, reason: SKIP_REASONS.offerTaken },
      { productId: P60, reason: SKIP_REASONS.duplicate },
    ]);
    expect(setup.setAuto).not.toHaveBeenCalled();
  });

  it('apply: an unexpected error is reported, not thrown', async () => {
    setup.setAuto.mockRejectedValueOnce(new Error('boom'));
    const res = await service.apply(BE, [{ productId: P60, providerSku: 'topups:pubg_mobile_auto:60_uc' }], 'owner');
    expect(res.skipped).toEqual([{ productId: P60, reason: SKIP_REASONS.failed }]);
  });

  it('apply refuses while the supplier is switched off', async () => {
    prisma.provider.findUnique.mockResolvedValueOnce({ id: BE, code: 'bulkepin', isActive: false });
    await expect(service.apply(BE, [{ productId: P60, providerSku: 'x' }], 'owner')).rejects.toBeInstanceOf(BadRequestException);
    expect(setup.link).not.toHaveBeenCalled();
  });

  it('an export older than 48 hours is refused with the Arabic reason (the file is not even read)', async () => {
    exportsSvc.status.mockResolvedValue({ lastFile: { finishedAt: new Date(Date.now() - 49 * 60 * 60_000).toISOString() } });
    const res = await service.suggestions(BE);
    expect(res).toMatchObject({ reason: STALE_EXPORT_REASON, items: [] });
    expect(exportsSvc.latestFile).not.toHaveBeenCalled();
    await expect(service.apply(BE, [{ productId: P60, providerSku: 'topups:pubg_mobile_auto:60_uc' }], 'owner'))
      .resolves.toMatchObject({ linked: 0, skipped: [{ productId: P60, reason: SKIP_REASONS.notSuggested }] });
    expect(setup.link).not.toHaveBeenCalled();
  });

  it('an existing link at priority 100 still sorts before the new one (101)', async () => {
    gdPriority = 100;
    await service.apply(BE, [{ productId: P60, providerSku: 'topups:pubg_mobile_auto:60_uc' }], 'owner');
    expect(setup.link).toHaveBeenCalledWith(BE, expect.objectContaining({ priority: 101 }), 'owner');
  });

  it('the export file has no offers of this supplier → reason, no list', async () => {
    file = headerLine() + rowLine(exportRow({ offerId: '371', name: 'PUBG Mobile 60 UC', priceUsd: 0.91, linked: 'TOP-PUBG-60' }));
    const res = await service.suggestions(BE);
    expect(res.items).toEqual([]);
    expect(res.reason).toContain('Bulk Epin');
  });
});
