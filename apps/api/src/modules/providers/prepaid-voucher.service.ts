import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { GamesDropAdapter } from './adapters/gamesdrop.adapter';
import { ProviderRegistry } from './provider-registry.service';
import { PriceExportService } from './price-export.service';
import { CardCandidate } from './prepaid-card-snapshot';
import { voucherIdentity, makeVoucherSku, matchesVoucherCatalog, voucherApproved, VOUCHER_APPROVAL } from './prepaid-voucher-policy';
import { funded } from './supplier-balance';

type Preparation = { created: number; enabled: number; skipped: number; errors: number; approved: boolean; finishedAt?: string };
const KEY = 'supplier.prepaid_voucher_preparation';

/** Snapshot names and values are not trusted for importing financial products. Match the live catalog first. */
function matched(r: CardCandidate, product: string, offer: string, region?: string): boolean {
  return r.supplier === 'GamesDrop' && r.network === 'Mastercard' && r.supplierMr === 'allowed' && r.available
    && r.faceMax === null && r.face > 0 && ['USD', 'EUR'].includes(r.currency)
    && /^Rewarble MasterCard GLB$/i.test(product) && /^Global$/i.test(region ?? '')
    && r.name.toLowerCase().startsWith((product + ' - ' + offer + ' - ').toLowerCase())
    && ['Rewarble MasterCard ' + (r.currency === 'USD' ? '$' : '€') + r.face + ' Gift Card',
      'Rewarble MasterCard ' + (r.currency === 'USD' ? '$' : '€') + r.face.toFixed(2) + ' Gift Card'].some((name) => name.toLowerCase() === offer.toLowerCase())
    && (r.currency === 'USD' ? offer.includes('$') : offer.includes('€'));
}

@Injectable()
export class PrepaidVoucherService {
  private readonly logger = new Logger(PrepaidVoucherService.name);
  private running = false;
  constructor(private prisma: PrismaService, private registry: ProviderRegistry, private exporter: PriceExportService) {}

  async status() {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: KEY } });
    return { running: this.running, result: row?.value ?? null };
  }

  /** An explicit owner-only action. Credential secrets are unchanged; the approval is documentary metadata. */
  start(actorId: string | null, approval?: { merchantReference: string; issuerReference: string }) {
    if (this.running) throw new ConflictException('تحضير القسائم جارٍ.');
    if (approval && (typeof approval.merchantReference !== 'string' || typeof approval.issuerReference !== 'string'
      || approval.merchantReference.trim().length < 8 || approval.issuerReference.trim().length < 8
      || approval.merchantReference.length > 250 || approval.issuerReference.length > 250 || !actorId)) {
      throw new BadRequestException('أدخل مرجعي موافقة التوزيع وأهلية موريتانيا المكتوبين.');
    }
    this.running = true;
    void this.prepare(actorId, approval).catch(() => this.logger.error('Voucher preparation failed (no purchase).')).finally(() => { this.running = false; });
    return { started: true };
  }

  private async prepare(actorId: string | null, approval?: { merchantReference: string; issuerReference: string }) {
    const result: Preparation = { created: 0, enabled: 0, skipped: 0, errors: 0, approved: false };
    try {
      const saved = await this.exporter.savedCardReview();
      const provider = await this.prisma.provider.findUnique({ where: { code: 'gamesdrop' } });
      const category = await this.prisma.category.findFirst({ where: { slug: 'gift-cards', isActive: true, deletedAt: null } });
      if (!saved || !provider?.isActive || !provider.isHealthy || !category) throw new Error('No source');
      const { adapter, creds } = await this.registry.credentialsFor(provider.id);
      if (!(adapter instanceof GamesDropAdapter)) throw new Error('Wrong adapter');
      const all = new Map<string, Awaited<ReturnType<GamesDropAdapter['searchCatalog']>>['offers'][number]>();
      // One bounded, read-only scan of the specific brand.
      for (let page = 1; page <= 3; page++) {
        const live = await adapter.searchCatalog(creds, { search: 'Rewarble MasterCard', limit: 100, page, strict: true });
        for (const o of live.offers) all.set(o.sku, o);
        if (page * 100 >= live.total) break;
        if (page === 3) throw new Error('Catalog incomplete');
      }
      if (approval) {
        const config = { ...(creds.config ?? {}), [VOUCHER_APPROVAL]: { country: 'MR',
          merchantReference: approval.merchantReference.trim(), issuerReference: approval.issuerReference.trim(),
          actorId, confirmedAt: new Date().toISOString() } };
        if (!voucherApproved(config)) throw new Error('Wrong market');
        // Concurrent configuration changes must not be overwritten.
        const written = await this.prisma.provider.updateMany({ where: { id: provider.id, updatedAt: provider.updatedAt },
          data: { extraConfig: config as Prisma.InputJsonValue } });
        if (written.count !== 1) throw new Error('Provider changed during validation');
        creds.config = config;
      }
      result.approved = voucherApproved(creds.config);
      for (const r of saved.rows) {
        const sku = makeVoucherSku(r.offerId, r.currency, r.face);
        const o = all.get(r.offerId);
        if (!voucherIdentity(sku) || !o || !matchesVoucherCatalog(sku, o)
          || !matched(r, o.productName, o.offerName, o.region)) { result.skipped++; continue; }
        try {
          const quote = await adapter.quoteVoucherOffer(creds, sku);
          if (!quote.ok) { result.skipped++; continue; }
          const cost = new Prisma.Decimal(quote.price).toDecimalPlaces(4, Prisma.Decimal.ROUND_UP);
          const sell = cost.mul('1.10').toDecimalPlaces(2, Prisma.Decimal.ROUND_UP);
          // Never reassign an existing ordinary listing or override a manually hidden product.
          const raw = await this.prisma.productProvider.findUnique({ where: { providerId_providerSku: { providerId: provider.id, providerSku: r.offerId } } });
          if (raw) { result.skipped++; continue; }
          const existing = await this.prisma.product.findUnique({ where: { sku }, include: { providers: true } });
          const liveQuote = approval && result.approved ? await adapter.quote(sku, creds, 1) : null;
          const canEnable = !!liveQuote?.ok && liveQuote.cost <= quote.price && funded(provider, quote.price, Date.now(), true);
          const metadata = { prepaidVoucher: { network: r.network, name: r.name, face: r.face, currency: r.currency },
            voucherPrepared: true, voucherActivatedAt: canEnable ? new Date().toISOString() : null };
          if (!existing) {
            await this.prisma.product.create({ data: { sku, nameAr: 'قسيمة Rewarble Mastercard ' + r.face + ' ' + r.currency,
              nameEn: 'Rewarble Mastercard voucher ' + r.face + ' ' + r.currency,
              description: 'قسيمة رقمية وليست بطاقة جاهزة. تستبدلها بنفسك على https://rewarble.com/redeem وفق شروط المصدر. رسوم الإصدار والتحقق من الهوية والبلد قد تنطبق؛ لا يمكن ضمان قبولها لدى جميع التجار.',
              type: 'GIFT_CARD', delivery: 'AUTO_PROVIDER', currency: 'USD', categoryId: category.id, costPrice: cost,
              sellPrice: sell, isActive: canEnable, maxPerOrder: 1, selfDelivery: false, metadata,
              providers: { create: { providerId: provider.id, providerSku: sku, providerCost: cost, isActive: canEnable } } } });
            result.created++; if (canEnable) result.enabled++;
          } else if (canEnable && !existing.deletedAt && !existing.isActive && existing.providers.length === 1
            && existing.discountPercent == null && existing.providers[0].providerId === provider.id && existing.providers[0].providerSku === sku) {
            const m = (existing.metadata ?? {}) as Record<string, unknown>;
            if (m.voucherPrepared === true && m.voucherActivatedAt === null) {
              await this.prisma.$transaction(async tx => {
                const updated = await tx.product.updateMany({ where: { id: existing.id, updatedAt: existing.updatedAt, isActive: false, deletedAt: null },
                  data: { isActive: true, costPrice: cost, sellPrice: sell, metadata } });
                if (updated.count !== 1) throw new Error('Product changed');
                await tx.productProvider.update({ where: { id: existing.providers[0].id }, data: { isActive: true, providerCost: cost } });
              });
              result.enabled++;
            }
          }
        } catch { result.errors++; }
      }
    } catch { result.errors++; }
    finally {
      result.finishedAt = new Date().toISOString();
      await this.prisma.systemSetting.upsert({ where: { key: KEY }, create: { key: KEY, value: result as unknown as Prisma.InputJsonValue, group: 'supplier' },
        update: { value: result as unknown as Prisma.InputJsonValue } });
    }
  }

  async purchasable() {
    const provider = await this.prisma.provider.findUnique({ where: { code: 'gamesdrop' } });
    if (!provider?.isActive || !provider.isHealthy || !voucherApproved(provider.extraConfig as Record<string, unknown> | undefined)) return new Map<string, string>();
    const products = await this.prisma.product.findMany({ where: { sku: { startsWith: 'RWMC-' }, isActive: true, deletedAt: null, delivery: 'AUTO_PROVIDER' },
      include: { providers: { where: { providerId: provider.id, isActive: true } } }, take: 200 });
    const ids = new Map<string, string>();
    for (const p of products) {
      if (p.providers.length !== 1 || p.providers[0].providerSku !== p.sku || !funded(provider, Number(p.providers[0].providerCost), Date.now(), true)) continue;
      const card = (p.metadata as { prepaidVoucher?: { name: string; face: number; currency: string } } | null)?.prepaidVoucher;
      if (card) ids.set(JSON.stringify([card.name, card.face, card.currency]), p.id);
    }
    return ids;
  }
}
