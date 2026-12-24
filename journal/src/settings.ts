// Where the journal is kept, and the role that reaches it.
export interface JournalDatabaseSettings {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

// The settings as the stack gives them to the portal, in whose container the
// verifier runs too.
export function journalDatabaseFrom(env: NodeJS.ProcessEnv): JournalDatabaseSettings {
  const password = env.JOURNAL_DB_PASSWORD ?? '';
  if (password === '') {
    throw new Error('Missing required environment variable JOURNAL_DB_PASSWORD');
  }
  return {
    host: env.JOURNAL_DB_HOST ?? 'postgres',
    port: Number(env.JOURNAL_DB_PORT ?? '5432'),
    database: env.JOURNAL_DB_NAME ?? 'opentdf',
    user: env.JOURNAL_DB_USER ?? 'dcs_journal',
    password,
  };
}
