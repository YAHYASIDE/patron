import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { ProviderRegistry } from './provider-registry.service';
import { LiveQuoteService, describe } from './live-quote.service';
import { feasibility, judgeQuote } from './live-quote';
import { purchaseCap } from './provider-engine.service';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import { SupplyCheck, SupplyContext, SupplyLine } from '../orders/supply-check';
import { SupplierQuote } from './adapters/provider-adapter.interface';
import { funded } from './supplier-balance';

/** سبب الجواب النهائي كما يقرؤه المالك. */
const REASON_AR: Record<string, string> = {
  out_of_stock: 'نفد أو لا يكفي المخزون للكمية',
  blocked: 'محظور في البلد',
  not_found: 'العرض غير موجود',
  mapping: 'ربط المنتج بالمورّد غير صالح',
};

/** رسالة الزبون حين لا يملك أي مورّد له رصيدًا يكفي (المتجر يترجمها). */
export const UNFUNDED_MESSAGE = 'هذا المنتج غير متوفر حاليًا';

/** رسالة الزبون حين لا يبيعه أي مورّد الآن بسعر البيع (المتجر يترجمها). */
export const NO_SUPPLIER_MESSAGE = 'هذا المنتج غير متوفر الآن بهذا السعر، جرّب لاحقًا';

/** أقصى انتظار لكل الفحص: بعده يُقبل الطلب كما قبل (والحرس باقٍ عند الشراء). */
export const FEASIBILITY_DEADLINE_MS = 7_000;

/** أقصى عمر لجواب محفوظ يُرفض به طلب: الأقدم يُسأل عنه المورّد من جديد قبل الرفض. */
export const FRESH_MS = 10_000;

/** لا يُكتب إشعار المالك عن المنتج نفسه أكثر من مرة في هذه المدة (والمفتاح يومي في القاعدة). */
const NOTICE_EVERY_MS = 10 * 60_000;

/**
 * قبل قبول الطلب (قبل الدفع): لكل منتج تسليمه آلي من مورّد، يجب أن يبيعه مورّد نشط سليم واحد على
 * الأقل الآن بما لا يتجاوز ما سيدفعه الزبون في القطعة (بعد خصم المنتج والكوبون، بالدولار بسعر صرف
 * العرض، ناقص سنت: الحدّ نفسه الذي يحرس الشراء) ولا التكلفة المتفق عليها. يُرفض الطلب فقط حين يجيب كل المورّدين
 * جوابًا نهائيًا (سعر أعلى، نفد، غير موجود). مورّد لا يجيب (مهلة أو خطأ) لا يمنع الطلب.
 */
@Injectable()
export class SupplyFeasibilityService implements SupplyCheck {
  private readonly logger = new Logger(SupplyFeasibilityService.name);
  private readonly noticed = new Map<string, number>();

  constructor(
    private registry: ProviderRegistry,
    private live: LiveQuoteService,
    private staff: StaffNotificationsService,
  ) {}

  async assertFeasible(lines: SupplyLine[], ctx: SupplyContext): Promise<void> {
    const auto = lines.filter((l) => l.delivery === 'AUTO_PROVIDER');
    if (auto.length === 0) return;

    // رصيد المورّد أولًا، لكل سطر وقبل أي سؤال سعر أو مهلة (قاعدة بيانات فقط، سريع): سلة فيها منتج لا يكفي
    // رصيد أي مورّد له تُرفض دائمًا قبل الدفع، ولو تأخّر جواب سعر سطر آخر
    const fundedLinks = new Map<SupplyLine, Awaited<ReturnType<ProviderRegistry['candidatesFor']>>>();
    const now = Date.now();
    for (const line of auto) {
      let all: Awaited<ReturnType<ProviderRegistry['candidatesFor']>>;
      try {
        all = await this.registry.candidatesFor(line.productId);
      } catch (err) {
        // تعذّر القراءة لا يمنع الطلب (كما قبل)؛ حارس الرصيد عند الشراء باقٍ
        this.logger.error(`supplier balance check for ${line.productId} failed: ${(err as Error)?.message ?? err}`);
        continue;
      }
      if (all.length === 0) continue; // assertAvailable رفضه قبل هذا إن لم يكن له مورّد
      const links = all.filter((l) => funded(l.provider, Number(l.providerCost) * line.quantity, now));
      if (links.length === 0) {
        this.logger.warn(`order refused before payment: no supplier of ${line.productId} has the balance for ${line.quantity} unit(s)`);
        // «غير متوفر حاليًا» (المتجر يزيل السطر ويقول السبب)
        throw new BadRequestException({
          error: 'PRODUCT_UNAVAILABLE',
          message: UNFUNDED_MESSAGE,
          productId: line.productId,
          productNameAr: line.productNameAr,
          reason: 'supplier_balance',
        });
      }
      fundedLinks.set(line, links);
    }

    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), FEASIBILITY_DEADLINE_MS);
      timer.unref?.();
    });
    // خطأ غير متوقع في الفحص (قاعدة البيانات مثلًا) لا يمنع الطلب: يُقبل كما قبل، والحرس عند الشراء باقٍ
    const checks = Promise.all(
      auto.map((line) => {
        const links = fundedLinks.get(line);
        if (!links) return Promise.resolve(null);
        return this.checkLine(line, ctx, links).catch((err) => {
          this.logger.error(`supplier price check for ${line.productId} failed: ${(err as Error)?.message ?? err}`);
          return null;
        });
      }),
    );
    const results = await Promise.race([checks, deadline]).finally(() => timer && clearTimeout(timer));
    if (!results) {
      this.logger.warn(`supplier price check took over ${FEASIBILITY_DEADLINE_MS}ms; order accepted as before`);
      return;
    }

    const blocked = results.filter((r): r is NonNullable<typeof r> => r !== null);
    if (blocked.length === 0) return;
    for (const b of blocked) await this.tellOwner(b);
    const first = blocked[0];
    throw new BadRequestException({
      error: 'NO_SUPPLIER_AT_PRICE',
      message: NO_SUPPLIER_MESSAGE,
      productId: first.line.productId,
      productNameAr: first.line.productNameAr,
    });
  }

  /** null إن أمكن الشراء أو لم يُعرف (فيُقبل)، وإلا تفاصيل الرفض. `links`: روابط المورّدين المموّلين وحدهم. */
  private async checkLine(line: SupplyLine, ctx: SupplyContext, links: Awaited<ReturnType<ProviderRegistry['candidatesFor']>>) {
    const order = { fxRate: ctx.fxRate, fxMarkup: ctx.fxMarkup ?? null, wholesaleMinMarginPercent: ctx.wholesaleMinMarginPercent ?? null };
    // الحدّ نفسه الذي يحرس الشراء (purchaseCap على سعر البند في الطلب): سعر القطعة بعد خصم المنتج ÷ سعر
    // الصرف ناقص سنت، بلا حصة الكوبون؛ فالكوبون قد يأخذ الهامش كله بقاعدة المالك ولا يمنع الشراء
    // (وعرض الجملة بحدّه الأضيق: ÷ هامش الصرف ÷ (1 + الحد الأدنى))
    const guards = links.map((link) => purchaseCap({ unitPrice: line.unitPrice, order }, link.providerCost));
    const judge = (quotes: SupplierQuote[]) =>
      links.map((link, i) => {
        const verdict = judgeQuote(quotes[i], guards[i]);
        return { ...describe(link, quotes[i], verdict), maxUnitCost: guards[i].maxUnitCost, saleCeiling: guards[i].saleCeiling };
      });
    let rows = judge(await this.live.quoteMany(links, { quantity: line.quantity }));
    let decision = feasibility(rows.map((r) => r.verdict));
    // لا رفض بجواب محفوظ قديم: يُسأل المورّدون مرة أخرى بأجوبة لا يتجاوز عمرها FRESH_MS قبل الرفض
    if (decision === 'blocked') {
      rows = judge(await this.live.quoteMany(links, { quantity: line.quantity, maxAgeMs: FRESH_MS }));
      decision = feasibility(rows.map((r) => r.verdict));
    }
    if (decision === 'unknown') {
      this.logger.warn(`supplier price check for ${line.productId}: no supplier answered; order accepted, purchase guards still apply`);
    }
    if (decision !== 'blocked') return null;
    this.logger.warn(
      `order refused before payment: no supplier sells ${line.productId} at or under ${rows[0]?.saleCeiling ?? '?'} USD — ` +
        rows.map((r) => `${r.code}=${r.cost ?? r.reason}`).join(', '),
    );
    return { line, rows };
  }

  private async tellOwner({ line, rows }: { line: SupplyLine; rows: Array<ReturnType<typeof describe> & { saleCeiling?: number; maxUnitCost: number }> }) {
    const now = Date.now();
    const last = this.noticed.get(line.productId);
    if (last !== undefined && now - last < NOTICE_EVERY_MS) return;
    this.noticed.set(line.productId, now);
    if (this.noticed.size > 1_000) this.noticed.delete(this.noticed.keys().next().value as string);

    const usd = (n: number | undefined) => (n === undefined ? '؟' : `${n.toFixed(2)}$`);
    const ceiling = rows[0]?.saleCeiling;
    const detail = rows
      .map((r) => {
        if (r.cost === undefined) return `${r.code}: ${REASON_AR[r.reason ?? ''] ?? 'العرض غير موجود'}`;
        const aboveSale = ceiling !== undefined && r.cost > ceiling;
        return `${r.code}: ${usd(r.cost)} (${aboveSale ? 'أعلى من سعر البيع' : `أعلى من التكلفة المتفق عليها ${usd(r.maxUnitCost)}`})`;
      })
      .join('، ');
    await this.staff.notify({
      type: 'supplier.no_seller',
      priority: 'HIGH',
      title: `منتج ${line.productNameAr}: لا يوجد مورّد يبيعه بأقل من سعر البيع الآن`,
      body:
        `رُفض طلب زبون قبل الدفع (${line.quantity} قطعة) لأن أسعار المورّدين الآن أعلى مما سيدفعه (${usd(ceiling)} للقطعة) أو العرض غير متوفر: ${detail}. ` +
        (rows.some((r) => r.reason === 'mapping')
          ? 'صحّح ربط المنتج بالمورّد، أو ارفع سعر البيع أو اربط مورّدًا أرخص من صفحة المنتج.'
          : 'ارفع سعر البيع أو اربط مورّدًا أرخص من صفحة المنتج.'),
      link: `/products/${line.productId}`,
      entityType: 'Product',
      entityId: line.productId,
      data: { rows } as unknown as Prisma.InputJsonValue,
      dedupeKey: `supplier.no_seller:${line.productId}:${new Date().toISOString().slice(0, 10)}`,
    });
  }
}
