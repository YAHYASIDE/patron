import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import request from 'supertest';
import { randomUUID } from 'crypto';

import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/common/prisma/prisma.service';

/**
 * سعر الجملة للمندوبين عبر الخادم كاملًا: POST /agent/prices لا يصل إليه إلا مندوب (agents.self)،
 * فجلسة زبون تُرفض بـ 403 ولا تحمل أي سعر أو تكلفة، وبلا جلسة 401.
 */
describe('Agent wholesale prices (e2e)', () => {
  let app: INestApplication;
  let token: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ThrottlerStorage)
      .useValue({ increment: () => Promise.resolve({ totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }) })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    // دور الزبون والعملة من البذرة (كما في auth.e2e): قاعدة الاختبار مُرحَّلة بلا بذرة
    const prisma = app.get(PrismaService);
    await prisma.role.upsert({ where: { name: 'customer' }, update: {}, create: { name: 'customer', isSystem: true } });
    await prisma.currency.upsert({
      where: { code: 'USD' }, update: {},
      create: { code: 'USD', nameAr: 'د', nameEn: 'USD', symbol: '$', isBase: true },
    });
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());
  const body = () => ({ productIds: [randomUUID()], currency: 'USD' });

  it('registers a plain customer', async () => {
    const res = await http()
      .post('/auth/register')
      .send({ email: `wholesale-${Date.now()}@test.local`, password: 'CorrectHorse1', fullName: 'Plain Customer' })
      .expect(201);
    token = res.body.accessToken;
    expect(token).toBeDefined();
  });

  it('refuses /agent/prices to a customer session with 403 and no price data', async () => {
    const res = await http().post('/agent/prices').set('authorization', `Bearer ${token}`).send(body()).expect(403);
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/wholesale"|retail"|cost/i);
  });

  it('refuses /agent/prices without a session', async () => {
    await http().post('/agent/prices').send(body()).expect(401);
  });
});
