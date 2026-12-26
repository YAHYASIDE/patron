import nock from 'nock';
import { FazerCardsAdapter } from '../../src/modules/providers/adapters/fazercards.adapter';
import { FoxReloadAdapter } from '../../src/modules/providers/adapters/foxreload.adapter';
import { ProviderCredentials } from '../../src/modules/providers/adapters/provider-adapter.interface';

const BASE = 'https://provider.test';
const creds: ProviderCredentials = { baseUrl: BASE, apiKey: 'k', apiSecret: 's', timeoutMs: 500 };
const req = {
  idempotencyKey: 'idem-1', providerSku: 'SKU_A', quantity: 1, inputs: { player_id: '12345678' }, reference: 'item-1',
};

describe('Provider adapters under failure', () => {
  afterEach(() => nock.cleanAll());

  describe('FazerCards', () => {
    const adapter = new FazerCardsAdapter();
    // المحوّل يكلّم العنوان الموثّق دائمًا، لا baseUrl المخزَّن
    const FZ = 'https://api.fzr.cards';
    const fzReq = { ...req, providerSku: 'gc:gc_steam_1:card_10usd', maxUnitCost: 11 };
    const offers = () =>
      nock(FZ).get('/api/v2/giftcards/cards').query({ category_id: 'gc_steam_1' })
        .reply(200, { ok: true, offers: [{ card_id: 'card_10usd', name: '$10', price_usd: '10.5', stock: 5, min_order_quantity: 1, max_order_quantity: 10 }] });

    it('maps a completed order to DELIVERED with its codes', async () => {
      offers();
      nock(FZ).post('/api/v2/giftcards/order').reply(200, { ok: true, order: { id: 'ord-1', kind: 'gift_card', status: 'completed', cards: ['CODE-1'] } });

      const result = await adapter.fulfil(fzReq, creds);
      expect(result).toMatchObject({ status: 'DELIVERED', results: [{ resultType: 'code', value: 'CODE-1' }] });
    });

    it('treats a 500 as an unconfirmed order (pending), not a failover: the supplier may have bought', async () => {
      offers();
      nock(FZ).post('/api/v2/giftcards/order').reply(500, { ok: false, error: 'boom' });
      expect(await adapter.fulfil(fzReq, creds)).toMatchObject({ status: 'PENDING', providerRef: expect.stringMatching(/^unconfirmed:idem-1~t\d+$/) });
    });

    it('treats a rate limit on the order as a failure where nothing was bought', async () => {
      offers();
      nock(FZ).post('/api/v2/giftcards/order').reply(429, { ok: false, error: 'slow down' });
      expect(await adapter.fulfil(fzReq, creds)).toMatchObject({ status: 'FAILED', errorCode: 'http_429', retryable: true });
    });

    it('times out rather than holding a worker slot forever, and leaves the order unconfirmed', async () => {
      offers();
      nock(FZ).post('/api/v2/giftcards/order').delay(2000).reply(200, {});
      expect(await adapter.fulfil(fzReq, creds)).toMatchObject({ status: 'PENDING', providerRef: expect.stringMatching(/^unconfirmed:idem-1~t\d+$/) });
    });

    it('survives a socket hang-up (unconfirmed: it may have been received)', async () => {
      offers();
      nock(FZ).post('/api/v2/giftcards/order').replyWithError({ code: 'ECONNRESET' });
      expect((await adapter.fulfil(fzReq, creds)).status).toBe('PENDING');
    });

    it('does not choke on a malformed body (unconfirmed, never DELIVERED)', async () => {
      offers();
      nock(FZ).post('/api/v2/giftcards/order').reply(200, 'not json at all');
      expect(await adapter.fulfil(fzReq, creds)).toMatchObject({ status: 'PENDING', providerRef: expect.stringMatching(/^unconfirmed:idem-1~t\d+$/) });
    });

    it('sends our idempotency key in the Idempotency-Key header so a retry is not a second purchase', async () => {
      let key: string | undefined;
      offers();
      nock(FZ).post('/api/v2/giftcards/order').reply(function () {
        key = this.req.headers['idempotency-key'] as string;
        return [200, { ok: true, order: { id: 'ord-2', status: 'processing' } }];
      });
      await adapter.fulfil(fzReq, creds);
      expect(key).toBe('idem-1');
    });
  });

  describe('FoxReload', () => {
    const adapter = new FoxReloadAdapter();

    it('maps status_code 1 to DELIVERED', async () => {
      nock(BASE).post('/transactions').reply(200, { txn_id: 'tx1', status_code: 1, pin: 'PIN-1' });

      const result = await adapter.fulfil(req, creds);
      expect(result.status).toBe('DELIVERED');
    });

    it('maps status_code 2 to PENDING so the engine polls rather than retries', async () => {
      nock(BASE).post('/transactions').reply(200, { txn_id: 'tx1', status_code: 2 });

      const result = await adapter.fulfil(req, creds);
      expect(result.status).toBe('PENDING');
    });

    it('marks status_code 3 retryable and other codes permanent', async () => {
      nock(BASE).post('/transactions').reply(200, { txn_id: 'tx1', status_code: 3 });
      expect(await adapter.fulfil(req, creds)).toMatchObject({ retryable: true });

      nock(BASE).post('/transactions').reply(200, { txn_id: 'tx1', status_code: 9 });
      expect(await adapter.fulfil(req, creds)).toMatchObject({ retryable: false });
    });

    it('signs the request body', async () => {
      let headers: any;
      nock(BASE).post('/transactions').reply(function () {
        headers = this.req.headers;
        return [200, { txn_id: 'tx1', status_code: 1, pin: 'P' }];
      });

      await adapter.fulfil(req, creds);
      expect(headers['x-signature']).toBeDefined();
    });
  });
});
