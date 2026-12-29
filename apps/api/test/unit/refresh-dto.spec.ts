import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { REFRESH_TOKEN_MAX, RefreshDto } from '../../src/modules/auth/dto/auth.dto';

async function fields(body: Record<string, unknown>) {
  const result = await validate(plainToInstance(RefreshDto, body), { whitelist: true, forbidNonWhitelisted: true });
  return result.map((e) => e.property);
}

/** رمز التجديد: نص محدود الطول، فلا يُرسل نص ضخم يُحسب له SHA-256 ويُبحث عنه. */
describe('RefreshDto', () => {
  it('accepts a token as we issue it (64 base64url chars)', async () => {
    expect(await fields({ refreshToken: 'A'.repeat(64) })).toEqual([]);
    expect(await fields({ refreshToken: 'A'.repeat(REFRESH_TOKEN_MAX) })).toEqual([]);
  });

  it('refuses an empty, an oversized or a non-string token', async () => {
    expect(REFRESH_TOKEN_MAX).toBe(256);
    expect(await fields({ refreshToken: '' })).toEqual(['refreshToken']);
    expect(await fields({ refreshToken: 'A'.repeat(REFRESH_TOKEN_MAX + 1) })).toEqual(['refreshToken']);
    expect(await fields({ refreshToken: 'A'.repeat(100_000) })).toEqual(['refreshToken']);
    expect(await fields({ refreshToken: 42 })).toEqual(['refreshToken']);
  });
});
