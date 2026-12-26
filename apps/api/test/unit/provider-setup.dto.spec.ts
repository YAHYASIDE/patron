import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ConnectProviderDto, LinkProductDto, SECRET_REQUIRED_MESSAGE } from '../../src/modules/providers/dto/provider-setup.dto';

/** الـValidationPipe العام يعمل بـwhitelist + forbidNonWhitelisted. */
const check = (plain: object) =>
  validate(plainToInstance(ConnectProviderDto, plain), { whitelist: true, forbidNonWhitelisted: true });
const props = async (plain: object) => (await check(plain)).map((e) => e.property);

describe('ConnectProviderDto: ربط Reloadly', () => {
  it('Reloadly يقبل المعرّف والسري ووضع التجربة', async () => {
    expect(await props({ code: 'reloadly', apiKey: 'client-id-123', apiSecret: 'client-secret-456', sandbox: true })).toEqual([]);
  });

  it('Reloadly بلا مفتاح سري أو بسري قصير: خطأ عربي واضح', async () => {
    for (const body of [{ code: 'reloadly', apiKey: 'client-id-123' }, { code: 'reloadly', apiKey: 'client-id-123', apiSecret: 'short' }]) {
      const errs = await check(body);
      expect(errs.map((e) => e.property)).toEqual(['apiSecret']);
      expect(Object.values(errs[0].constraints ?? {})).toContain(SECRET_REQUIRED_MESSAGE);
    }
  });

  it('GamesDrop لا يحتاج سريًا، ووضع التجربة يجب أن يكون منطقيًا', async () => {
    expect(await props({ code: 'gamesdrop', apiKey: 'shop-token-123', countryCode: 'MR' })).toEqual([]);
    expect(await props({ code: 'reloadly', apiKey: 'client-id-123', apiSecret: 'client-secret-456', sandbox: 'yes' })).toEqual(['sandbox']);
    expect(await props({ code: 'other', apiKey: 'client-id-123' })).toEqual(['code']);
  });
});

describe('ConnectProviderDto: ربط Bulk Epin', () => {
  it('يقبل مفتاحًا واحدًا بلا سري', async () => {
    expect(await props({ code: 'bulkepin', apiKey: 'x'.repeat(16), dailyLimit: 20, lowBalanceAlert: 10 })).toEqual([]);
  });

  it('يرفض مفتاحًا قصيرًا', async () => {
    expect(await props({ code: 'bulkepin', apiKey: 'short' })).toEqual(['apiKey']);
  });
});

describe('FazerCards في اللوحة', () => {
  it('يُربط بمفتاح واحد بلا سر', async () => {
    expect(await props({ code: 'fazercards', apiKey: 'fc_live_key_123', dailyLimit: 20 })).toEqual([]);
  });

  it('معرّف عرضه (النوع:الفئة:العرض) يتسع حتى 200 حرف', async () => {
    const link = (providerSku: string) =>
      validate(plainToInstance(LinkProductDto, { productId: '6f1c1d2e-3b4a-4c5d-8e6f-7a8b9c0d1e2f', providerSku, providerCost: 1 }), { whitelist: true, forbidNonWhitelisted: true });
    expect(await link(`gc:${'c'.repeat(90)}:${'o'.repeat(90)}`)).toEqual([]);
    expect((await link('x'.repeat(201))).map((e) => e.property)).toEqual(['providerSku']);
  });
});
