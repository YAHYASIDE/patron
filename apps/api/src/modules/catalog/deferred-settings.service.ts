import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import {
  DEFERRED_KEY, DeferredLoad, DeferredRefusal, DeferredSettings, admits, loadDeferredSettings, openDeferredLoad, readDeferred,
  resetDeferredGate,
} from './deferred';

/** مدة حفظ الإعداد في الذاكرة: كل عرض سعر وكل شراء يسأل عنه. */
const CACHE_MS = 10_000;

/** إعداد التسليم المؤجَّل وحدوده (catalog/deferred.ts)، مع سجل تدقيق لكل تعديل من المالك. */
@Injectable()
export class DeferredSettingsService {
  private cache: { value: DeferredSettings; until: number } | null = null;

  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
  ) {}

  async settings(): Promise<DeferredSettings> {
    if (this.cache && this.cache.until > Date.now()) return this.cache.value;
    const value = await loadDeferredSettings(this.prisma);
    this.cache = { value, until: Date.now() + CACHE_MS };
    return value;
  }

  async setSettings(input: Partial<DeferredSettings>, actorId: string): Promise<DeferredSettings> {
    let next = readDeferred(input);
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.systemSetting.findUnique({ where: { key: DEFERRED_KEY } });
      const before = readDeferred(row?.value);
      // ما لم يُرسل يبقى كما كان
      next = readDeferred({ ...before, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) });
      const value = { ...next } as unknown as Prisma.InputJsonValue;
      await tx.systemSetting.upsert({
        where: { key: DEFERRED_KEY },
        create: { key: DEFERRED_KEY, group: 'orders', value, description: 'التسليم المؤجَّل: التفعيل والمهلة وحدود البنود المفتوحة' },
        update: { value },
      });
      await this.audit.record(tx, { actorId, action: 'orders.deferred_settings', entityType: 'SystemSetting', entityId: DEFERRED_KEY, before, after: next });
    });
    this.cache = { value: next, until: Date.now() + CACHE_MS };
    resetDeferredGate();
    return next;
  }

  /** المفتوح الآن (بلا ذاكرة: يُستعمل عند قبول طلب جديد). */
  load(): Promise<DeferredLoad> {
    return openDeferredLoad(this.prisma);
  }

  /** هل تُقبل هذه البنود المؤجَّلة الجديدة الآن؟ null = نعم. */
  async admit(add: DeferredLoad): Promise<DeferredRefusal | null> {
    const settings = await this.settings();
    if (!settings.enabled) return 'disabled';
    return admits(settings, await this.load(), add);
  }
}
