import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { ProviderRegistry } from './provider-registry.service';
import { SupplierQuote } from './adapters/provider-adapter.interface';
import { PurchaseGuard, QuoteVerdict, isDefinitive, judgeQuote, rankByLiveCost } from './live-quote';

/** ربط منتج بمورّد كما يعيده ProviderRegistry.candidatesFor (مع رمز المورّد). */
export interface QuotableLink {
  providerId: string;
  providerSku: string;
  providerCost: Prisma.Decimal.Value;
  priority?: number;
  provider: { code: string };
}

/** سطر المقارنة كما يُحفظ مع طلب الشراء في provider_calls ويظهر في اللوحة. */
export interface ComparedQuote {
  providerId: string;
  code: string;
  cost?: number;
  reason?: string;
  verdict: QuoteVerdict;
}

/** مدة صلاحية سعر معروف أو جواب نهائي في الذاكرة: يحمي الخادم الصغير وحدود طلبات المورّد. */
export const QUOTE_TTL_MS = 60_000;
/** جواب لا يثبت شيئًا (مهلة أو خطأ) يُعاد السؤال عنه أسرع. */
export const QUOTE_ERROR_TTL_MS = 15_000;
/** أقصى انتظار لسعر مورّد واحد: الطلب لا ينتظر مورّدًا بطيئًا. */
export const QUOTE_TIMEOUT_MS = 5_000;
/** أسئلة متزامنة بحد أقصى لكل مقارنة. */
const QUOTE_CONCURRENCY = 4;
/** حدّ حجم الذاكرة المؤقتة (الأقدم يُحذف أولًا). */
const MAX_ENTRIES = 2_000;

/** خيارات السؤال: الكمية المطلوبة (للمورّد الذي يفحص مخزونه)، وأقصى عمر مقبول لجواب محفوظ. */
export interface QuoteOptions {
  quantity?: number;
  maxAgeMs?: number;
}

interface CacheEntry {
  at: number;
  ttl: number;
  value: Promise<SupplierQuote>;
}

/**
 * أسعار المورّدين الآن، للمقارنة فقط: لا تشتري شيئًا أبدًا. لكل (مورّد، رمز عرض) جواب محفوظ في
 * الذاكرة دقيقة واحدة، وأسئلة متزامنة عن العرض نفسه تنتظر السؤال نفسه. كل سؤال بمهلة قصيرة،
 * وأي خطأ يعود `error` ولا يُرمى، فلا تتعطل المقارنة ولا الطلب بسبب مورّد.
 *
 * المورّد ذو السعر الثابت (بلا تسعير لحظي) سعره هو التكلفة المتفق عليها (providerCost).
 */
@Injectable()
export class LiveQuoteService {
  private readonly logger = new Logger(LiveQuoteService.name);
  private readonly cache = new Map<string, CacheEntry>();

  constructor(private registry: ProviderRegistry) {}

  /** الساعة؛ تُستبدل في الاختبارات. */
  protected now() {
    return Date.now();
  }

  async quote(link: QuotableLink, opts: QuoteOptions = {}): Promise<SupplierQuote> {
    let adapter;
    try {
      adapter = this.registry.getAdapter(link.provider.code);
    } catch {
      return { ok: false, reason: 'unsupported' };
    }
    if (!adapter.quote) {
      if (adapter.quotesLivePrice) return { ok: false, reason: 'unsupported' };
      const agreed = Number(link.providerCost);
      return Number.isFinite(agreed) && agreed > 0 ? { ok: true, cost: agreed, currency: 'USD' } : { ok: false, reason: 'unsupported' };
    }

    const quantity = opts.quantity && Number.isInteger(opts.quantity) && opts.quantity > 1 ? opts.quantity : 1;
    const key = `${link.providerId}|${link.providerSku}|${quantity}`;
    const now = this.now();
    const hit = this.cache.get(key);
    if (hit && now - hit.at < Math.min(hit.ttl, opts.maxAgeMs ?? Number.POSITIVE_INFINITY)) return hit.value;

    const entry: CacheEntry = { at: now, ttl: Number.POSITIVE_INFINITY, value: this.ask(link, quantity) };
    this.cache.delete(key);
    this.cache.set(key, entry);
    while (this.cache.size > MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    const result = await entry.value;
    entry.at = this.now();
    entry.ttl = isDefinitive(result) ? QUOTE_TTL_MS : QUOTE_ERROR_TTL_MS;
    return result;
  }

  /** أسعار عدة روابط، بالتوازي بحد أقصى QUOTE_CONCURRENCY، بترتيب الروابط نفسه. */
  async quoteMany(links: QuotableLink[], opts: QuoteOptions = {}): Promise<SupplierQuote[]> {
    const out: SupplierQuote[] = new Array(links.length);
    let next = 0;
    const worker = async () => {
      while (next < links.length) {
        const i = next++;
        out[i] = await this.quote(links[i], opts);
      }
    };
    await Promise.all(Array.from({ length: Math.min(QUOTE_CONCURRENCY, links.length) }, worker));
    return out;
  }

  /**
   * يرتّب مرشّحي الشراء بسعرهم الآن (الأرخص أولًا ضمن الحدّين) ويعيد المقارنة لتُحفظ مع الشراء.
   * إن لم يُعرف سعر مناسب لأحد يبقى الترتيب الأصلي.
   */
  async rank<T extends QuotableLink>(links: T[], guardFor: (link: T) => PurchaseGuard, quantity = 1) {
    const quotes = await this.quoteMany(links, { quantity });
    const entries = links.map((link, i) => ({ link, quote: quotes[i], verdict: judgeQuote(quotes[i], guardFor(link)) }));
    const { ordered, ranked } = rankByLiveCost(entries);
    return { ordered, ranked, compared: entries.map((e) => describe(e.link, e.quote, e.verdict)) };
  }

  /** يُنسى كل ما في الذاكرة (للاختبارات ولزر «تحديث» مستقبلًا). */
  clear() {
    this.cache.clear();
  }

  private async ask(link: QuotableLink, quantity: number): Promise<SupplierQuote> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const { adapter, creds } = await this.registry.credentialsFor(link.providerId);
      if (!adapter.quote) return { ok: false, reason: 'unsupported' };
      const limited = { ...creds, timeoutMs: Math.min(creds.timeoutMs || QUOTE_TIMEOUT_MS, QUOTE_TIMEOUT_MS) };
      // حارس ثانٍ إن تجاهل المحوّل المهلة (عدة طلبات متتالية مثل رمز الدخول ثم السعر)
      const deadline = new Promise<SupplierQuote>((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, reason: 'timeout' }), QUOTE_TIMEOUT_MS + 500);
        timer.unref?.();
      });
      return await Promise.race([adapter.quote(link.providerSku, limited, quantity), deadline]);
    } catch (err) {
      this.logger.warn(`quote ${link.provider.code}/${link.providerSku} failed: ${(err as Error)?.message ?? err}`);
      return { ok: false, reason: 'error' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

export function describe(link: QuotableLink, quote: SupplierQuote, verdict: QuoteVerdict): ComparedQuote {
  return {
    providerId: link.providerId,
    code: link.provider.code,
    ...(quote.ok ? { cost: quote.cost } : { reason: quote.reason }),
    verdict,
  };
}
