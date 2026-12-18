import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';

/**
 * Data retention.
 *
 * Noise tables grow without bound: published outbox events, login attempts,
 * notifications, store events, verification and refresh tokens, idempotency
 * records. At a million orders these dominate the database — and more
 * importantly, they slow down the queries that share their indexes.
 *
 * لا يُنظَّف هنا ما هو سجل عمليات: سجل التدقيق (audit_logs) وسجلات الشراء من المزوّدين
 * (provider_calls) تُحفظ للأبد، ومثلها السجلات المالية والإيصالات.
 *
 * Deletes are chunked. A single `DELETE FROM login_attempts WHERE createdAt <
 * ...` matching two million rows takes an ACCESS EXCLUSIVE-adjacent lock long
 * enough to stall writes, and generates a WAL spike that can fill the disk.
 */
@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name);

  /**
   * Days to keep. Financial records are excluded — those are kept forever.
   * وكذلك العمليات: سجل التدقيق (audit_logs) وسجلات الشراء من المزوّدين (provider_calls)
   * تُحفظ للأبد بقرار المالك، فلا مهمة تنظيف لهما. يُنظَّف هنا الضجيج وحده.
   */
  private static readonly POLICY = {
    outboxPublished: 7,
    loginAttempts: 30,
    notifications: 90,
    verificationTokens: 7,
    refreshTokensRevoked: 30,
    storeEvents: 90,      // searches, views, suggestions and errors the owner reviews
    idempotencyRecords: 1,
  } as const;

  private static readonly CHUNK = 5_000;

  constructor(private prisma: PrismaService) {}

  async runAll() {
    const results: Record<string, number> = {};
    for (const [name, fn] of Object.entries(this.tasks())) {
      try {
        results[name] = await fn();
      } catch (err) {
        this.logger.error(`Retention task "${name}" failed: ${(err as Error).message}`);
        results[name] = -1;
      }
    }
    this.logger.log(`Retention complete: ${JSON.stringify(results)}`);
    return results;
  }

  private tasks() {
    return {
      // DEAD events are never pruned: they represent work that was committed
      // and never done, and someone has to look at them.
      outbox: () => this.pruneOutbox(RetentionService.POLICY.outboxPublished),

      loginAttempts: () =>
        this.chunkedDeleteRaw('login_attempts', 'createdAt', RetentionService.POLICY.loginAttempts),

      notifications: () =>
        this.chunkedDeleteRaw('notifications', 'createdAt', RetentionService.POLICY.notifications),

      storeEvents: () =>
        this.chunkedDeleteRaw('store_events', 'createdAt', RetentionService.POLICY.storeEvents),

      verificationTokens: () =>
        this.chunkedDeleteRaw('verification_tokens', 'expiresAt', RetentionService.POLICY.verificationTokens),

      refreshTokens: () =>
        this.chunkedDeleteRaw('refresh_tokens', 'expiresAt', RetentionService.POLICY.refreshTokensRevoked),

      idempotency: () =>
        this.chunkedDeleteRaw('idempotency_records', 'expiresAt', RetentionService.POLICY.idempotencyRecords),
    };
  }

  /**
   * Delete in bounded chunks using a CTE, yielding between batches so the
   * sweeper never becomes the reason writes are slow.
   */
  private async chunkedDeleteRaw(table: string, column: string, days: number): Promise<number> {
    const cutoff = new Date(Date.now() - days * 864e5);
    let deleted = 0;

    for (;;) {
      const rows = await this.prisma.$executeRawUnsafe(
        `
        WITH doomed AS (
          SELECT ctid FROM "${table}"
          WHERE "${column}" < $1
          LIMIT ${RetentionService.CHUNK}
        )
        DELETE FROM "${table}" t USING doomed d WHERE t.ctid = d.ctid
        `,
        cutoff,
      );
      deleted += rows;
      if (rows < RetentionService.CHUNK) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    return deleted;
  }

  private async pruneOutbox(days: number): Promise<number> {
    const cutoff = new Date(Date.now() - days * 864e5);
    let deleted = 0;

    for (;;) {
      const batch = await this.prisma.outboxEvent.findMany({
        where: { status: 'PUBLISHED', publishedAt: { lt: cutoff } },
        select: { id: true },
        take: RetentionService.CHUNK,
      });
      if (batch.length === 0) break;

      const { count } = await this.prisma.outboxEvent.deleteMany({
        where: { id: { in: batch.map((e) => e.id) } },
      });
      deleted += count;
      if (batch.length < RetentionService.CHUNK) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    return deleted;
  }

  /**
   * Table sizes, so growth is observed rather than discovered when the disk
   * fills at 2am.
   */
  tableSizes() {
    return this.prisma.$queryRaw<Array<{ table: string; rows: bigint; bytes: bigint; size: string }>>`
      SELECT c.relname AS table,
             c.reltuples::bigint AS rows,
             pg_total_relation_size(c.oid)::bigint AS bytes,
             pg_size_pretty(pg_total_relation_size(c.oid)) AS size
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      ORDER BY pg_total_relation_size(c.oid) DESC
      LIMIT 25
    `;
  }
}
