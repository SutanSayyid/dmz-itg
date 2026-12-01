/**
 * Structured queries over allowlisted datasets (Phase 6, T3/T6).
 *
 * The caller (data API query string, or the admin Explore screen) can only
 * pick NAMES from a dataset definition written in code: which columns to
 * filter, group by and aggregate. Every SQL fragment comes from the
 * definition; every value is a bind parameter. Anything not in the
 * definition is a 400.
 */

export type ColumnKind = 'text' | 'integer' | 'numeric' | 'month';

export interface ColumnDef {
  name: string;
  kind: ColumnKind;
  /** Fixed SQL for the stored column. */
  source: string;
  /** Fixed SQL for how the value is returned (text for exact numerics and months). */
  select: string;
}

export interface DatasetDef {
  /** Fixed, schema-qualified table. */
  table: string;
  columns: readonly ColumnDef[];
}

const col = (name: string, kind: ColumnKind): ColumnDef => ({
  name,
  kind,
  source: name,
  select: kind === 'month' ? `to_char(${name}, 'YYYY-MM')` : kind === 'numeric' ? `${name}::text` : name,
});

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
    if (m[2] && c.kind === 'text') throw new QueryError(`${c.name} does not support range filters`);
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
    if (f.op === 'eq') {
      params.push(cast(f.values[0]!));
      parts.push(c.kind === 'month' ? `${c.source} = ${at}::date` : `${c.source} = ${at}`);
    } else if (f.op === 'in') {
      params.push(f.values.map(cast));
      const t = c.kind === 'month' ? 'date' : c.kind === 'text' ? 'text' : 'numeric';
      parts.push(`${c.source} = ANY(${at}::${t}[])`);
    } else {
      params.push(cast(f.values[0]!));
      parts.push(`${c.source} ${f.op === 'gte' ? '>=' : '<='} ${at}${c.kind === 'month' ? '::date' : c.kind === 'text' ? '' : '::numeric'}`);
    }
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
