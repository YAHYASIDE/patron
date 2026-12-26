import { DEFAULT_POOL_SIZE, DEFAULT_POOL_TIMEOUT, withPoolDefaults } from '../../src/common/prisma/prisma.service';

describe('withPoolDefaults', () => {
  const base = 'postgresql://u:p%40ss@db.local:5432/patron';

  it('adds the default pool size and timeout when the URL has none', () => {
    const q = new URL(withPoolDefaults(base, {})!).searchParams;
    expect(q.get('connection_limit')).toBe(String(DEFAULT_POOL_SIZE));
    expect(q.get('pool_timeout')).toBe(String(DEFAULT_POOL_TIMEOUT));
  });

  it('keeps the credentials, host and existing parameters', () => {
    const out = new URL(withPoolDefaults(`${base}?schema=public`, {})!);
    expect(out.username).toBe('u');
    expect(out.password).toBe('p%40ss');
    expect(out.host).toBe('db.local:5432');
    expect(out.searchParams.get('schema')).toBe('public');
  });

  it('lets the URL win, then DB_POOL_SIZE / DB_POOL_TIMEOUT', () => {
    const fromUrl = new URL(withPoolDefaults(`${base}?connection_limit=4&pool_timeout=7`, { DB_POOL_SIZE: '15' })!).searchParams;
    expect(fromUrl.get('connection_limit')).toBe('4');
    expect(fromUrl.get('pool_timeout')).toBe('7');
    const fromEnv = new URL(withPoolDefaults(base, { DB_POOL_SIZE: '15', DB_POOL_TIMEOUT: '30' })!).searchParams;
    expect(fromEnv.get('connection_limit')).toBe('15');
    expect(fromEnv.get('pool_timeout')).toBe('30');
  });

  it('leaves a missing or non-Postgres URL alone', () => {
    expect(withPoolDefaults(undefined, {})).toBeUndefined();
    expect(withPoolDefaults('file:./dev.db', {})).toBe('file:./dev.db');
  });
});
