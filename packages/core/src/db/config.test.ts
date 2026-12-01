import { describe, expect, it } from 'vitest';
import { databaseUrl, dbSource, pgConfig } from './config';

// Fake values only: shapes match what `neon env pull` writes.
const neon = {
  DATABASE_URL: 'postgresql://owner:fakepw@ep-x-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require',
  DATABASE_URL_UNPOOLED: 'postgresql://owner:fakepw@ep-x.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require',
};
const local = {
  GATEWAY_DB_URL: 'postgres://o:p@127.0.0.1:5432/gateway',
  TEST_GATEWAY_DB_URL: 'postgres://o:p@127.0.0.1:5432/gateway_test',
  LANDING_DB_URL: 'postgres://o:p@127.0.0.1:5433/landing',
  PRODUCT_A_DB_URL: 'postgres://o:p@127.0.0.1:5434/product_a',
};

describe('dbSource', () => {
  it('defaults to neon when a Neon URL is present, else local', () => {
    expect(dbSource({ ...local, ...neon })).toBe('neon');
    expect(dbSource(local)).toBe('local');
  });
  it('can be forced, and rejects unknown values', () => {
    expect(dbSource({ ...local, ...neon, IGW_DB_SOURCE: 'local' })).toBe('local');
    expect(() => dbSource({ IGW_DB_SOURCE: 'prod' })).toThrow(/must be "neon" or "local"/);
  });
});

describe('databaseUrl (neon)', () => {
  it('derives each database on the branch, direct host for direct, pooler host for pooled', () => {
    const direct = new URL(databaseUrl('gateway_test', 'direct', neon));
    expect(direct.hostname).toBe('ep-x.c-5.ap-southeast-1.aws.neon.tech');
    expect(direct.pathname).toBe('/gateway_test');
    const pooled = new URL(databaseUrl('gateway', 'pooled', neon));
    expect(pooled.hostname).toBe('ep-x-pooler.c-5.ap-southeast-1.aws.neon.tech');
    expect(pooled.pathname).toBe('/gateway');
  });
  it('keeps credentials and TLS parameters', () => {
    const u = new URL(databaseUrl('landing', 'direct', neon));
    expect(u.username).toBe('owner');
    expect(u.password).toBe('fakepw');
    expect(u.searchParams.get('sslmode')).toBe('require');
  });
  it('never falls back from direct to pooled (migrations must not go through PgBouncer)', () => {
    expect(() => databaseUrl('gateway', 'direct', { DATABASE_URL: neon.DATABASE_URL })).toThrow(/DATABASE_URL_UNPOOLED/);
  });
});

describe('databaseUrl (local)', () => {
  it('uses the explicit per-database variable', () => {
    expect(databaseUrl('product_a', 'direct', local)).toBe(local.PRODUCT_A_DB_URL);
    expect(() => databaseUrl('landing', 'direct', { IGW_DB_SOURCE: 'local' })).toThrow(/LANDING_DB_URL/);
  });
});

describe('pgConfig', () => {
  it('pins sslmode to verify-full so TLS checks cannot weaken with a pg upgrade', () => {
    for (const mode of ['require', 'prefer', 'verify-ca']) {
      const c = pgConfig(`postgresql://u:p@h/db?sslmode=${mode}`);
      expect(new URL(c.connectionString!).searchParams.get('sslmode')).toBe('verify-full');
    }
  });
  it('turns channel_binding=require into enableChannelBinding (pg ignores the URL parameter)', () => {
    const c = pgConfig(neon.DATABASE_URL_UNPOOLED);
    expect(c.enableChannelBinding).toBe(true);
    expect(new URL(c.connectionString!).searchParams.has('channel_binding')).toBe(false);
  });
  it('leaves a local URL without TLS untouched', () => {
    const c = pgConfig(local.GATEWAY_DB_URL);
    expect(c.connectionString).toBe(local.GATEWAY_DB_URL);
    expect(c.enableChannelBinding).toBe(false);
  });
});
