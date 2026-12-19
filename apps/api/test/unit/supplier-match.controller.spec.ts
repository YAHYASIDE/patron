import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { SupplierMatchController } from '../../src/modules/providers/supplier-match.controller';
import { ApplyMatchesDto, MATCH_APPLY_MAX } from '../../src/modules/providers/dto/supplier-match.dto';
import { PERMISSIONS_KEY } from '../../src/common/decorators/require-permissions.decorator';

const ID = '00000000-0000-4000-8000-000000000001';

describe('SupplierMatchController', () => {
  it('reading needs providers.read; linking needs providers.write and catalog.write', () => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, SupplierMatchController.prototype.suggestions)).toEqual(['providers.read']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, SupplierMatchController.prototype.apply)).toEqual(['providers.write', 'catalog.write']);
  });

  it('passes the supplier, the pairs and the actor to the service', async () => {
    const matches = { suggestions: jest.fn().mockResolvedValue({ items: [] }), apply: jest.fn().mockResolvedValue({ linked: 0, skipped: [] }) };
    const c = new SupplierMatchController(matches as any);
    await c.suggestions(ID);
    await c.apply(ID, { items: [{ productId: ID, providerSku: 'x' }] }, 'owner');
    expect(matches.suggestions).toHaveBeenCalledWith(ID);
    expect(matches.apply).toHaveBeenCalledWith(ID, [{ productId: ID, providerSku: 'x' }], 'owner');
  });
});

describe('ApplyMatchesDto', () => {
  const errors = (body: unknown) => validateSync(plainToInstance(ApplyMatchesDto, body), { whitelist: true, forbidNonWhitelisted: true });

  it('accepts up to 200 pairs with a product id and an offer id', () => {
    expect(errors({ items: [{ productId: ID, providerSku: 'topups:pubg_mobile_auto:60_uc' }] })).toHaveLength(0);
    expect(errors({ items: Array.from({ length: MATCH_APPLY_MAX }, () => ({ productId: ID, providerSku: 'x' })) })).toHaveLength(0);
  });

  it('refuses an empty list, more than 200, a bad product id, an empty offer id or extra fields', () => {
    expect(errors({ items: [] }).length).toBeGreaterThan(0);
    expect(errors({ items: Array.from({ length: MATCH_APPLY_MAX + 1 }, () => ({ productId: ID, providerSku: 'x' })) }).length).toBeGreaterThan(0);
    expect(errors({ items: [{ productId: 'nope', providerSku: 'x' }] }).length).toBeGreaterThan(0);
    expect(errors({ items: [{ productId: ID, providerSku: '' }] }).length).toBeGreaterThan(0);
    expect(errors({ items: [{ productId: ID, providerSku: 'x', providerCost: 1 }] }).length).toBeGreaterThan(0);
  });
});
