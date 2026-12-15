import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { getPool, closePools } from '../lib/db';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Applies the schema. Every statement is idempotent, so running it again is safe. */
export async function migrate(pool: pg.Pool): Promise<void> {
  const sql = await readFile(path.join(here, 'schema.sql'), 'utf8');
  await pool.query(sql);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  migrate(getPool())
    .then(() => console.log('Schema applied.'))
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => closePools());
}
