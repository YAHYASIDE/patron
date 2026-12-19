import { LegacyCodeRedactionService, plainCodesIn, REDACT_KEY } from '../../src/modules/providers/legacy-code-redaction.service';

describe('LegacyCodeRedactionService', () => {
  describe('plainCodesIn', () => {
    it('finds FoxReload pin/serial and the older FazerCards codes list, trimmed', () => {
      expect(plainCodesIn({ pin: ' PIN-1 ', serial: 'SER-1', order_id: 'f-1' })).toEqual([
        { resultType: 'code', value: 'PIN-1' },
        { resultType: 'serial', value: 'SER-1' },
      ]);
      expect(plainCodesIn({ codes: ['A', { code: 'B', serial: 'S' }, { pin: 'C' }, '  '] })).toEqual([
        { resultType: 'code', value: 'A' },
        { resultType: 'code', value: 'B' },
        { resultType: 'serial', value: 'S' },
        { resultType: 'code', value: 'C' },
      ]);
    });

    it('ignores replies without codes', () => {
      for (const body of [null, undefined, 'x', [], { order_id: '1' }, { pin: '' }, { codes: 'not-a-list' }]) {
        expect(plainCodesIn(body)).toEqual([]);
      }
    });
  });

  describe('a batch', () => {
    let prisma: any;
    let tx: any;
    let service: LegacyCodeRedactionService;
    const crypto = { encrypt: jest.fn((v: string) => `enc(${v})`), decrypt: jest.fn((v: string) => v.replace(/^enc\((.*)\)$/, '$1')) };

    beforeEach(() => {
      tx = {
        providerCall: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: 'c1', orderItemId: 'i1', providerId: 'fox', responseBody: { order_id: 'f-1', pin: 'DELIVERED-PIN', serial: 'LOST-SERIAL' },
          }),
        },
        orderResult: { findMany: jest.fn().mockResolvedValue([{ valueEnc: 'enc(DELIVERED-PIN)' }, { valueEnc: 'broken' }]) },
        supplierHeldResult: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
        $executeRaw: jest.fn().mockResolvedValue(1),
      };
      prisma = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: 'c1', orderItemId: 'i1', providerId: 'fox' }]),
        $transaction: jest.fn((cb: any) => cb(tx)),
        systemSetting: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn().mockResolvedValue({}) },
      };
      crypto.decrypt.mockImplementation((v: string) => {
        if (v === 'broken') throw new Error('bad');
        return v.replace(/^enc\((.*)\)$/, '$1');
      });
      service = new LegacyCodeRedactionService(prisma, crypto as any);
    });

    it('keeps every code not already delivered as an encrypted held result, then strips the plain text', async () => {
      expect(await service.batch()).toEqual({ rows: 1, held: 1 });

      const held = tx.supplierHeldResult.createMany.mock.calls[0][0];
      expect(held).toEqual({
        skipDuplicates: true,
        data: [expect.objectContaining({ orderItemId: 'i1', providerId: 'fox', providerRef: 'f-1', reason: 'legacy_log', resultType: 'serial', valueEnc: 'enc(LOST-SERIAL)' })],
      });
      // النسخ قبل الحذف، في المعاملة نفسها
      expect(tx.supplierHeldResult.createMany.mock.invocationCallOrder[0]).toBeLessThan(tx.$executeRaw.mock.invocationCallOrder[0]);
      expect(tx.$executeRaw.mock.calls[0].join(' ')).toContain(`"responseBody" - 'pin' - 'serial' - 'codes'`);
    });

    it('only strips when every code was already delivered', async () => {
      tx.providerCall.findUniqueOrThrow.mockResolvedValue({ id: 'c1', orderItemId: 'i1', providerId: 'fox', responseBody: { pin: 'DELIVERED-PIN' } });
      expect(await service.batch()).toEqual({ rows: 1, held: 0 });
      expect(tx.supplierHeldResult.createMany).not.toHaveBeenCalled();
      expect(tx.$executeRaw).toHaveBeenCalled();
    });

    it('runs once: stops when the marker exists, records it when done', async () => {
      prisma.systemSetting.findUnique.mockResolvedValueOnce({ key: REDACT_KEY });
      expect(await service.runOnce()).toBeNull();
      expect(prisma.$queryRaw).not.toHaveBeenCalled();

      expect(await service.runOnce()).toEqual({ rows: 1, held: 1 });
      expect(prisma.systemSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: REDACT_KEY } }));
    });

    it('does not start under tests', () => {
      const spy = jest.spyOn(global, 'setTimeout');
      service.onApplicationBootstrap();
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    });
  });
});
