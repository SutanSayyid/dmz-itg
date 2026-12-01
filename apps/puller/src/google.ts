import { createSign } from 'node:crypto';

/**
 * Read-only Google Sheets access with a service account (Phase 6c, ADR-0013).
 * No Google SDK: a service account token is a JWT signed with the account's
 * RSA key (RFC 7523), exchanged at Google's token endpoint for an access token
 * limited to the read-only Sheets scope. The sheet must be shared (Viewer)
 * with the service account's email; nothing else is reachable.
 */

export interface SheetsReader {
  /** Values of each tab, row by row, as Google returns them (row 1 = header). */
  readTabs(spreadsheetId: string, tabs: string[]): Promise<{ tab: string; values: unknown[][] }[]>;
  readonly email: string;
}

const SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token';

export class SheetsError extends Error {}

interface Credentials {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

/**
 * @param json the service account key file contents (GOOGLE_SERVICE_ACCOUNT_JSON)
 * @param opts test hooks only: a stand-in Google (base URLs) and clock
 */
export function createSheetsReader(json: string, opts: { sheetsBase?: string; tokenUri?: string } = {}): SheetsReader {
  let creds: Credentials;
  try {
    creds = JSON.parse(json) as Credentials;
  } catch {
    throw new SheetsError('GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON');
  }
  if (typeof creds.client_email !== 'string' || typeof creds.private_key !== 'string') {
    throw new SheetsError('GOOGLE_SERVICE_ACCOUNT_JSON is missing client_email or private_key');
  }
  // Only Google's token endpoint (or an explicit test stand-in): a key file cannot redirect the signed assertion.
  const tokenUri = opts.tokenUri ?? GOOGLE_TOKEN_URI;
  const sheetsBase = opts.sheetsBase ?? 'https://sheets.googleapis.com';
  let cached: { token: string; until: number } | null = null;

  async function accessToken(): Promise<string> {
    if (cached && cached.until > Date.now()) return cached.token;
    const now = Math.floor(Date.now() / 1000);
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: creds.client_email, scope: SCOPE, aud: tokenUri, iat: now, exp: now + 3600 })}`;
    const signature = createSign('RSA-SHA256').update(unsigned).sign(creds.private_key).toString('base64url');
    const res = await fetch(tokenUri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (!res.ok || !body.access_token) throw new SheetsError(`Google refused the service account (${body.error ?? res.status}). Check GOOGLE_SERVICE_ACCOUNT_JSON.`);
    cached = { token: body.access_token, until: Date.now() + Math.max(60, (body.expires_in ?? 3600) - 120) * 1000 };
    return body.access_token;
  }

  return {
    email: creds.client_email,
    async readTabs(spreadsheetId, tabs) {
      const url = new URL(`${sheetsBase}/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchGet`);
      // A tab name as an A1 range: quoted, with single quotes doubled.
      for (const t of tabs) url.searchParams.append('ranges', `'${t.replace(/'/g, "''")}'`);
      url.searchParams.set('majorDimension', 'ROWS');
      url.searchParams.set('valueRenderOption', 'UNFORMATTED_VALUE');
      url.searchParams.set('dateTimeRenderOption', 'FORMATTED_STRING');
      const res = await fetch(url, { headers: { authorization: `Bearer ${await accessToken()}` }, signal: AbortSignal.timeout(30_000) });
      if (res.status === 403) throw new SheetsError(`The sheet is not shared with ${creds.client_email}. Share it as Viewer.`);
      if (res.status === 404) throw new SheetsError('Spreadsheet not found. Check the link.');
      if (res.status === 400) throw new SheetsError('Google could not read those tabs. Check the tab names (exact spelling).');
      if (!res.ok) throw new SheetsError(`Google Sheets answered ${res.status}`);
      const body = (await res.json()) as { valueRanges?: { values?: unknown[][] }[] };
      const ranges = body.valueRanges ?? [];
      return tabs.map((tab, i) => ({ tab, values: ranges[i]?.values ?? [] }));
    },
  };
}
