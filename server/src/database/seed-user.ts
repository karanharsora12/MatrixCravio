import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';
import { truncateDatabase } from './truncate.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();
if (!process.env.DATABASE_URL) {
  dotenv.config({ path: path.resolve(__dirname, '../../.env') });
}

const DEFAULT_CONNECTION_STRING =
  'postgresql://postgres:Karan%40123@localhost:5432/matrix_cravio';

export interface SeedUserOptions {
  email?: string;
  password?: string;
  fullName?: string;
  systemRole?: 'user' | 'superadmin';
  restaurantRole?: 'owner' | 'manager' | 'chef' | 'waiter' | 'cashier';
  restaurantName?: string;
  restaurantSlug?: string;
  truncate?: boolean;
  force?: boolean;
  connectionString?: string;
  client?: Pick<pg.Client, 'connect' | 'query' | 'end'>;
}

export interface SeedUserResult {
  user: {
    id: string;
    email: string;
    fullName: string;
    systemRole: string;
  };
  restaurant: {
    id: string;
    name: string;
    slug: string;
  };
  restaurantRole: string;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Seeds a single dashboard user along with a restaurant, settings record,
 * and restaurant_users role link so dashboard login works immediately.
 */
export async function seedSingleUser(
  options: SeedUserOptions = {}
): Promise<SeedUserResult> {
  const email = (options.email ?? 'karan@craviobistro.com').toLowerCase().trim();
  const password = options.password ?? 'cravio123';
  const fullName = (options.fullName ?? 'Karan Sharma').trim();
  const systemRole = options.systemRole ?? 'user';
  const restaurantRole = options.restaurantRole ?? 'owner';
  const restaurantName = (options.restaurantName ?? 'Cravio Bistro & Lounge').trim();
  const restaurantSlug = slugify(options.restaurantSlug ?? restaurantName) || 'default-restaurant';
  const connectionString =
    options.connectionString ?? process.env.DATABASE_URL ?? DEFAULT_CONNECTION_STRING;

  if (!email.includes('@')) {
    throw new Error('Invalid email address.');
  }
  if (password.length < 6) {
    throw new Error('Password must be at least 6 characters long.');
  }
  if (!fullName) {
    throw new Error('Full name cannot be empty.');
  }

  if (options.truncate) {
    await truncateDatabase({
      force: options.force,
      connectionString,
      client: options.client,
    });
  }

  const salt = await bcrypt.genSalt(10);
  const passwordHash = await bcrypt.hash(password, salt);

  const client = options.client ?? new pg.Client({ connectionString });
  await client.connect();

  try {
    await client.query('BEGIN');

    try {
      const userRes = await client.query<{
        id: string;
        email: string;
        full_name: string;
        system_role: string;
      }>(
        `INSERT INTO users (email, password_hash, full_name, system_role, is_active)
         VALUES ($1, $2, $3, $4, TRUE)
         ON CONFLICT (email) DO UPDATE SET
           password_hash = EXCLUDED.password_hash,
           full_name = EXCLUDED.full_name,
           system_role = EXCLUDED.system_role,
           is_active = TRUE,
           updated_at = NOW()
         RETURNING id, email, full_name, system_role;`,
        [email, passwordHash, fullName, systemRole]
      );
      const user = userRes.rows[0];

      const restRes = await client.query<{
        id: string;
        name: string;
        slug: string;
      }>(
        `INSERT INTO restaurants (name, slug, email)
         VALUES ($1, $2, $3)
         ON CONFLICT (slug) DO UPDATE SET
           name = EXCLUDED.name,
           updated_at = NOW()
         RETURNING id, name, slug;`,
        [restaurantName, restaurantSlug, email]
      );
      const restaurant = restRes.rows[0];

      await client.query(
        `INSERT INTO restaurant_settings (restaurant_id)
         VALUES ($1)
         ON CONFLICT (restaurant_id) DO NOTHING;`,
        [restaurant.id]
      );

      await client.query(
        `INSERT INTO restaurant_users (restaurant_id, user_id, role)
         VALUES ($1, $2, $3)
         ON CONFLICT (restaurant_id, user_id) DO UPDATE SET
           role = EXCLUDED.role;`,
        [restaurant.id, user.id, restaurantRole]
      );

      await client.query('COMMIT');

      console.log('Dashboard user ready:');
      console.log(`  Email:      ${user.email}`);
      console.log(`  Password:   ${password}`);
      console.log(`  Role:       ${restaurantRole} (system: ${user.system_role})`);
      console.log(`  Restaurant: ${restaurant.name} (${restaurant.slug})`);

      return {
        user: {
          id: user.id,
          email: user.email,
          fullName: user.full_name,
          systemRole: user.system_role,
        },
        restaurant,
        restaurantRole,
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  } finally {
    await client.end();
  }
}

export function parseSeedUserCliArgs(argv: string[]): SeedUserOptions {
  const options: SeedUserOptions = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--truncate') {
      options.truncate = true;
    } else if (arg === '--force' || arg === '-f') {
      options.force = true;
    } else if (arg.startsWith('--email=')) {
      options.email = arg.slice('--email='.length);
    } else if (arg === '--email' && argv[i + 1]) {
      options.email = argv[++i];
    } else if (arg.startsWith('--password=')) {
      options.password = arg.slice('--password='.length);
    } else if (arg === '--password' && argv[i + 1]) {
      options.password = argv[++i];
    } else if (arg.startsWith('--name=')) {
      options.fullName = arg.slice('--name='.length);
    } else if (arg === '--name' && argv[i + 1]) {
      options.fullName = argv[++i];
    } else if (arg.startsWith('--restaurant=')) {
      options.restaurantName = arg.slice('--restaurant='.length);
    } else if (arg === '--restaurant' && argv[i + 1]) {
      options.restaurantName = argv[++i];
    } else if (arg.startsWith('--slug=')) {
      options.restaurantSlug = arg.slice('--slug='.length);
    } else if (arg === '--slug' && argv[i + 1]) {
      options.restaurantSlug = argv[++i];
    } else if (arg.startsWith('--role=')) {
      options.restaurantRole = arg.slice('--role='.length) as SeedUserOptions['restaurantRole'];
    } else if (arg === '--role' && argv[i + 1]) {
      options.restaurantRole = argv[++i] as SeedUserOptions['restaurantRole'];
    } else if (arg.startsWith('--system-role=')) {
      options.systemRole = arg.slice('--system-role='.length) as SeedUserOptions['systemRole'];
    } else if (arg === '--system-role' && argv[i + 1]) {
      options.systemRole = argv[++i] as SeedUserOptions['systemRole'];
    }
  }

  return options;
}

const isEntryPoint =
  Boolean(process.argv[1]) &&
  (import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href ||
    process.argv[1].endsWith('seed-user.ts') ||
    process.argv[1].endsWith('seed-user.js'));

if (isEntryPoint) {
  const options = parseSeedUserCliArgs(process.argv.slice(2));
  seedSingleUser(options)
    .then(() => process.exit(0))
    .catch((error) => {
      console.error('Failed to create dashboard user:', error);
      process.exit(1);
    });
}
