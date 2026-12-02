/**
 * Saved queries (Phase 7, ADR-0014). Browser-safe: no Node imports.
 *
 * An admin writes one SELECT with named parameters such as `:from_date`.
 * Callers of the API never send SQL, only parameter VALUES; each `:name` is
 * replaced by a bind placeholder with a fixed cast (`$3::date`), so a value
 * can never become SQL. Quoted strings, quoted identifiers, dollar quotes,
 * comments and `::` casts are skipped while scanning.
 */

export const PARAM_TYPES = ['text', 'integer', 'numeric', 'date', 'timestamp', 'boolean'] as const;
export type ParamType = (typeof PARAM_TYPES)[number];
export interface QueryParam {
  name: string;
  type: ParamType;
}

export const QUERY_CODE = /^[a-z][a-z0-9_]{2,62}$/;
const PARAM_NAME = /^[a-z_][a-z0-9_]{0,40}$/;

const CAST: Record<ParamType, string> = {
  text: 'text',
  integer: 'bigint',
  numeric: 'numeric',
  date: 'date',
  timestamp: 'timestamptz',
  boolean: 'boolean',
};

/** Accepted parameter values, by type (checked before anything runs). */
export const PARAM_VALUE: Record<ParamType, RegExp> = {
  text: /^[^\p{Cc}]{0,500}$/u,
  integer: /^-?\d{1,18}$/,
  numeric: /^-?\d{1,30}(\.\d{1,30})?$/,
  date: /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/,
  timestamp: /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])([T ]([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,6})?)?(Z|[+-]\d{2}(:?\d{2})?)?)?$/,
  boolean: /^(true|false)$/,
};

export class SavedQueryError extends Error {}

interface Token {
  /** Index in the SQL text where `:name` starts. */
  at: number;
  name: string;
}

/** Find `:name` parameters outside strings, identifiers and comments. */
function scan(sql: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    const next = sql[i + 1];
    if (c === "'" || c === '"') {
      // '...' or "..." with doubled quotes as escapes
      i++;
      while (i < sql.length) {
        if (sql[i] === c) {
          if (sql[i + 1] === c) i += 2;
          else break;
        } else i++;
      }
      if (i >= sql.length) throw new SavedQueryError('Unclosed quote in the query.');
      i++;
    } else if (c === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
    } else if (c === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end < 0) throw new SavedQueryError('Unclosed comment in the query.');
      i = end + 2;
    } else if (c === '$') {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        if (end < 0) throw new SavedQueryError('Unclosed $-quoted string in the query.');
        i = end + tag[0].length;
      } else if (/^\$\d/.test(sql.slice(i))) {
        throw new SavedQueryError('Use named parameters like :from_date, not $1.');
      } else i++;
    } else if (c === ':' && next === ':') {
      i += 2; // a ::cast
    } else if (c === ':' && next && /[A-Za-z_]/.test(next) && sql[i - 1] !== ':') {
      const m = /^:([A-Za-z_][A-Za-z0-9_]*)/.exec(sql.slice(i))!;
      const name = m[1]!.toLowerCase();
      if (!PARAM_NAME.test(name)) throw new SavedQueryError(`Parameter :${m[1]} is not a valid name.`);
      out.push({ at: i, name });
      i += m[0].length;
    } else i++;
  }
  return out;
}

/** Parameter names in order of first use (for the editor to show inputs). */
export function detectParams(sql: string): string[] {
  return [...new Set(scan(sql).map((t) => t.name))];
}

/**
 * Replace each `:name` with `$n::type` (n from `firstIndex`, one number per
 * distinct name, in `params` order). Returns the SQL and the order of names.
 */
export function compileSavedQuery(sql: string, params: readonly QueryParam[], firstIndex = 1): { text: string; order: string[] } {
  const text = sql.trim().replace(/;\s*$/, '');
  if (!/^\s*(select|with)\b/i.test(text)) throw new SavedQueryError('A saved query must be one SELECT (or WITH ... SELECT).');
  const tokens = scan(text);
  const declared = new Map(params.map((p, i) => [p.name, { ...p, index: firstIndex + i }]));
  for (const t of tokens) if (!declared.has(t.name)) throw new SavedQueryError(`Parameter :${t.name} has no type.`);
  let out = '';
  let last = 0;
  for (const t of tokens) {
    const p = declared.get(t.name)!;
    out += `${text.slice(last, t.at)}$${p.index}::${CAST[p.type]}`;
    last = t.at + 1 + t.name.length;
  }
  out += text.slice(last);
  return { text: out, order: params.map((p) => p.name) };
}

/** Values for a call, in declared order; every declared parameter is required. */
export function paramValues(params: readonly QueryParam[], given: Record<string, string | undefined>): (string | null)[] {
  return params.map((p) => {
    const v = given[p.name];
    if (v === undefined) throw new SavedQueryError(`Missing parameter: ${p.name}`);
    if (!PARAM_VALUE[p.type].test(v)) throw new SavedQueryError(`Invalid value for ${p.name} (expected ${p.type}).`);
    return v;
  });
}

/** "PO lines by vendor" -> "po_lines_by_vendor" */
export function codeFromName(name: string): string {
  const s = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
  const code = /^[a-z]/.test(s) ? s : `q_${s}`;
  return code.length >= 3 ? code : `${code}_query`.slice(0, 60);
}
