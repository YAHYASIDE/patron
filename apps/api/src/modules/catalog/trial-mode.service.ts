import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { OWNER_HIDDEN, readTrial, TRIAL_FLAGS, TRIAL_KEY, UNAVAILABLE_FLAGS } from './trial-mode';

/** مدة حفظ قيمة الإعداد في الذاكرة: كل صفحة متجر وكل سلة تسأل عنه. */
const CACHE_MS = 10_000;

/**
 * إعداد «وضع التجربة» (store.trial_show_all): قراءته مع ذاكرة قصيرة، وحفظه من لوحة الإدارة مع سجل تدقيق،
 * وعدّ ما يفتحه الآن. من يحتاج أن يعمل عند تشغيل الوضع (إضافة ما لم يُستورد بعد) يسجّل نفسه بـ onEnabled.
 */
@Injectable()
export class TrialModeService {
  private readonly log = new Logger(TrialModeService.name);
  private cache: { value: boolean; until: number } | null = null;
  private listeners: Array<() => void> = [];

  constructor(private prisma: PrismaService) {}

  async enabled(): Promise<boolean> {
    if (this.cache && this.cache.until > Date.now()) return this.cache.value;
    const row = await this.prisma.systemSetting.findUnique({ where: { key: TRIAL_KEY } });
    const value = readTrial(row?.value).enabled;
    this.cache = { value, until: Date.now() + CACHE_MS };
    return value;
  }

  /** عمل يبدأ في الخلفية كلما شُغّل الوضع (ولا ينتظره طلب المالك). */
  onEnabled(fn: () => void) {
    this.listeners.push(fn);
  }

  /** الإعداد وعدد ما يفتحه الآن، لكل علامة، وكم منها يظهر «غير متوفّر حاليًا». */
  async state() {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: TRIAL_KEY } });
    const flags = [...TRIAL_FLAGS];
    const [byFlag, totals] = await Promise.all([
      this.prisma.$queryRaw<Array<{ flag: string; count: number }>>`
        SELECT k AS flag, count(*)::int AS count
        FROM products p CROSS JOIN unnest(${flags}::text[]) AS k
        WHERE p."deletedAt" IS NULL AND p."isActive" = false AND COALESCE(p.metadata, '{}'::jsonb) ? k
          AND NOT (COALESCE(p.metadata, '{}'::jsonb) ? ${OWNER_HIDDEN})
        GROUP BY k`,
      this.prisma.$queryRaw<Array<{ opened: number; unavailable: number; ownerHidden: number }>>`
        SELECT
          count(*) FILTER (WHERE COALESCE(p.metadata, '{}'::jsonb) ?| ${flags}::text[]
            AND NOT (COALESCE(p.metadata, '{}'::jsonb) ? ${OWNER_HIDDEN}))::int AS opened,
          count(*) FILTER (WHERE COALESCE(p.metadata, '{}'::jsonb) ?| ${flags}::text[]
            AND NOT (COALESCE(p.metadata, '{}'::jsonb) ? ${OWNER_HIDDEN})
            AND COALESCE(p.metadata, '{}'::jsonb) ?| ${[...UNAVAILABLE_FLAGS]}::text[])::int AS unavailable,
          count(*) FILTER (WHERE NOT (COALESCE(p.metadata, '{}'::jsonb) ?| ${flags}::text[])
            OR COALESCE(p.metadata, '{}'::jsonb) ? ${OWNER_HIDDEN})::int AS "ownerHidden"
        FROM products p
        WHERE p."deletedAt" IS NULL AND p."isActive" = false`,
    ]);
    const t = totals[0] ?? { opened: 0, unavailable: 0, ownerHidden: 0 };
    return {
      ...readTrial(row?.value),
      /** مخفية آليًا يُظهرها الوضع (وهو مفعّل) أو سيُظهرها (إن شُغّل). */
      opened: t.opened,
      /** منها تظهر «غير متوفّرة حاليًا» (نفدت أو بلغ سعر شرائها سعر البيع). */
      unavailable: t.unavailable,
      /** مخفية بيد المالك (أو بلا علامة آلية): لا يمسّها الوضع. */
      ownerHidden: t.ownerHidden,
      byFlag: Object.fromEntries(byFlag.map((r) => [r.flag, r.count])),
    };
  }

  async set(enabled: boolean, actorId: string) {
    const before = readTrial((await this.prisma.systemSetting.findUnique({ where: { key: TRIAL_KEY } }))?.value);
    const value = { enabled, at: new Date().toISOString(), by: actorId } as Prisma.InputJsonValue;
    await this.prisma.$transaction([
      this.prisma.systemSetting.upsert({
        where: { key: TRIAL_KEY },
        create: { key: TRIAL_KEY, group: 'store', value, description: 'وضع التجربة: إظهار كل منتجات الموردين (يُطفأ قبل الطرح)' },
        update: { value },
      }),
      this.prisma.auditLog.create({
        data: {
          userId: actorId, action: enabled ? 'store.trial_on' : 'store.trial_off', entityType: 'SystemSetting', entityId: TRIAL_KEY,
          before: { enabled: before.enabled }, after: { enabled },
        },
      }),
    ]);
    this.cache = { value: enabled, until: Date.now() + CACHE_MS };
    if (enabled && !before.enabled) {
      for (const fn of this.listeners) {
        try {
          fn();
        } catch (e) {
          this.log.warn(`trial mode listener failed: ${(e as Error).message}`);
        }
      }
    }
    return this.state();
  }
}
