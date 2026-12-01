import { existsSync } from 'node:fs';

// Load .env for tests without printing anything. Variables already set in the
// shell (e.g. in CI) win over .env.
if (existsSync('.env')) process.loadEnvFile('.env');
