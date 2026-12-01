/**
 * Structured queries over allowlisted datasets (Phase 6, T3/T6).
 *
 * The caller (data API query string, or the admin Explore screen) can only
 * pick NAMES from a dataset definition written in code: which columns to
 * filter, group by and aggregate. Every SQL fragment comes from the
 * definition; every value is a bind parameter. Anything not in the
 * definition is a 400.
 */

export type ColumnKind = 'text' | 'integer' | 'numeric' | 'month' | 'date' | 'timestamp' | 'boolean';
export const COLUMN_KINDS: readonly ColumnKind[] = ['text', 'integer', 'numeric', 'month', 'date', 'timestamp', 'boolean'];

export interface ColumnDef {
  name: string;
  kind: ColumnKind;
  /** Fixed SQL for the stored column. */
  source: string;
  /** Fixed SQL for how the value is returned (text for exact numerics, months, dates and times). */
  select: string;
}

export interface DatasetDef {
  /** Fixed, schema-qualified table. */
  table: string;
  columns: readonly ColumnDef[];
  /**
   * Published datasets share one table (published.rows): every query is also
   * restricted to `<column> = <value>`, with the value as a bind parameter.
   */
  partition?: { column: string; value: string };
}

/** Column names that may appear in SQL: lower-case identifiers, and never the internal row_id. */
export const COLUMN_NAME = /^[a-z][a-z0-9_]{0,62}$/;
const RESERVED_COLUMNS = new Set(['row_id']);

const returned = (expr: string, kind: ColumnKind) =>
  kind === 'month'
    ? `to_char(${expr}, 'YYYY-MM')`
    : kind === 'date'
      ? `to_char(${expr}, 'YYYY-MM-DD')`
      : kind === 'timestamp'
        ? `to_char(${expr} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`
        : kind === 'numeric'
          ? `${expr}::text`
          : expr;

const col = (name: string, kind: ColumnKind): ColumnDef => ({ name, kind, source: name, select: returned(name, kind) });

/** SQL type a value of this kind is compared as. */
const PG_TYPE: Record<ColumnKind, string> = {
  text: 'text',
  integer: 'numeric',
  numeric: 'numeric',
  month: 'date',
  date: 'date',
  timestamp: 'timestamptz',
  boolean: 'boolean',
};
/** SQL type a published (JSON) value is read back as. */
const STORED_TYPE: Record<ColumnKind, string> = { ...PG_TYPE, integer: 'bigint' };

/**
 * Definition of a dataset published from a landing table (Phase 6b, ADR-0012).
 * Values live as JSON in published.rows; each column is read back with a fixed
 * cast. Column names were checked when the dataset was published and are
 * checked again here, so only [a-z0-9_] names ever reach the SQL text.
 */
export function publishedDef(name: string, columns: readonly { name: string; kind: ColumnKind }[]): DatasetDef {
  if (!DATASET_NAME_PATTERN.test(name)) throw new Error('Invalid published dataset name');
  return {
    table: 'published.rows',
    partition: { column: 'dataset', value: name },
    columns: columns.map((c) => {
      if (!COLUMN_NAME.test(c.name) || RESERVED_COLUMNS.has(c.name) || !COLUMN_KINDS.includes(c.kind)) {
        throw new Error('Invalid published column');
      }
      const source = c.kind === 'text' ? `(data->>'${c.name}')` : `(data->>'${c.name}')::${STORED_TYPE[c.kind]}`;
      return { name: c.name, kind: c.kind, source, select: returned(source, c.kind) };
    }),
  };
}

const DATASET_NAME_PATTERN = /^[a-z][a-z0-9_]{0,62}$/;

interface Queryable {
  query: <R extends Record<string, unknown>>(text: string, params?: unknown[]) => Promise<{ rows: R[] }>;
}

/**
 * The definition for an allowlisted dataset, or undefined. A dataset must be in
 * the datasets table (the allowlist) AND be either defined in code (curated) or
 * published by an admin.
 */
export async function loadDatasetDef(db: Queryable, name: string): Promise<DatasetDef | undefined> {
  if (!DATASET_NAME_PATTERN.test(name)) return undefined;
  const { rows } = await db.query<{ kind: string; column_kinds: { name: string; kind: ColumnKind }[] | null }>(
    'SELECT kind, column_kinds FROM datasets WHERE name = $1',
    [name],
  );
  const row = rows[0];
  if (!row) return undefined;
  if (row.kind === 'curated') return DATASET_DEFS[name];
  if (row.kind === 'published' && row.column_kinds) return publishedDef(name, row.column_kinds);
  return undefined;
}

/** Every allowlisted dataset with its definition, in name order. */
export async function listDatasetDefs(db: Queryable): Promise<{ name: string; description: string; kind: string; def: DatasetDef }[]> {
  const { rows } = await db.query<{ name: string; description: string; kind: string; column_kinds: { name: string; kind: ColumnKind }[] | null }>(
    'SELECT name, description, kind, column_kinds FROM datasets ORDER BY name',
  );
  return rows.flatMap((r) => {
    const def = r.kind === 'curated' ? DATASET_DEFS[r.name] : r.kind === 'published' && r.column_kinds ? publishedDef(r.name, r.column_kinds) : undefined;
    return def ? [{ name: r.name, description: r.description, kind: r.kind, def }] : [];
  });
}

const TEXTUAL = /^(text|character varying(\(\d+\))?|character(\(\d+\))?)$/;

/**
 * Kinds an admin may publish a landing column as. Text columns (every
 * Google Sheet column) may be published as any kind; the puller then checks
 * every value (storedValueFits). Typed columns keep their kind, or text.
 */
export function allowedKinds(pgType: string): ColumnKind[] {
  const natural = kindForSourceType(pgType);
  if (!natural) return [];
  if (TEXTUAL.test(pgType)) return ['text', 'integer', 'numeric', 'date', 'timestamp', 'boolean'];
  return natural === 'text' ? ['text'] : [natural, 'text'];
}

/** Values the database can cast to the kind (checked by the puller before publishing). */
const STORED_CHECK: Record<ColumnKind, RegExp> = {
  text: /^/,
  integer: /^-?\d{1,18}$/,
  numeric: /^-?\d{1,30}(\.\d{1,30})?([eE][-+]?\d{1,3})?$/,
  month: /^\d{4}-(0[1-9]|1[0-2])(-01)?$/,
  date: /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/,
  timestamp: /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])([T ]([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,6})?)?(Z|[+-]\d{2}(:?\d{2})?)?)?$/,
  boolean: /^(true|false)$/,
};
export const storedValueFits = (kind: ColumnKind, value: string | null) => value === null || STORED_CHECK[kind].test(value);

/**
 * Which kind a landing column (Postgres type from the source) can be published as.
 * undefined: not publishable (binary, JSON, time of day).
 */
export function kindForSourceType(pgType: string): ColumnKind | undefined {
  if (/^(smallint|integer|bigint)$/.test(pgType)) return 'integer';
  if (/^(real|double precision|numeric(\(\d+,\d+\))?)$/.test(pgType)) return 'numeric';
  if (/^(text|uuid|character varying(\(\d+\))?|character(\(\d+\))?)$/.test(pgType)) return 'text';
  if (pgType === 'date') return 'date';
  if (/^timestamp with(out)? time zone$/.test(pgType)) return 'timestamp';
  if (pgType === 'boolean') return 'boolean';
  return undefined;
}

export const DATASET_DEFS: Readonly<Record<string, DatasetDef>> = {
  sales_summary: {
    table: 'curated.sales_summary',
    columns: [col('month', 'month'), col('region', 'text'), col('order_count', 'integer'), col('total_amount_idr', 'numeric')],
  },
  regional_targets: {
    table: 'curated.regional_targets',
    columns: [col('year', 'integer'), col('region', 'text'), col('target_amount_idr', 'numeric')],
  },
};

export const AGGREGATES = ['sum', 'avg', 'min', 'max'] as const;
export type Aggregate = (typeof AGGREGATES)[number];
export const FILTER_OPS = ['eq', 'in', 'gte', 'lte'] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

export interface QuerySpec {
  filters: { column: string; op: FilterOp; values: string[] }[];
  groupBy: string[];
  metrics: { fn: Aggregate; column: string }[];
  count: boolean;
  orderBy: { column: string; desc: boolean } | null;
  limit: number;
}

export const MAX_AGGREGATE_ROWS = 1000;

export class QueryError extends Error {}

const VALUE_CHECK: Record<ColumnKind, RegExp> = {
  text: /^\P{Cc}{1,200}$/u, // no control characters
  integer: /^-?\d{1,12}$/,
  numeric: /^-?\d{1,16}(\.\d{1,4})?$/,
  month: /^\d{4}-(0[1-9]|1[0-2])$/,
  date: /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/,
  timestamp: /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})?)?$/,
  boolean: /^(true|false)$/,
};

/**
 * Parse the structured part of a /v1 query string:
 *   f.<column>=a,b      equals / in list      f.<column>.gte=x   f.<column>.lte=x
 *   group_by=a,b        sum=a,b  avg=  min=  max=   count=1
 *   order_by=col | -col limit=n (aggregate mode)
 * Unknown parameters are rejected by the caller.
 */
export function parseQuerySpec(def: DatasetDef, q: Record<string, string | undefined>): { spec: QuerySpec; used: Set<string> } {
  const used = new Set<string>();
  const byName = new Map(def.columns.map((c) => [c.name, c]));
  const need = (name: string, what: string) => {
    const c = byName.get(name);
    if (!c) throw new QueryError(`Unknown column in ${what}: ${name.slice(0, 64)}`);
    return c;
  };
  const list = (v: string) => v.split(',').map((s) => s.trim()).filter(Boolean);

  const spec: QuerySpec = { filters: [], groupBy: [], metrics: [], count: false, orderBy: null, limit: MAX_AGGREGATE_ROWS };
  for (const [key, raw] of Object.entries(q)) {
    if (raw === undefined) continue;
    const m = /^f\.([a-z][a-z0-9_]{0,62})(?:\.(gte|lte))?$/.exec(key);
    if (!m) continue;
    used.add(key);
    const c = need(m[1]!, 'filter');
    const values = m[2] ? [raw] : list(raw);
    if (values.length === 0 || values.length > 50) throw new QueryError(`Filter ${c.name} needs 1 to 50 values`);
    for (const v of values) if (!VALUE_CHECK[c.kind].test(v)) throw new QueryError(`Invalid value for ${c.name}`);
    if (m[2] && (c.kind === 'text' || c.kind === 'boolean')) throw new QueryError(`${c.name} does not support range filters`);
    spec.filters.push({ column: c.name, op: (m[2] as FilterOp | undefined) ?? (values.length > 1 ? 'in' : 'eq'), values });
  }
  if (q['group_by'] !== undefined) {
    used.add('group_by');
    spec.groupBy = [...new Set(list(q['group_by']))].map((n) => need(n, 'group_by').name);
  }
  for (const fn of AGGREGATES) {
    if (q[fn] === undefined) continue;
    used.add(fn);
    for (const n of list(q[fn])) {
      const c = need(n, fn);
      if (c.kind !== 'integer' && c.kind !== 'numeric') throw new QueryError(`${fn} needs a numeric column, not ${c.name}`);
      spec.metrics.push({ fn, column: c.name });
    }
  }
  if (q['count'] !== undefined) {
    used.add('count');
    if (q['count'] !== '1') throw new QueryError('count must be 1');
    spec.count = true;
  }
  if (q['order_by'] !== undefined) {
    used.add('order_by');
    const desc = q['order_by'].startsWith('-');
    spec.orderBy = { column: q['order_by'].replace(/^-/, ''), desc };
  }
  if (q['limit'] !== undefined) {
    used.add('limit');
    if (!/^\d{1,4}$/.test(q['limit']) || Number(q['limit']) < 1 || Number(q['limit']) > MAX_AGGREGATE_ROWS) {
      throw new QueryError(`limit must be 1 to ${MAX_AGGREGATE_ROWS}`);
    }
    spec.limit = Number(q['limit']);
  }
  return { spec, used };
}

export const isAggregate = (s: QuerySpec) => s.groupBy.length > 0 || s.metrics.length > 0 || s.count;

/** WHERE fragments from filters. `next` is the first free $n. */
function whereClause(def: DatasetDef, spec: QuerySpec, next: number) {
  const parts: string[] = [];
  const params: unknown[] = [];
  for (const f of spec.filters) {
    const c = def.columns.find((x) => x.name === f.column)!;
    // The placeholder for the value about to be pushed ($next is the first free one).
    const at = `$${next + params.length}`;
    const cast = (v: string) => (c.kind === 'month' ? `${v}-01` : v);
    const t = PG_TYPE[c.kind];
    if (f.op === 'eq') {
      params.push(cast(f.values[0]!));
      parts.push(`${c.source} = ${at}::${t}`);
    } else if (f.op === 'in') {
      params.push(f.values.map(cast));
      parts.push(`${c.source} = ANY(${at}::${t}[])`);
    } else {
      params.push(cast(f.values[0]!));
      parts.push(`${c.source} ${f.op === 'gte' ? '>=' : '<='} ${at}::${t}`);
    }
  }
  if (def.partition) {
    // Fixed column from the definition; the dataset name is a bind parameter.
    parts.push(`${def.partition.column} = $${next + params.length}`);
    params.push(def.partition.value);
  }
  return { sql: parts.length ? parts.join(' AND ') : 'true', params };
}

export interface BuiltQuery {
  text: string;
  params: unknown[];
  columns: string[];
}

/** Row mode: filtered rows with keyset pagination ($1 = after row_id, $2 = page size + 1). */
export function buildRowQuery(def: DatasetDef, spec: QuerySpec, afterRowId: string, pagePlusOne: number): BuiltQuery {
  if (spec.orderBy) throw new QueryError('order_by needs group_by, a metric or count=1 (rows are returned in a fixed order)');
  const where = whereClause(def, spec, 3);
  return {
    text: `SELECT row_id, ${def.columns.map((c) => `${c.select} AS ${c.name}`).join(', ')}
             FROM ${def.table} WHERE row_id > $1 AND ${where.sql} ORDER BY row_id LIMIT $2`,
    params: [afterRowId, pagePlusOne, ...where.params],
    columns: def.columns.map((c) => c.name),
  };
}

/** Aggregate mode: group by + metrics, ordered and limited. */
export function buildAggregateQuery(def: DatasetDef, spec: QuerySpec): BuiltQuery {
  const dims = spec.groupBy.map((n) => def.columns.find((c) => c.name === n)!);
  const metrics = spec.metrics.map((m) => {
    const c = def.columns.find((x) => x.name === m.column)!;
    const expr = m.fn === 'avg' ? `round(avg(${c.source})::numeric, 2)::text` : `${m.fn}(${c.source})::text`;
    return { name: `${m.fn}_${c.name}`, expr };
  });
  if (spec.count) metrics.push({ name: 'row_count', expr: 'count(*)::int' });
  if (dims.length === 0 && metrics.length === 0) throw new QueryError('Nothing to aggregate');
  const outputs = [...dims.map((d) => d.name), ...metrics.map((m) => m.name)];
  if (spec.orderBy && !outputs.includes(spec.orderBy.column)) throw new QueryError(`order_by must be one of: ${outputs.join(', ')}`);

  const where = whereClause(def, spec, 2);
  const select = [...dims.map((d) => `${d.select} AS ${d.name}`), ...metrics.map((m) => `${m.expr} AS ${m.name}`)].join(', ');
  const order = spec.orderBy
    ? (() => {
        const dim = dims.find((d) => d.name === spec.orderBy!.column);
        const metric = metrics.find((m) => m.name === spec.orderBy!.column);
        // Order numerics numerically, not as their text form.
        const key = dim ? dim.source : metric!.expr.replace(/::text$/, '');
        return `ORDER BY ${key} ${spec.orderBy.desc ? 'DESC' : 'ASC'}`;
      })()
    : dims.length
      ? `ORDER BY ${dims.map((d) => d.source).join(', ')}`
      : '';
  return {
    text: `SELECT ${select} FROM ${def.table} WHERE ${where.sql}${dims.length ? ` GROUP BY ${dims.map((d) => d.source).join(', ')}` : ''} ${order} LIMIT $1`,
    params: [spec.limit, ...where.params],
    columns: outputs,
  };
}
