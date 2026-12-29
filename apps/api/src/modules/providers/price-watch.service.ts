import { Injectable, Logger, Optional } from '@nestjs/common';
import { DeliveryMode, Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import { ProviderRegistry } from './provider-registry.service';
import { ProviderSetupService } from './provider-setup.service';
import { LiveQuoteService } from './live-quote.service';
import { isDefinitive, judgeQuote } from './live-quote';
import { GamesDropAdapter } from './adapters/gamesdrop.adapter';
import { mapLimit } from './gamesdrop-activation';
import { BULK_CATEGORIES } from './bulk-catalog.service';
import { PRICE_WATCH_KEY, readSettings, watchDecision, type PriceWatchSettings } from './price-watch';
import {
  BIG_JUMP, followCheapest, hasMetaKey, marginOf, mruBeforeAfter, PRICE_EPS, priceLockOf, usd, type FollowContext, type FollowDecision, type FollowProduct,
} from './price-follow';
import { currencyStepsOf } from './price-context';

export const PRICE_WATCH_LAST_KEY = 'supplier.price_watch.last_run';


type ChangeAction = 'raised' | 'restored' | 'dropped' | 'stopped' | 'resumed' | 'thin' | 'locked_rose' | 'jump_stopped' | 'limit_raised';

type Change = {
  sku: string;
  name: string;
  productId: string;
  action: ChangeAction;
  from: number | null;
  to: number;
  /** أقل سعر بيع بالدولار بعد الخصم، قبل القرار وبعده. */
  sellUsdBefore: number;
  sellUsd: number;
  marginPercent: number;
  /** سعر بيعه مجمّد. */
  locked: boolean;
};

type WatchedProduct = {
  id: string; sku: string; nameAr: string; sellPrice: Prisma.Decimal; costPrice: Prisma.Decimal | null; currency: string;
  discountPercent: number | null; metadata: Prisma.JsonValue; isActive: boolean;
  prices: Array<{ id: string; currencyCode: string; sellPrice: Prisma.Decimal }>;
  /** روابط المنتج المفعّلة الأخرى عند مورّدين مفعّلين (غير المفحوص). */
  providers?: OtherLink[];
};

type OtherLink = { id: string; providerId: string; providerSku: string; providerCost: Prisma.Decimal; provider: { code: string } };

/** أرخص رابط آخر اتُّبع سعره بدل سعر الرابط المفحوص (يُحفظ في سجل التدقيق). */
type Via = { code: string; linkId: string; cost: number; ownCost: number };

/** أمثلة في رسالة ملخّص واحدة. */
const EXAMPLES = 3;
/**
 * أقل فاصل بين سؤالين لمورّد آخر (غير GamesDrop) في هذا الفحص، سؤال واحد في كل مرة لكل مورّد:
 * أقل من 100 طلب في الدقيقة (حدّ Bulk Epin)، فلا يزاحم الفحصُ أسئلة الشراء.
 */
export const OTHER_QUOTE_GAP_MS = 650;
const day = () => new Date().toISOString().slice(0, 10);

/**
 * يفحص كل يوم سعر المورّد لكل منتج يُباع بالشراء التلقائي، ويطبّق قاعدة المالك (price-follow.ts):
 * - سعر البيع غير مجمّد وارتفع سعر المورّد → يُرفع سعر البيع (الدولار وكل عملة) ليبقى الربح كما كان،
 *   وتنبيه عادي للمالك. لا يُخفى المنتج بسبب السعر أبدًا؛
 * - سعر البيع مجمّد → لا يتغيّر؛ إن بلغت التكلفة سعر البيع يتوقف البيع بتنبيه عاجل، ويعود وحده حين تنزل؛
 * - انخفض سعر المورّد → تنبيه فقط، ولا يُخفَّض سعر البيع؛
 * - منتجات أخفتها القاعدة القديمة (metadata.autoFrozen) تُعاد بأسعار مرفوعة، برسالة ملخّص واحدة.
 * قراءة فقط عند المورّد: لا يشتري شيئًا. ونفاد العرض أو اختفاؤه لا يغيّر هنا شيئًا (يُترك كما هو).
 */
@Injectable()
export class PriceWatchService {
  private readonly log = new Logger(PriceWatchService.name);
  private running = false;
  /** أسعار المورّدين الآخرين الآن (قراءة فقط، بمهلة قصيرة وذاكرة دقيقة). */
  private readonly quotes: LiveQuoteService;
  /** طابور كل مورّد آخر: نهاية آخر سؤال مع الفاصل. */
  private readonly lanes = new Map<string, Promise<void>>();
  /** الفاصل بين أسئلة المورّد الآخر؛ يُصفّر في الاختبارات. */
  protected otherQuoteGapMs = OTHER_QUOTE_GAP_MS;

  constructor(
    private prisma: PrismaService,
    private registry: ProviderRegistry,
    private setup: ProviderSetupService,
    private staff: StaffNotificationsService,
    @Optional() liveQuotes?: LiveQuoteService,
  ) {
    this.quotes = liveQuotes ?? new LiveQuoteService(registry);
  }

  async settings(): Promise<PriceWatchSettings> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: PRICE_WATCH_KEY } });
    return readSettings(row?.value);
  }

  async state() {
    const [settings, last] = await Promise.all([
      this.settings(),
      this.prisma.systemSetting.findUnique({ where: { key: PRICE_WATCH_LAST_KEY } }),
    ]);
    return { ...settings, running: this.running, lastRun: last?.value ?? null };
  }

  async save(next: PriceWatchSettings, actorId: string) {
    const before = await this.settings();
    await this.prisma.$transaction(async (tx) => {
      await tx.systemSetting.upsert({
        where: { key: PRICE_WATCH_KEY },
        create: { key: PRICE_WATCH_KEY, group: 'providers', value: next, description: 'الفحص اليومي لأسعار المورّد' },
        update: { value: next },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId, action: 'providers.price_watch.update', entityType: 'SystemSetting', entityId: PRICE_WATCH_KEY,
          before, after: next,
        },
      });
    });
    return this.state();
  }

  /** زر «افحص الآن»: يبدأ الفحص في الخلفية ويعود فورًا؛ الصفحة تعرض النتيجة حين تنتهي. */
  start(actorId: string) {
    if (this.running) return { started: false, running: true };
    void this.run('manual', actorId).catch((e) => this.log.error(`price watch failed: ${(e as Error).message}`));
    return { started: true, running: true };
  }

  async run(trigger: 'schedule' | 'manual', actorId: string | null = null) {
    if (this.running) return { skipped: 'running' as const };
    this.running = true;
    try {
      const settings = await this.settings();
      if (trigger === 'schedule' && !settings.enabled) return { skipped: 'disabled' as const };
      return await this.check(settings, trigger, actorId);
    } finally {
      this.running = false;
    }
  }

  private async check(settings: PriceWatchSettings, trigger: string, actorId: string | null) {
    const startedAt = new Date();
    const changes: Change[] = [];
    const counts = {
      checked: 0, ok: 0, rose: 0, raised: 0, dropped: 0, restored: 0, stopped: 0, resumed: 0, thin: 0,
      jumped: 0, limitRaised: 0, unavailable: 0, stale: 0, errors: 0, uncertain: 0,
    };

    const providers = await this.prisma.provider.findMany({ where: { isActive: true }, select: { id: true, code: true } });
    for (const provider of providers) {
      const { adapter, creds } = await this.registry.credentialsFor(provider.id);
      if (!(adapter instanceof GamesDropAdapter)) continue;
      const links = await this.prisma.productProvider.findMany({
        where: {
          providerId: provider.id, isActive: true,
          // الأقسام الكبيرة (آلاف العروض) تُفحص من الكتالوج نفسه في BulkCatalogService، لا واحدًا واحدًا.
          // المعروض، وما أوقفه التجميد أو القاعدة القديمة (ليعود)؛ ما أخفاه المالك بنفسه لا يُلمس.
          product: {
            deletedAt: null, delivery: DeliveryMode.AUTO_PROVIDER, NOT: { category: { slug: { in: BULK_CATEGORIES } } },
            OR: [
              { isActive: true },
              { metadata: { path: ['autoFrozen'], not: Prisma.AnyNull } },
              { metadata: { path: ['lockedStop'], not: Prisma.AnyNull } },
            ],
          },
        },
        select: {
          id: true, providerSku: true, providerCost: true,
          product: {
            select: {
              id: true, sku: true, nameAr: true, sellPrice: true, costPrice: true, currency: true, discountPercent: true, metadata: true,
              isActive: true, prices: { where: { isActive: true }, select: { id: true, currencyCode: true, sellPrice: true } },
              // المحرّك يشتري من أرخص رابط مفعّل: سعر الروابط الأخرى يدخل في التكلفة المتّبعة
              providers: {
                where: { isActive: true, providerId: { not: provider.id }, provider: { isActive: true } },
                select: { id: true, providerId: true, providerSku: true, providerCost: true, provider: { select: { code: true } } },
              },
            },
          },
        },
        orderBy: { createdAt: 'asc' },
      });
      const codes = [...new Set(['MRU', ...links.flatMap((l) => l.product.prices.map((p) => p.currencyCode))])];
      const [rates, steps] = await Promise.all([this.setup.usdRates(codes), currencyStepsOf(this.prisma, codes)]);
      const ctx: FollowContext = { rates, steps, minMarginPercent: settings.minMarginPercent };

      // اثنان في الوقت نفسه فقط، كالتفعيل: المورّد يرفض الطلبات الكثيرة المتزامنة
      await mapLimit(links, 2, async (link) => {
        const p = link.product;
        counts.checked++;
        const product = followInput(p, Number(link.providerCost));
        const { offer } = await this.setup.quoteWithRetry(adapter, creds, link.providerSku);
        let d = watchDecision({ ...product, currency: p.currency }, offer, ctx);
        if (d.action === 'skip') {
          if (d.reason === 'error') counts.errors++;
          else counts.unavailable++;
          return;
        }
        let via: Via | null = null;
        if (offer.ok && p.providers?.length) {
          const { best: other, unknown } = await this.cheapestOther(p.providers);
          if (other && other.cost < offer.price - PRICE_EPS) {
            d = followCheapest(product, offer.price, other.cost, ctx);
            via = { code: other.code, linkId: other.linkId, cost: other.cost, ownCost: offer.price };
          }
          // رابط آخر لم يُجب جوابًا نهائيًا (مهلة، خطأ، كثرة طلبات): ربما كان هو الأرخص، والتكلفة المحفوظة
          // سعره. لا رفع (لا يُخفض بعدها) ولا إيقاف بسعر ناقص: يُترك المنتج ويُفحص في المرة التالية
          if (unknown && (d.rose || d.action === 'raise' || d.deactivate)) {
            counts.uncertain++;
            this.log.log(`price watch ${p.sku}: another supplier did not answer, skipped`);
            return;
          }
        }
        try {
          // تغيّر المنتج أثناء الفحص (عدّله المالك أو جمّده أو حذفه): لا يُكتب فوقه، يُفحص في المرة التالية
          if ((await this.apply(link.id, p, product, d, actorId, via)) === 'stale') {
            counts.stale++;
            this.log.log(`price watch ${p.sku}: changed during the run, skipped`);
            return;
          }
        } catch (e) {
          counts.errors++;
          this.log.warn(`price watch ${p.sku}: ${(e as Error).message}`);
          return;
        }
        const restored = d.reactivate && !product.locked;
        const change = (action: ChangeAction) => changes.push({
          sku: p.sku, name: p.nameAr, productId: p.id, action, from: product.lastCost, to: d.cost,
          sellUsdBefore: d.sellUsdBefore, sellUsd: d.sellUsdAfter, marginPercent: d.marginPercent, locked: product.locked,
        });
        if (d.rose) counts.rose++;
        if (restored) { counts.restored++; change('restored'); }
        if (d.action === 'raise') { counts.raised++; if (!restored) change('raised'); }
        else if (d.action === 'drop') { counts.dropped++; change('dropped'); }
        else if (d.action === 'stop') { if (d.deactivate) { counts.stopped++; change('stopped'); } }
        else if (d.action === 'resume') { counts.resumed++; change('resumed'); }
        else if (d.action === 'thin') { counts.thin++; change('thin'); }
        else if (d.action === 'locked_rose') change('locked_rose');
        else if (d.action === 'jump_stop') { counts.jumped++; change('jump_stopped'); }
        else counts.ok++;
        if (d.newProviderCost !== null) { counts.limitRaised++; change('limit_raised'); }
        await this.notifyOne(p, product, d, ctx, restored);
      });
    }

    const summary = {
      at: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      trigger,
      minMarginPercent: settings.minMarginPercent,
      ...counts,
      changes: changes.slice(0, 200),
    };
    await this.prisma.systemSetting.upsert({
      where: { key: PRICE_WATCH_LAST_KEY },
      create: { key: PRICE_WATCH_LAST_KEY, group: 'providers', value: summary as Prisma.InputJsonValue },
      update: { value: summary as Prisma.InputJsonValue },
    });
    if (changes.length) {
      await this.prisma.auditLog.create({
        data: {
          userId: actorId, action: 'providers.price_watch', entityType: 'SystemSetting', entityId: PRICE_WATCH_KEY,
          after: { trigger, ...counts, changes: changes.slice(0, 200) } as Prisma.InputJsonValue,
        },
      });
    }
    await this.notifySummaries(changes);
    this.log.log(
      `price watch: checked ${counts.checked}, raised ${counts.raised}, restored ${counts.restored}, dropped ${counts.dropped}, ` +
      `stopped ${counts.stopped}, resumed ${counts.resumed}, limit raised ${counts.limitRaised}`,
    );
    return summary;
  }

  /**
   * يكتب قرار منتج واحد في معاملة واحدة: الأسعار والتكلفة والظهور وحدّ الشراء وسجل التدقيق.
   * القرار بُني على صورة قُرئت في بداية الفحص (قبل دقائق): يُعاد قفل الصف (FOR UPDATE) وقراءته، فإن تغيّر
   * سعره أو أسعاره الثابتة أو تكلفته أو ظهوره أو تجميده أو حُذف، لا يُكتب شيء ('stale'). والبيانات (metadata)
   * تُبنى من الصف الحالي لا من الصورة القديمة.
   */
  private async apply(
    linkId: string, p: WatchedProduct, product: FollowProduct, d: FollowDecision, actorId: string | null, via: Via | null = null,
  ): Promise<'applied' | 'stale' | 'noop'> {
    const costChanged = product.lastCost === null || Math.abs(d.cost - product.lastCost) > PRICE_EPS;
    const touches = costChanged || d.action === 'raise' || d.reactivate || d.deactivate || d.newProviderCost !== null;
    if (!touches) return 'noop';
    return this.prisma.$transaction(async (tx) => {
      const [fresh] = await tx.$queryRaw<FreshRow[]>`
        SELECT "sellPrice", "costPrice", metadata, "isActive", "deletedAt" FROM products WHERE id = ${p.id}::uuid FOR UPDATE`;
      const freshPrices = fresh
        ? await tx.productPrice.findMany({ where: { productId: p.id, isActive: true }, select: { id: true, currencyCode: true, sellPrice: true } })
        : [];
      if (!fresh || !unchanged(p, product, fresh, freshPrices)) return 'stale' as const;

      const data: Prisma.ProductUpdateInput = {};
      if (costChanged) data.costPrice = d.cost;
      if (d.action === 'raise') data.sellPrice = d.sellPrice;
      const meta = metaObject(fresh.metadata);
      if (d.reactivate) {
        // يُرفع إيقاف التجميد وعلامة القاعدة القديمة ويعود البيع؛ التجميد نفسه (priceLocked) يبقى إن وُجد
        delete meta.lockedStop;
        delete meta.autoFrozen;
        data.isActive = true;
        data.metadata = meta as Prisma.InputJsonValue;
      }
      if (d.deactivate) {
        const at = new Date().toISOString();
        if (d.action === 'jump_stop') meta.priceJumpStop = { at, cost: d.cost, lastCost: product.lastCost, sellUsd: d.sellUsdBefore };
        else meta.lockedStop = { at, cost: d.cost, sellUsd: d.sellUsdBefore };
        data.isActive = false;
        data.metadata = meta as Prisma.InputJsonValue;
      }
      if (Object.keys(data).length) await tx.product.update({ where: { id: p.id }, data });
      for (const f of d.action === 'raise' ? d.fixed : []) await tx.productPrice.update({ where: { id: f.id }, data: { sellPrice: f.to } });
      if (d.newProviderCost !== null) await tx.productProvider.update({ where: { id: linkId }, data: { providerCost: d.newProviderCost } });
      if (d.action === 'raise' || d.reactivate || d.deactivate) {
        await tx.auditLog.create({
          data: {
            userId: actorId,
            action: d.action === 'jump_stop' ? 'product.price_jump_stop'
              : d.deactivate ? 'product.locked_stop' : d.action === 'raise' ? 'product.price_followed' : 'product.price_resumed',
            entityType: 'Product', entityId: p.id,
            before: { sellPrice: product.sellPrice, costPrice: product.lastCost, fixed: product.fixed, isActive: p.isActive } as Prisma.InputJsonValue,
            after: {
              sku: p.sku, linkId, cost: d.cost, sellPrice: d.sellPrice, fixed: d.fixed, factor: d.factor, reason: d.reason,
              sellUsdBefore: d.sellUsdBefore, sellUsdAfter: d.sellUsdAfter, marginPercent: d.marginPercent,
              providerCost: d.newProviderCost, isActive: data.isActive ?? p.isActive, ...(via ? { via } : {}),
            } as Prisma.InputJsonValue,
          },
        });
      }
      return 'applied' as const;
    });
  }

  /**
   * أرخص سعر حالي مؤكَّد بين روابط المنتج الأخرى: سعر المورّد الآن (LiveQuoteService، قراءة فقط) بشرط أن
   * يقبله حدّ شراء الرابط (providerCost) كما يحكم المحرّك عند الشراء (judgeQuote). حدّ الشراء سقف لا تكلفة،
   * فلا يُعدّ سعرًا وحده؛ ورابط لم يُعرف سعره أو كان فوق حدّه أو نفد لا يُحسب (يُتّبع سعر الرابط المفحوص كما كان).
   */
  private async cheapestOther(links: OtherLink[]): Promise<{ best: { code: string; linkId: string; cost: number } | null; unknown: boolean }> {
    let best: { code: string; linkId: string; cost: number } | null = null;
    // رابط لم يُعرف جوابه (غير نهائي) قد يكون الأرخص: المستدعي لا يرفع ولا يوقف بسببه
    let unknown = false;
    for (const l of links) {
      const cap = Number(l.providerCost);
      if (!(cap > 0)) continue;
      try {
        const q = await this.paced(l.providerId, () => this.quotes.quote(l));
        if (!isDefinitive(q)) { unknown = true; continue; }
        if (!q.ok || q.currency !== 'USD' || !(q.cost > 0) || judgeQuote(q, { maxUnitCost: cap }) !== 'fits') continue;
        if (!best || q.cost < best.cost) best = { code: l.provider.code, linkId: l.id, cost: q.cost };
      } catch (e) {
        unknown = true;
        this.log.warn(`price watch other link ${l.id}: ${(e as Error).message}`);
      }
    }
    return { best, unknown };
  }

  /** سؤال واحد في كل مرة لكل مورّد آخر، وبين السؤالين otherQuoteGapMs على الأقل. */
  private paced<T>(providerId: string, ask: () => Promise<T>): Promise<T> {
    const prev = this.lanes.get(providerId) ?? Promise.resolve();
    const result = prev.then(ask);
    const gap = this.otherQuoteGapMs;
    const done = result.then(() => undefined, () => undefined)
      .then(() => (gap > 0 ? new Promise<void>((r) => setTimeout(r, gap)) : undefined));
    this.lanes.set(providerId, done);
    return result;
  }

  /** تنبيهات منتج واحد (مكرّرها في اليوم نفسه يحدّث الرسالة نفسها). ما يُجمع في ملخّص لا يُرسل هنا. */
  private async notifyOne(p: WatchedProduct, product: FollowProduct, d: FollowDecision, ctx: FollowContext, restored: boolean) {
    const common = { link: `/products/${p.id}`, entityType: 'Product', entityId: p.id };
    const data = {
      sku: p.sku, from: product.lastCost, to: d.cost, sellUsdBefore: d.sellUsdBefore, sellUsd: d.sellUsdAfter, marginPercent: d.marginPercent,
    } as Prisma.InputJsonValue;
    if (d.action === 'raise' && !restored) {
      const mru = mruBeforeAfter(product, d, ctx.rates);
      const why =
        d.reason === 'margin'
          ? `ربح ${p.nameAr} صار تحت الهامش الذي حدّدته له`
          : d.reason === 'fx'
          ? `انخفض سعر بيع ${p.nameAr} بالدولار بسبب سعر الصرف (سعر المورّد لم يتغيّر: ${usd(d.cost)})`
          : d.reason === 'unknown_cost'
            ? `سعر المورّد لـ ${p.nameAr} (${usd(d.cost)}) لا يترك ربحًا كافيًا`
            : `ارتفع سعر المورّد لـ ${p.nameAr}`;
      await this.staff.notify({
        ...common, data,
        type: 'supplier.price_raised',
        priority: 'NORMAL',
        title: `رُفع سعر بيع ${p.nameAr}`,
        body:
          `${why} فرُفع سعر البيع من ${usd(product.sellPrice)} إلى ${usd(d.sellPrice)}` +
          (mru ? ` (الأوقية: ${mru.from} ← ${mru.to})` : '') +
          '. عدّله من صفحة المنتج إن أردت.',
        dedupeKey: `supplier.price_raised:${p.id}:${day()}`,
      });
    } else if (d.action === 'jump_stop') {
      await this.staff.notify({
        ...common, data,
        type: 'supplier.price_jump',
        priority: 'URGENT',
        title: `توقف بيع ${p.nameAr}: سعر المورّد قفز أكثر من ${BIG_JUMP} أضعاف`,
        body:
          `صار سعر المورّد ${usd(d.cost)}` + (product.lastCost !== null ? ` بدل ${usd(product.lastCost)}` : '') +
          ` وسعر بيعك ${usd(d.sellUsdBefore)}. قفزة كهذه تعني غالبًا أن العرض نفسه تغيّر، فلم يُرفع السعر آليًا وأُوقف البيع. ` +
          'راجع العرض عند المورّد ثم عدّل السعر وأظهر المنتج من صفحته.',
        dedupeKey: `supplier.price_jump:${p.id}`,
      });
    } else if (d.action === 'stop' && d.deactivate) {
      await this.staff.notify({
        ...common, data,
        type: 'supplier.locked_stop',
        priority: 'URGENT',
        title: `توقف بيع ${p.nameAr}: سعر الشراء بلغ سعر البيع المجمّد`,
        body:
          `سعر المورّد الآن ${usd(d.cost)} وأقل سعر بيع مجمّد ${usd(d.sellUsdBefore)}. أُوقف البيع حتى لا تبيع بخسارة. ` +
          'يعود وحده حين ينزل سعر المورّد، أو ارفع سعر البيع أو فكّ التجميد من صفحة المنتج.',
        dedupeKey: `supplier.locked_stop:${p.id}`,
      });
    } else if (d.action === 'resume') {
      await this.staff.resolve(`supplier.locked_stop:${p.id}`);
      await this.staff.notify({
        ...common, data,
        type: 'supplier.locked_resume',
        priority: 'NORMAL',
        title: `عاد بيع ${p.nameAr}`,
        body: `نزل سعر المورّد إلى ${usd(d.cost)} تحت سعر بيعك المجمّد ${usd(d.sellUsdBefore)} (ربح ${d.marginPercent}%)، فعاد المنتج للبيع.`,
        dedupeKey: `supplier.locked_resume:${p.id}:${day()}`,
      });
    } else if (d.action === 'thin' && (d.rose || d.dropped || product.lastCost === null)) {
      await this.staff.notify({
        ...common, data,
        type: 'supplier.locked_thin',
        priority: 'NORMAL',
        title: `ربح ${p.nameAr} صار ضعيفًا (السعر مجمّد)`,
        body: `سعر المورّد ${usd(d.cost)} وسعر بيعك المجمّد ${usd(d.sellUsdBefore)}: ربحك ${d.marginPercent}% تحت الحد ${ctx.minMarginPercent}%. البيع مستمر، ولن يتوقف إلا إن بلغ سعر الشراء سعر البيع.`,
        dedupeKey: `supplier.locked_thin:${p.id}:${day()}`,
      });
    } else if (d.action === 'locked_rose' || (d.action === 'drop' && product.locked)) {
      const up = d.action === 'locked_rose';
      await this.staff.notify({
        ...common, data,
        type: up ? 'supplier.price_rose' : 'supplier.price_dropped',
        priority: 'NORMAL',
        title: `${up ? 'ارتفع' : 'انخفض'} سعر المورّد: ${p.nameAr} (السعر مجمّد)`,
        body:
          `صار ${usd(d.cost)} بدل ${usd(product.lastCost ?? d.cost)}. سعر بيعك المجمّد ${usd(d.sellUsdBefore)} لم يتغيّر، ` +
          `وربحك الآن ${d.marginPercent}%.`,
        dedupeKey: `supplier.${up ? 'price_rose' : 'price_dropped'}:${p.id}:${day()}`,
      });
    }
    if (d.reactivate && !product.locked) await this.staff.resolve(`supplier.product_frozen:${p.id}`);
  }

  /** رسالة واحدة لكل نوع جماعي في التشغيل: انخفاضات الأسعار، والمنتجات المعادة من القاعدة القديمة. */
  private async notifySummaries(changes: Change[]) {
    const examples = (rows: Change[]) => rows.slice(0, EXAMPLES).map((c) => `${c.name} (${usd(c.from ?? c.to)} ← ${usd(c.to)})`).join('، ');
    const drops = changes.filter((c) => c.action === 'dropped' && !c.locked);
    if (drops.length) {
      await this.staff.notify({
        type: 'supplier.price_dropped',
        priority: 'NORMAL',
        title: `انخفض سعر المورّد لـ ${drops.length} منتج`,
        body: `لم تُخفَّض أسعار بيعك، فربحك فيها زاد. منها: ${examples(drops)}. خفّضها من صفحة المنتج إن أردت.`,
        link: '/suppliers',
        dedupeKey: `supplier.price_dropped:${day()}`,
        data: { count: drops.length, skus: drops.slice(0, 50).map((c) => c.sku) },
      });
    }
    const restored = changes.filter((c) => c.action === 'restored');
    if (restored.length) {
      await this.staff.notify({
        type: 'supplier.price_rule_migrated',
        priority: 'NORMAL',
        title: `أُعيد ${restored.length} منتج كانت مخفية بسبب ارتفاع السعر`,
        body:
          'بالقاعدة الجديدة لا يُخفى منتج لأن سعره ارتفع: رُفع سعر بيعها ليبقى الربح، وعادت ظاهرة للزبائن. ' +
          `منها: ${examples(restored)}. لتثبيت سعر منتج استعمل «تجميد سعر البيع» في صفحته.`,
        link: '/products',
        dedupeKey: `supplier.price_rule_migrated:${day()}`,
        data: { count: restored.length, skus: restored.slice(0, 50).map((c) => c.sku) },
      });
      await this.prisma.auditLog.create({
        data: {
          action: 'providers.price_follow.migrate', entityType: 'SystemSetting', entityId: PRICE_WATCH_KEY,
          after: { restored: restored.length, changes: restored.slice(0, 200) } as Prisma.InputJsonValue,
        },
      });
    }
  }
}

type FreshRow = { sellPrice: Prisma.Decimal; costPrice: Prisma.Decimal | null; metadata: Prisma.JsonValue; isActive: boolean; deletedAt: Date | null };

/** الصف الحالي كما قُرئ في بداية الفحص؟ (السعر والأسعار الثابتة والتكلفة والظهور والتجميد وعلامات الإيقاف) */
function unchanged(
  p: WatchedProduct, product: FollowProduct, fresh: FreshRow,
  prices: Array<{ id: string; currencyCode: string; sellPrice: Prisma.Decimal }>,
): boolean {
  if (fresh.deletedAt || fresh.isActive !== p.isActive) return false;
  if (Number(fresh.sellPrice) !== product.sellPrice) return false;
  if ((fresh.costPrice === null ? null : Number(fresh.costPrice)) !== product.lastCost) return false;
  if (!!priceLockOf(fresh.metadata) !== product.locked) return false;
  if (hasMetaKey(fresh.metadata, 'lockedStop') !== product.lockedStop || hasMetaKey(fresh.metadata, 'autoFrozen') !== product.oldFreeze) return false;
  if (prices.length !== product.fixed.length) return false;
  const before = new Map(product.fixed.map((f) => [f.id, f.sellPrice]));
  return prices.every((f) => before.get(f.id) === Number(f.sellPrice));
}

function metaObject(metadata: Prisma.JsonValue): Record<string, Prisma.JsonValue> {
  return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? { ...(metadata as Record<string, Prisma.JsonValue>) } : {};
}

/** مدخل القاعدة من صف المنتج. */
function followInput(p: WatchedProduct, providerCost: number): FollowProduct {
  return {
    sellPrice: Number(p.sellPrice),
    discountPercent: p.discountPercent,
    fixed: p.prices.map((f) => ({ id: f.id, currencyCode: f.currencyCode, sellPrice: Number(f.sellPrice) })),
    lastCost: p.costPrice !== null ? Number(p.costPrice) : null,
    providerCost,
    locked: !!priceLockOf(p.metadata),
    lockedStop: hasMetaKey(p.metadata, 'lockedStop'),
    oldFreeze: hasMetaKey(p.metadata, 'autoFrozen'),
    // هامش حدّده المالك لهذا المنتج يحكم الرفع؛ بدونه قاعدة الربح المعتادة كما هي
    marginPercent: marginOf(p.metadata),
  };
}
