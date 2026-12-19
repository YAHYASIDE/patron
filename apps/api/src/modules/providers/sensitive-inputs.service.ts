import { Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '../../common/prisma/prisma.service';
import { PURGED_VALUE, SENSITIVE_TTL_DAYS } from './sensitive-inputs';

/**
 * محو القيم الحساسة (بيانات دخول الزبون) من order_inputs وquote_item_inputs بعد انتهاء حاجتها: البند سُلّم أو أُلغي
 * أو استُرجع، أو الطلب فشل نهائيًا أو أُلغي أو استُرجع، أو مضت 7 أيام. يُستدعى فور التسليم (المحرّك) وكل 5 دقائق
 * (مهمة الصيانة). لا يمسّ القيم غير الحساسة.
 */
@Injectable()
export class SensitiveInputsService {
  private readonly log = new Logger(SensitiveInputsService.name);

  constructor(private prisma: PrismaService) {}

  /** بند واحد (بعد تسليمه). لا يرمي. */
  async purgeItem(orderItemId: string) {
    try {
      return await this.prisma.$executeRaw`
        UPDATE order_inputs SET value = ${PURGED_VALUE}
        WHERE "orderItemId" = ${orderItemId}::uuid AND "isSensitive" = true AND value <> ${PURGED_VALUE}`;
    } catch (e) {
      this.log.warn(`sensitive inputs of ${orderItemId} not purged now: ${(e as Error).message}`);
      return 0;
    }
  }

  /** كل ما انتهت حاجته. يعيد عدد القيم الممحوة. */
  async purge() {
    const orders = await this.prisma.$executeRaw`
      UPDATE order_inputs oi SET value = ${PURGED_VALUE}
      FROM order_items it JOIN orders o ON o.id = it."orderId"
      WHERE oi."orderItemId" = it.id AND oi."isSensitive" = true AND oi.value <> ${PURGED_VALUE}
        AND (it.status IN ('DELIVERED', 'REFUNDED', 'CANCELLED')
          OR o.status IN ('FAILED', 'REFUNDED', 'CANCELLED')
          OR oi."createdAt" < now() - make_interval(days => ${SENSITIVE_TTL_DAYS}::int))
        -- طلب ما زال مفتوحًا عند المورّد: يحتاج المسوّي البيانات ليمحوها من ردوده، فتبقى حتى مهلتها القصوى
        AND (oi."createdAt" < now() - make_interval(days => ${SENSITIVE_TTL_DAYS}::int)
          OR NOT EXISTS (SELECT 1 FROM provider_calls pc WHERE pc."orderItemId" = it.id AND pc."openOrder" = true))`;
    // عرض السعر نُسخ إلى الطلب أو انتهى: لا حاجة لنسخته
    const quotes = await this.prisma.$executeRaw`
      UPDATE quote_item_inputs qi SET value = ${PURGED_VALUE}
      FROM quote_items q JOIN checkout_quotes c ON c.id = q."quoteId"
      WHERE qi."quoteItemId" = q.id AND qi."isSensitive" = true AND qi.value <> ${PURGED_VALUE}
        AND (c.status <> 'ACTIVE' OR c."expiresAt" < now() OR c."createdAt" < now() - make_interval(days => ${SENSITIVE_TTL_DAYS}::int))`;
    if (orders || quotes) this.log.log(`sensitive inputs purged ${JSON.stringify({ orders, quotes })}`);
    return { orders, quotes };
  }
}
