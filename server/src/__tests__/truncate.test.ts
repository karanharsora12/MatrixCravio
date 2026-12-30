import { describe, it, expect, vi, afterEach } from 'vitest';
import { parseCliArgs, truncateDatabase } from '../database/truncate.js';

function createMockClient(tables: string[], failOnTruncate = false) {
  const queries: string[] = [];
  const connect = vi.fn(async () => {});
  const end = vi.fn(async () => {});
  const query = vi.fn(async (sql: string) => {
    queries.push(sql);
    if (sql.includes('FROM pg_tables')) {
      return { rows: tables.map((tablename) => ({ tablename })) };
    }
    if (failOnTruncate && sql.startsWith('TRUNCATE TABLE')) {
      throw new Error('Simulated truncate failure');
    }
    return { rows: [] };
  });

  return { client: { connect, query, end }, queries, connect, end };
}

describe('truncateDatabase', () => {
  const originalEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
    vi.restoreAllMocks();
  });

  it('truncates all discovered public tables with RESTART IDENTITY CASCADE inside a transaction', async () => {
    const mock = createMockClient(['users', 'orders', '__drizzle_migrations']);

    const result = await truncateDatabase({
      client: mock.client as any,
    });

    expect(result).toEqual({
      truncatedTables: ['users', 'orders'],
      dryRun: false,
    });
    expect(mock.connect).toHaveBeenCalledTimes(1);
    expect(mock.end).toHaveBeenCalledTimes(1);
    expect(mock.queries).toEqual([
      expect.stringContaining('FROM pg_tables'),
      'BEGIN',
      'TRUNCATE TABLE "users", "orders" RESTART IDENTITY CASCADE;',
      'COMMIT',
    ]);
  });

  it('supports dry-run without truncating data', async () => {
    const mock = createMockClient(['users', 'orders']);

    const result = await truncateDatabase({
      dryRun: true,
      client: mock.client as any,
    });

    expect(result).toEqual({
      truncatedTables: ['users', 'orders'],
      dryRun: true,
    });
    expect(mock.queries).toHaveLength(1);
    expect(mock.end).toHaveBeenCalledTimes(1);
  });

  it('excludes user-specified tables and handles empty table lists', async () => {
    const mock = createMockClient(['users']);

    const result = await truncateDatabase({
      exclude: ['users'],
      client: mock.client as any,
    });

    expect(result).toEqual({ truncatedTables: [], dryRun: false });
    expect(mock.queries).toHaveLength(1);
    expect(mock.end).toHaveBeenCalledTimes(1);
  });

  it('blocks execution in production without force unless dryRun is set', async () => {
    process.env.NODE_ENV = 'production';
    const mock = createMockClient(['users']);

    await expect(
      truncateDatabase({ client: mock.client as any })
    ).rejects.toThrow(/NODE_ENV=production/);
    expect(mock.connect).not.toHaveBeenCalled();

    const forced = await truncateDatabase({
      force: true,
      client: mock.client as any,
    });
    expect(forced.truncatedTables).toEqual(['users']);
  });

  it('rolls back transaction and still closes client when TRUNCATE fails', async () => {
    const mock = createMockClient(['users'], true);

    await expect(
      truncateDatabase({ client: mock.client as any })
    ).rejects.toThrow('Simulated truncate failure');

    expect(mock.queries).toContain('BEGIN');
    expect(mock.queries).toContain('ROLLBACK');
    expect(mock.queries).not.toContain('COMMIT');
    expect(mock.end).toHaveBeenCalledTimes(1);
  });

  it('parses CLI flags for force, dry-run, and exclude', () => {
    expect(parseCliArgs(['--force', '--dry-run', '--exclude=users,orders'])).toEqual({
      force: true,
      dryRun: true,
      exclude: ['users', 'orders'],
    });

    expect(parseCliArgs(['-f', '--exclude', 'restaurants, users'])).toEqual({
      force: true,
      dryRun: false,
      exclude: ['restaurants', 'users'],
    });
  });
});
