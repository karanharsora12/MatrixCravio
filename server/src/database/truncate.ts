import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();
if (!process.env.DATABASE_URL) {
  dotenv.config({ path: path.resolve(__dirname, '../../.env') });
}

const DEFAULT_CONNECTION_STRING =
  'postgresql://postgres:Karan%40123@localhost:5432/matrix_cravio';

const DEFAULT_EXCLUDED_TABLES = new Set(['__drizzle_migrations']);

export interface TruncateOptions {
  /** Allow truncating when NODE_ENV=production. */
  force?: boolean;
  /** List tables that would be truncated without modifying data. */
  dryRun?: boolean;
  /** Additional public-schema table names to skip. */
  exclude?: string[];
  /** Optional PostgreSQL connection string override. */
  connectionString?: string;
  /** Optional pre-configured pg.Client (primarily for testing). */
  client?: Pick<pg.Client, 'connect' | 'query' | 'end'>;
}

export interface TruncateResult {
  truncatedTables: string[];
  dryRun: boolean;
}


export async function truncateDatabase(
  options: TruncateOptions = {}
): Promise<TruncateResult> {
  const {
    force = false,
    dryRun = false,
    exclude = [],
    connectionString = process.env.DATABASE_URL || DEFAULT_CONNECTION_STRING,
  } = options;

  if (process.env.NODE_ENV === 'production' && !force && !dryRun) {
    throw new Error(
      'Refusing to truncate database when NODE_ENV=production without --force.'
    );
  }

  const excluded = new Set([...DEFAULT_EXCLUDED_TABLES, ...exclude]);
  const client = options.client ?? new pg.Client({ connectionString });

  await client.connect();

  try {
    const result = await client.query<{ tablename: string }>(
      `SELECT tablename
       FROM pg_tables
       WHERE schemaname = 'public'
       ORDER BY tablename ASC;`
    );

    const tablesToTruncate = result.rows
      .map((row) => row.tablename)
      .filter((name) => !excluded.has(name));

    if (tablesToTruncate.length === 0) {
      console.log('No public tables found to truncate.');
      return { truncatedTables: [], dryRun };
    }

    if (dryRun) {
      console.log(
        `[dry-run] Would truncate ${tablesToTruncate.length} table(s): ${tablesToTruncate.join(', ')}`
      );
      return { truncatedTables: tablesToTruncate, dryRun: true };
    }

    const quotedTables = tablesToTruncate
      .map((name) => `"${name.replace(/"/g, '""')}"`)
      .join(', ');

    await client.query('BEGIN');
    try {
      await client.query(`TRUNCATE TABLE ${quotedTables} RESTART IDENTITY CASCADE;`);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }

    console.log(
      `Truncated ${tablesToTruncate.length} table(s): ${tablesToTruncate.join(', ')}`
    );

    return { truncatedTables: tablesToTruncate, dryRun: false };
  } finally {
    await client.end();
  }
}

export function parseCliArgs(argv: string[]): TruncateOptions {
  const force = argv.includes('--force') || argv.includes('-f');
  const dryRun = argv.includes('--dry-run');
  const exclude: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--exclude=')) {
      const value = arg.slice('--exclude='.length);
      exclude.push(
        ...value
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      );
    } else if (arg === '--exclude' && argv[i + 1]) {
      exclude.push(
        ...argv[i + 1]
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      );
      i++;
    }
  }

  return { force, dryRun, exclude };
}

const isEntryPoint =
  Boolean(process.argv[1]) &&
  (import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href ||
    process.argv[1].endsWith('truncate.ts') ||
    process.argv[1].endsWith('truncate.js'));

if (isEntryPoint) {
  const options = parseCliArgs(process.argv.slice(2));
  truncateDatabase(options)
    .then(() => process.exit(0))
    .catch((error) => {
      console.error('Database truncate failed:', error);
      process.exit(1);
    });
}
