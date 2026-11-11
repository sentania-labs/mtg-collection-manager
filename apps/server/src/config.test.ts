import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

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
      trustProxy: undefined,
    });
  });

  it('reads TRUST_PROXY as true, false, or unset', () => {
    expect(loadConfig({ ...valid, TRUST_PROXY: 'true' }).trustProxy).toBe(true);
    expect(loadConfig({ ...valid, TRUST_PROXY: 'false' }).trustProxy).toBe(false);
    expect(loadConfig({ ...valid, TRUST_PROXY: '' }).trustProxy).toBeUndefined();
  });

  it('rejects a TRUST_PROXY that is not true or false, without echoing it', () => {
    expect(() => loadConfig({ ...valid, TRUST_PROXY: 'yes-please' })).toThrow(
      /TRUST_PROXY must be true or false/,
    );
    expect(() => loadConfig({ ...valid, TRUST_PROXY: 'yes-please' })).not.toThrow(/yes-please/);
  });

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
