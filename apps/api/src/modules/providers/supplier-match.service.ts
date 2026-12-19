import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DeliveryMode } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { PriceExportService } from './price-export.service';
import { ProviderSetupService } from './provider-setup.service';
import {
  CsvReader, CURRENT_SUPPLIERS, isCostRow, MATCH_SUPPLIERS, parseExportRow, suggestMatches,
  type MatchProduct, type MatchSuggestion, type OfferRow,
} from './supplier-match';

/** ملف أقدم من هذا لا يُعتمد: الأسعار تتغيّر، وحدّ الشراء يُبنى على تكلفة اليوم. */
export const MAX_EXPORT_AGE_MS = 48 * 60 * 60_000;

/** مفاتيح حقول اللعبة (inputSchema: [{ key, … }]). */
function inputKeysOf(schema: unknown): string[] {
  if (!Array.isArray(schema)) return [];
  return schema.flatMap((f) => (f && typeof f === 'object' && typeof (f as { key?: unknown }).key === 'string' ? [(f as { key: string }).key] : []));
}

/** رموز المنتجات في استعلام واحد (حدّ معاملات PostgreSQL). */
const SKU_CHUNK = 5000;

export const NO_EXPORT_REASON = 'لا يوجد ملف أسعار بعد. شغّل «تصدير أسعار الشراء» من صفحة «المورّدون»، وانتظر حتى ينتهي، ثم عد إلى هنا.';
const noOffersReason = (label: string) =>
  `ملف الأسعار الأخير لا يحوي عروض ${label} بأسعار. تأكد أن المورّد متصل، ثم أعد «تصدير أسعار الشراء».`;
export const STALE_EXPORT_REASON = 'ملف الأسعار الأخير أقدم من 48 ساعة، والأسعار تتغيّر. شغّل «تصدير أسعار الشراء» من جديد من صفحة «المورّدون»، ثم عد إلى هنا.';
const NOTHING_CHEAPER_REASON = 'لا يوجد الآن منتج نبيعه بسعر أعلى من عرض مطابق عند هذا المورّد.';

export const SKIP_REASONS = {
  notSuggested: 'لم يعد ضمن الاقتراحات الحالية (تغيّر السعر أو الربط منذ عرض القائمة).',
  alreadyLinked: 'مربوط بهذا العرض من قبل، فلم يتغيّر شيء.',
  offerTaken: 'هذا العرض مربوط بمنتج آخر عند المورّد.',
  duplicate: 'مكرر في الطلب نفسه.',
  failed: 'تعذّر الربط، حاول مرة أخرى.',
} as const;

export interface MatchList {
  exportFinishedAt: string | null;
  reason?: string;
  items: MatchSuggestion[];
}

/**
 * «منتجات أرخص عند هذا المورّد»: يقرأ آخر ملف لتصدير أسعار الشراء ويقترح ربط عروض Bulk Epin أو FazerCards
 * بمنتجاتنا التي نبيعها عبر GamesDrop أو Reloadly حين تكون أرخص، ثم يربط ما اختاره المالك:
 * - حدّ الشراء (providerCost) للرابط الجديد = تكلفتنا الحالية عند المورّد الأرخص الآن، فلا يُدفع للمورّد
 *   الجديد أكثر مما ندفعه اليوم؛
 * - الرابط يُفعَّل تلقائيًا ويبقى المورّد القديم احتياطًا (المحرّك يقارن الأسعار لحظيًا ويشتري من الأرخص،
 *   وينتقل إلى التالي إن رُفض الشراء)، وأولويته بعد روابط المنتج الحالية؛
 * - لا يتغيّر سعر بيع ولا أولوية رابط آخر ولا ظهور منتج.
 */
@Injectable()
export class SupplierMatchService {
  private readonly log = new Logger(SupplierMatchService.name);

  constructor(
    private prisma: PrismaService,
    private exports: PriceExportService,
    private setup: ProviderSetupService,
  ) {}

  private async target(providerId: string) {
    const provider = await this.prisma.provider.findUnique({ where: { id: providerId }, select: { id: true, code: true, isActive: true } });
    if (!provider) throw new NotFoundException({ error: 'PROVIDER_NOT_FOUND', message: 'المورّد غير موجود.' });
    const label = MATCH_SUPPLIERS[provider.code];
    if (!label) {
      throw new BadRequestException({ error: 'MATCH_UNSUPPORTED', message: 'هذه الميزة متاحة لـ Bulk Epin وFazerCards فقط.' });
    }
    return { ...provider, label };
  }

  /** صفوف الملف التي تهمّ هذا المورّد: عروضه، وصفوف تكلفتنا عند GamesDrop وReloadly. null إن لم يوجد ملف. */
  private async readRows(label: string): Promise<OfferRow[] | null> {
    const file = await this.exports.latestFile(true);
    if (!file) return null;
    const rows: OfferRow[] = [];
    const reader = new CsvReader();
    const keep = (cells: string[]) => {
      const r = parseExportRow(cells);
      if (r && (r.supplier === label || isCostRow(r))) rows.push(r);
    };
    file.body.setEncoding('utf8');
    for await (const chunk of file.body) for (const cells of reader.push(chunk as string)) keep(cells);
    for (const cells of reader.end()) keep(cells);
    return rows;
  }

  /** منتجاتنا المذكورة في صفوف التكلفة، بروابطها الحالية. */
  private async products(rows: OfferRow[], providerId: string): Promise<Map<string, MatchProduct & { priorities: number[] }>> {
    const skus = [...new Set(rows.filter(isCostRow).flatMap((r) => r.linked))];
    const out = new Map<string, MatchProduct & { priorities: number[] }>();
    for (let i = 0; i < skus.length; i += SKU_CHUNK) {
      const found = await this.prisma.product.findMany({
        where: { sku: { in: skus.slice(i, i + SKU_CHUNK) }, deletedAt: null },
        select: {
          id: true, sku: true, nameAr: true, sellPrice: true, currency: true, delivery: true, game: { select: { inputSchema: true } },
          providers: { select: { providerId: true, isActive: true, priority: true, provider: { select: { code: true, isActive: true } } } },
        },
      });
      for (const p of found) {
        const active = new Set<string>();
        // يُعدّ المنتج «نبيعه عبر مورّد» فقط إن كان تسليمه آليًا وربطه بذلك المورّد مفعّلًا، فتشغيل الرابط الجديد لا يغيّر طريقة تسليمه
        if (p.delivery === DeliveryMode.AUTO_PROVIDER) {
          for (const l of p.providers) {
            const label = Object.keys(CURRENT_SUPPLIERS).find((k) => CURRENT_SUPPLIERS[k] === l.provider.code);
            if (label && l.isActive && l.provider.isActive) active.add(label);
          }
        }
        out.set(p.sku, {
          id: p.id, sku: p.sku, nameAr: p.nameAr, sellPrice: Number(p.sellPrice), currency: p.currency,
          activeSuppliers: active,
          linkedToTarget: p.providers.some((l) => l.providerId === providerId),
          priorities: p.providers.filter((l) => l.isActive).map((l) => l.priority),
          inputKeys: inputKeysOf(p.game?.inputSchema),
        });
      }
    }
    return out;
  }

  private async compute(providerId: string, label: string) {
    const status = await this.exports.status();
    const exportFinishedAt = status?.lastFile?.finishedAt ?? null;
    const finished = exportFinishedAt ? Date.parse(exportFinishedAt) : NaN;
    if (exportFinishedAt && !(Date.now() - finished <= MAX_EXPORT_AGE_MS)) {
      return { exportFinishedAt, reason: STALE_EXPORT_REASON, items: [] as MatchSuggestion[], products: new Map() };
    }
    const rows = exportFinishedAt ? await this.readRows(label) : null;
    if (!rows) return { exportFinishedAt, reason: NO_EXPORT_REASON, items: [] as MatchSuggestion[], products: new Map() };
    if (!rows.some((r) => r.supplier === label && r.priceUsd !== null)) {
      return { exportFinishedAt, reason: noOffersReason(label), items: [] as MatchSuggestion[], products: new Map() };
    }
    const [products, taken] = await Promise.all([
      this.products(rows, providerId),
      this.prisma.productProvider.findMany({ where: { providerId }, select: { providerSku: true } }),
    ]);
    const items = suggestMatches(rows, label, products, new Set(taken.map((t) => t.providerSku)));
    return { exportFinishedAt, ...(items.length ? {} : { reason: NOTHING_CHEAPER_REASON }), items, products };
  }

  /** قائمة الاقتراحات (قراءة فقط). */
  async suggestions(providerId: string): Promise<MatchList> {
    const { label } = await this.target(providerId);
    const { exportFinishedAt, reason, items } = await this.compute(providerId, label);
    return { exportFinishedAt, ...(reason && { reason }), items };
  }

  /**
   * يربط ما اختاره المالك، بعد إعادة حساب الاقتراحات: كل زوج ليس في القائمة الحالية يُتخطّى بسببه. التطبيق
   * مرتين لا يكرّر شيئًا (الرابط الموجود يُذكر «مربوط من قبل»).
   */
  async apply(providerId: string, pairs: Array<{ productId: string; providerSku: string }>, actorId: string) {
    const provider = await this.target(providerId);
    if (!provider.isActive) {
      throw new BadRequestException({ error: 'PROVIDER_INACTIVE', message: 'شغّل المورّد أولًا من صفحته ثم أعد المحاولة.' });
    }
    const { items, products } = await this.compute(providerId, provider.label);
    const current = new Map(items.map((s) => [`${s.productId}|${s.providerSku}`, s]));
    const prioritiesOf = new Map<string, number[]>([...products.values()].map((p) => [p.id, p.priorities]));

    const linked: Array<{ productId: string; providerSku: string; linkId: string; providerCost: number; newCost: number }> = [];
    const skipped: Array<{ productId: string; reason: string }> = [];
    const seen = new Set<string>();
    for (const pair of pairs) {
      if (seen.has(pair.productId)) {
        skipped.push({ productId: pair.productId, reason: SKIP_REASONS.duplicate });
        continue;
      }
      seen.add(pair.productId);
      const s = current.get(`${pair.productId}|${pair.providerSku}`);
      if (!s) {
        const existing = await this.prisma.productProvider.findFirst({
          where: { productId: pair.productId, providerId }, select: { providerSku: true },
        });
        skipped.push({
          productId: pair.productId,
          reason: existing?.providerSku === pair.providerSku ? SKIP_REASONS.alreadyLinked : SKIP_REASONS.notSuggested,
        });
        continue;
      }
      // بعد روابط المنتج الحالية: إن لم يُعرف سعر أي مورّد لحظيًا يبقى ترتيب الأولوية القديم كما كان. حدّ
      // LinkProductDto (100) للطلبات من اللوحة؛ هنا يُتجاوز عمدًا (العمود عدد صحيح) حتى يبقى الرابط الجديد بعد
      // رابط أولويته 100، فلا يتقدّم عليه بالترتيب الثانوي (providerCost الأقل)
      const priorities = prioritiesOf.get(s.productId) ?? [];
      const priority = (priorities.length ? Math.max(...priorities) : 0) + 1;
      try {
        const row = await this.setup.link(
          providerId,
          { productId: s.productId, providerSku: s.providerSku, providerCost: s.currentCost, priority },
          actorId,
        );
        await this.setup.setAuto(row.id, true, actorId);
        await this.prisma.auditLog.create({
          data: {
            userId: actorId, action: 'providers.match_link', entityType: 'Provider', entityId: row.id,
            after: {
              productId: s.productId, providerSku: s.providerSku, providerCost: s.currentCost, newCost: s.newCost,
              currentSupplier: s.currentSupplier, savingPercent: s.savingPercent, priority,
            },
          },
        });
        linked.push({ productId: s.productId, providerSku: s.providerSku, linkId: row.id, providerCost: s.currentCost, newCost: s.newCost });
      } catch (e) {
        if (e instanceof ConflictException) {
          skipped.push({ productId: s.productId, reason: SKIP_REASONS.offerTaken });
        } else {
          this.log.warn(`match link ${s.productId} ${s.providerSku}: ${(e as Error).message}`);
          skipped.push({ productId: s.productId, reason: SKIP_REASONS.failed });
        }
      }
    }
    return { linked: linked.length, items: linked, skipped };
  }
}
