import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import request from 'supertest';
import { randomUUID } from 'crypto';
import { hash } from '@node-rs/argon2';
import { mkdtempSync } from 'fs';
import { rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';
import { ProviderRegistry } from '../../src/modules/providers/provider-registry.service';

/**
 * تصدير أسعار الشراء عبر HTTP: الزبون يُرفض (403) في كل المسارات، والمجهول 401؛ المالك يبدأ التصدير
 * ويتابع حالته وينزّل الملف. لا طلب إلى أي مورّد هنا: المفاتيح «تتعذّر» فيُسجَّل كل مورّد فاشلًا أو مُتخطّى.
 */
describe('Supplier purchase-price export permissions (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;
  let owner: string;
  const dir = mkdtempSync(join(tmpdir(), 'price-export-e2e-'));

  beforeAll(async () => {
    process.env.PRICE_EXPORT_DIR = dir;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ThrottlerStorage)
      .useValue({ increment: () => Promise.resolve({ totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }) })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    prisma = app.get(PrismaService);
    // إعادة التشغيل محليًا على القاعدة نفسها تبدأ من لا شيء
    await prisma.systemSetting.deleteMany({ where: { key: 'supplier.price_export' } });
    await prisma.currency.upsert({
      where: { code: 'USD' }, update: {},
      create: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true },
    });
    await prisma.role.upsert({ where: { name: 'customer' }, update: {}, create: { name: 'customer', isSystem: true } });
    const phone = `+2223${String(Date.now() + 77).slice(-7)}`;
    const res = await http().post('/auth/phone/start').send({ phone, fullName: 'زبون التصدير' }).expect(200);
    token = res.body.accessToken;

    const email = `owner-export-${Date.now()}@shop.test`;
    const password = randomUUID();
    const role = await prisma.role.upsert({ where: { name: 'super_admin' }, update: {}, create: { name: 'super_admin', isSystem: true } });
    await prisma.user.create({
      data: { email, fullName: 'المالك', passwordHash: await hash(password), roles: { create: { roleId: role.id } } },
    });
    owner = (await http().post('/auth/login').send({ email, password }).expect(200)).body.accessToken;
    // مورّدو الاختبارات الأخرى في القاعدة نفسها: لا اتصال بهم من هنا
    jest.spyOn(app.get(ProviderRegistry), 'credentialsFor').mockRejectedValue(new Error('no supplier access in this test'));
  });

  afterAll(async () => {
    await app.close();
    delete process.env.PRICE_EXPORT_DIR;
    await rm(dir, { recursive: true, force: true });
  });

  const http = () => request(app.getHttpServer());

  it.each([
    ['get', '/admin/providers/price-export'],
    ['post', '/admin/providers/price-export'],
    ['get', '/admin/providers/price-export/file'],
  ] as const)('refuses a customer on %s %s', async (method, path) => {
    await http()[method](path).set('authorization', `Bearer ${token}`).expect(403);
    await http()[method](path).expect(401);
  });

  it('started nothing for the refused calls', async () => {
    const row = await prisma.systemSetting.findUnique({ where: { key: 'supplier.price_export' } });
    expect(row).toBeNull();
    await http().get('/admin/providers/price-export/file').set('authorization', `Bearer ${owner}`).expect(404);
  });

  it('lets the owner start the export, follow it and download the CSV', async () => {
    const since = new Date();
    const started = await http().post('/admin/providers/price-export').set('authorization', `Bearer ${owner}`).expect(202);
    expect(started.body).toMatchObject({ started: true, status: { state: 'running' } });

    let status: { state: string; suppliers: Record<string, { state: string }> } | null = null;
    for (let i = 0; i < 50; i++) {
      status = (await http().get('/admin/providers/price-export').set('authorization', `Bearer ${owner}`).expect(200)).body;
      if (status?.state !== 'running') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(status?.state).toBe('done');
    // بلا مفاتيح حقيقية: المورّد الحي يفشل أو يُتخطّى، والقديم (سعر محفوظ بلا اتصال) قد يكتمل؛ لا شيء يبقى معلّقًا
    for (const s of Object.values(status!.suppliers)) expect(['done', 'failed', 'skipped']).toContain(s.state);

    const file = await http().get('/admin/providers/price-export/file?plain=1').set('authorization', `Bearer ${owner}`)
      .buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks).toString('utf8')));
      })
      .expect(200);
    expect(file.headers['content-disposition']).toMatch(/^attachment; filename="supplier-prices-\d{8}T\d{6}Z\.csv"$/);
    expect(String(file.body).startsWith('\uFEFFالمورد,')).toBe(true);

    const audit = await prisma.auditLog.findMany({ where: { action: { startsWith: 'providers.price_export.' }, createdAt: { gte: since } }, select: { action: true } });
    expect(audit.map((a) => a.action).sort()).toEqual(['providers.price_export.download', 'providers.price_export.start']);
  });
});
