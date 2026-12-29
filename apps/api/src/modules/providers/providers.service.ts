import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { ProviderRegistry } from './provider-registry.service';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import { BALANCE_MAX_AGE_MS, BALANCE_STRICT_CODES } from './supplier-balance';

@Injectable()
export class ProvidersService {
  private readonly logger = new Logger(ProvidersService.name);

  constructor(
    private prisma: PrismaService,
    private registry: ProviderRegistry,
    private crypto: CryptoService,
    private staff: StaffNotificationsService,
  ) {}

  /** Credentials are never returned, in any form, to any role. */
  findAll() {
    return this.prisma.provider.findMany({
      orderBy: { priority: 'asc' },
      select: {
        id: true, code: true, name: true, baseUrl: true, isActive: true, priority: true,
        balance: true, isHealthy: true, lastHealthCheckAt: true, timeoutMs: true, maxRetries: true,
        _count: { select: { products: true } },
      },
    });
  }

  async rotateKey(id: string, apiKey: string, apiSecret: string | undefined, actorId: string) {
    await this.prisma.provider.update({
      where: { id },
      data: {
        apiKeyEnc: this.crypto.encrypt(apiKey),
        apiSecretEnc: apiSecret ? this.crypto.encrypt(apiSecret) : undefined,
      },
    });
    await this.prisma.auditLog.create({
      data: { userId: actorId, action: 'providers.rotate_key', entityType: 'Provider', entityId: id },
    });
    return { message: 'Credentials rotated' };
  }

  /**
   * رصيد مورّد صارم (Bulk Epin، FazerCards، Reloadly) لم يُقرأ منذ أكثر من 30 دقيقة وله روابط مفعّلة: منتجاته تختفي من
   * البيع (supplier-balance.ts)، فيُنبَّه المالك مرة (مفتاح ثابت لكل مورّد) حتى يُقرأ الرصيد من جديد فيُغلق التنبيه.
   */
  private async staleBalanceNotice(
    provider: { id: string; code: string; name: string; balanceAt?: Date | null },
    balanceRead: boolean,
  ) {
    if (!BALANCE_STRICT_CODES.has(provider.code)) return;
    const dedupeKey = `provider.balance_stale:${provider.id}`;
    if (balanceRead) {
      await this.staff.resolve(dedupeKey);
      return;
    }
    const at = provider.balanceAt ?? null;
    if (at && Date.now() - at.getTime() <= BALANCE_MAX_AGE_MS) return;
    const links = await this.prisma.productProvider.count({ where: { providerId: provider.id, isActive: true } });
    if (!links) return;
    await this.staff.notify({
      type: 'provider.balance_stale',
      priority: 'HIGH',
      title: `تعذّرت قراءة رصيد ${provider.name}: منتجاته غير متوفرة الآن`,
      body: `لم يُقرأ رصيد ${provider.name} منذ أكثر من 30 دقيقة، فكل منتج لا يبيعه إلا هذا المورّد (${links} رابطًا مفعّلًا) يظهر «غير متوفّر حاليًا» للزبائن. تحقّق من الربط والمفتاح من صفحة المورّد؛ يعود البيع وحده حين يُقرأ الرصيد ويكفي.`,
      link: `/suppliers/${provider.id}`,
      dedupeKey,
      entityType: 'Provider',
      entityId: provider.id,
    });
  }

  /** Probe every provider; drives isHealthy, which gates the failover list. */
  async runHealthChecks() {
    const providers = await this.prisma.provider.findMany({ where: { isActive: true } });
    const results: Array<{ code: string; healthy: boolean }> = [];

    for (const provider of providers) {
      let healthy = false;
      let balanceRead = false;
      try {
        const { adapter, creds } = await this.registry.credentialsFor(provider.id);
        healthy = await adapter.healthCheck(creds);

        if (healthy) {
          const balance = await adapter.getBalance(creds).catch(() => null);
          if (balance) {
            // لقطة الرصيد بعملته ووقت قراءته: يقرؤها توفّر المنتج وحارس الشراء (supplier-balance.ts)
            await this.prisma.provider.update({
              where: { id: provider.id },
              data: {
                balance: balance.balance,
                balanceCurrency: String(balance.currency ?? '').toUpperCase().slice(0, 3) || null,
                balanceAt: new Date(),
              },
            });
            balanceRead = true;
            const dedupeKey = `provider.low_balance:${provider.id}`;
            if (provider.lowBalanceAlert && balance.balance < Number(provider.lowBalanceAlert)) {
              this.logger.warn(`Provider ${provider.code} balance is low: ${balance.balance}`);
              await this.staff.notify({
                type: 'provider.low_balance',
                priority: 'HIGH',
                title: `رصيدك عند ${provider.name} منخفض`,
                body: `الرصيد ${balance.balance} ${balance.currency}. اشحن الحساب حتى لا يتوقف التسليم التلقائي.`,
                link: '/suppliers',
                dedupeKey,
                entityType: 'Provider',
                entityId: provider.id,
              });
            } else {
              await this.staff.resolve(dedupeKey);
            }
          }
        }
      } catch (err) {
        this.logger.error(`Health check failed for ${provider.code}: ${(err as Error).message}`);
      }

      await this.prisma.provider.update({
        where: { id: provider.id },
        data: { isHealthy: healthy, lastHealthCheckAt: new Date() },
      });
      await this.staleBalanceNotice(provider, balanceRead).catch((e: Error) => this.logger.warn(`stale balance notice for ${provider.code}: ${e.message}`));
      results.push({ code: provider.code, healthy });
    }
    return results;
  }
}
