import { describe, it, expect, vi, afterEach } from 'vitest';
import bcrypt from 'bcryptjs';
import { parseSeedUserCliArgs, seedSingleUser } from '../database/seed-user.js';

function createMockClient(failOnInsertRestaurant = false) {
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  const connect = vi.fn(async () => {});
  const end = vi.fn(async () => {});
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    queries.push({ sql, params });
    if (sql.includes('FROM pg_tables')) {
      return { rows: [{ tablename: 'users' }, { tablename: 'restaurants' }] };
    }
    if (sql.includes('INSERT INTO users')) {
      return {
        rows: [
          {
            id: 'user-uuid-1',
            email: params?.[0],
            full_name: params?.[2],
            system_role: params?.[3],
          },
        ],
      };
    }
    if (sql.includes('INSERT INTO restaurants')) {
      if (failOnInsertRestaurant) {
        throw new Error('Simulated restaurant insert failure');
      }
      return {
        rows: [
          {
            id: 'rest-uuid-1',
            name: params?.[0],
            slug: params?.[1],
          },
        ],
      };
    }
    return { rows: [] };
  });

  return { client: { connect, query, end }, queries, connect, end };
}

describe('seedSingleUser', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('creates one dashboard user, restaurant, settings, and owner role link with defaults', async () => {
    const mock = createMockClient();

    const result = await seedSingleUser({
      client: mock.client as any,
    });

    expect(result).toEqual({
      user: {
        id: 'user-uuid-1',
        email: 'karan@craviobistro.com',
        fullName: 'Karan Sharma',
        systemRole: 'user',
      },
      restaurant: {
        id: 'rest-uuid-1',
        name: 'Cravio Bistro & Lounge',
        slug: 'cravio-bistro-lounge',
      },
      restaurantRole: 'owner',
    });

    const userInsert = mock.queries.find((q) => q.sql.includes('INSERT INTO users'));
    expect(userInsert).toBeDefined();
    const passwordHash = userInsert!.params?.[1] as string;
    expect(await bcrypt.compare('cravio123', passwordHash)).toBe(true);

    expect(mock.queries.map((q) => q.sql)).toEqual([
      'BEGIN',
      expect.stringContaining('INSERT INTO users'),
      expect.stringContaining('INSERT INTO restaurants'),
      expect.stringContaining('INSERT INTO restaurant_settings'),
      expect.stringContaining('INSERT INTO restaurant_users'),
      'COMMIT',
    ]);
    expect(mock.end).toHaveBeenCalledTimes(1);
  });

  it('supports optional truncate before seeding the single user', async () => {
    const mock = createMockClient();

    await seedSingleUser({
      truncate: true,
      email: 'Owner@Example.com ',
      password: 'secret123',
      fullName: 'Alex Rivera',
      restaurantName: 'My Cafe!',
      client: mock.client as any,
    });

    expect(
      mock.queries.some((q) =>
        q.sql.includes('TRUNCATE TABLE "users", "restaurants" RESTART IDENTITY CASCADE;')
      )
    ).toBe(true);

    const userInsert = mock.queries.find((q) => q.sql.includes('INSERT INTO users'));
    expect(userInsert?.params?.[0]).toBe('owner@example.com');
    expect(userInsert?.params?.[2]).toBe('Alex Rivera');

    const restInsert = mock.queries.find((q) => q.sql.includes('INSERT INTO restaurants'));
    expect(restInsert?.params?.[1]).toBe('my-cafe');
  });

  it('validates email and password length before connecting', async () => {
    const mock = createMockClient();

    await expect(
      seedSingleUser({ email: 'invalid-email', client: mock.client as any })
    ).rejects.toThrow(/Invalid email/);
    await expect(
      seedSingleUser({ password: '123', client: mock.client as any })
    ).rejects.toThrow(/at least 6 characters/);
    expect(mock.connect).not.toHaveBeenCalled();
  });

  it('rolls back transaction on database error and closes client', async () => {
    const mock = createMockClient(true);

    await expect(
      seedSingleUser({ client: mock.client as any })
    ).rejects.toThrow('Simulated restaurant insert failure');

    const sqls = mock.queries.map((q) => q.sql);
    expect(sqls).toContain('BEGIN');
    expect(sqls).toContain('ROLLBACK');
    expect(sqls).not.toContain('COMMIT');
    expect(mock.end).toHaveBeenCalledTimes(1);
  });

  it('parses CLI arguments correctly', () => {
    expect(
      parseSeedUserCliArgs([
        '--truncate',
        '--force',
        '--email=admin@test.com',
        '--password',
        'pass1234',
        '--name=Test User',
        '--restaurant',
        'Test Bistro',
        '--slug=test-bistro',
        '--role=manager',
        '--system-role=superadmin',
      ])
    ).toEqual({
      truncate: true,
      force: true,
      email: 'admin@test.com',
      password: 'pass1234',
      fullName: 'Test User',
      restaurantName: 'Test Bistro',
      restaurantSlug: 'test-bistro',
      restaurantRole: 'manager',
      systemRole: 'superadmin',
    });
  });
});
