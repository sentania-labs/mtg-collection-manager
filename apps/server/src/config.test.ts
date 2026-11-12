import { describe, expect, it } from 'vitest';
import { ConfigError, DEFAULT_IMAGE_CACHE_DIR, loadConfig } from './config.js';

const valid = {
  DATABASE_URL: 'postgres://arcana@db.example/arcana',
  APP_SECRET: 'x'.repeat(32),
};

describe('loadConfig', () => {
  it('reads the required variables', () => {
    expect(loadConfig(valid)).toEqual({
      databaseUrl: valid.DATABASE_URL,
      appSecret: valid.APP_SECRET,
      adminUsername: undefined,
      adminPassword: undefined,
      trustedProxyHops: undefined,
      imageCacheDir: DEFAULT_IMAGE_CACHE_DIR,
    });
  });

  it('reads IMAGE_CACHE_DIR, which must be an absolute path', () => {
    expect(
      loadConfig({ ...valid, IMAGE_CACHE_DIR: '/var/cache/arcana/images' }).imageCacheDir,
    ).toBe('/var/cache/arcana/images');
    expect(loadConfig({ ...valid, IMAGE_CACHE_DIR: '' }).imageCacheDir).toBe(
      DEFAULT_IMAGE_CACHE_DIR,
    );
    expect(() => loadConfig({ ...valid, IMAGE_CACHE_DIR: 'images' })).toThrow(
      /IMAGE_CACHE_DIR must be an absolute path/,
    );
  });

  it('reads TRUSTED_PROXY_HOPS as a number of hops, or unset', () => {
    expect(loadConfig({ ...valid, TRUSTED_PROXY_HOPS: '0' }).trustedProxyHops).toBe(0);
    expect(loadConfig({ ...valid, TRUSTED_PROXY_HOPS: '1' }).trustedProxyHops).toBe(1);
    expect(loadConfig({ ...valid, TRUSTED_PROXY_HOPS: '10' }).trustedProxyHops).toBe(10);
    expect(loadConfig({ ...valid, TRUSTED_PROXY_HOPS: '' }).trustedProxyHops).toBeUndefined();
  });

  it.each(['true', '11', '-1', '1.5', 'yes-please'])(
    'rejects TRUSTED_PROXY_HOPS=%s, without echoing it',
    (value) => {
      let message = '';
      try {
        loadConfig({ ...valid, TRUSTED_PROXY_HOPS: value });
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        message = (error as Error).message;
      }
      expect(message).toContain('TRUSTED_PROXY_HOPS must be a whole number from 0 to 10');
      expect(message).not.toContain(value);
    },
  );

  it('treats empty administrator variables as unset', () => {
    const config = loadConfig({ ...valid, ADMIN_USERNAME: '', ADMIN_PASSWORD: '' });
    expect(config.adminUsername).toBeUndefined();
    expect(config.adminPassword).toBeUndefined();
  });

  it('names every missing variable', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL is required; APP_SECRET is required/);
  });

  it('rejects a short secret without echoing it', () => {
    const secret = 'short-secret-value';
    let message = '';
    try {
      loadConfig({ ...valid, APP_SECRET: secret });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      message = (error as Error).message;
    }
    expect(message).toContain('APP_SECRET must be at least 32 characters');
    expect(message).not.toContain(secret);
  });

  it('rejects a database URL for another kind of database', () => {
    expect(() => loadConfig({ ...valid, DATABASE_URL: 'mysql://db/arcana' })).toThrow(
      /DATABASE_URL must be a postgres/,
    );
  });
});
