import type {
  ApiErrorBody,
  Connector,
  ConnectorPut,
  NewChangeHook,
  QueryRun,
  QueryTable,
  SavedQuery,
  SavedQuerySave,
  SheetConnectorPut,
  ConnectorRun,
  ApiKeyMeta,
  AuditEventView,
  Dataset,
  DatasetPublish,
  KeyCreate,
  LandingTable,
  KeyRevoke,
  KeyRotate,
  NewApiKey,
  Overview,
  Product,
  ProductCreate,
  ProductUpdate,
} from '@igw/core/schemas';

export type Role = 'admin' | 'viewer';

export interface Me {
  user: { username: string; email: string | null };
  roles: Role[];
  csrf_token: string;
  session: { idle_timeout_minutes: number };
}

export interface ExploreDataset {
  name: string;
  description: string;
  kind?: 'curated' | 'published';
  columns: { name: string; type: 'text' | 'integer' | 'numeric' | 'month' | 'date' | 'timestamp' | 'boolean' }[];
}

export interface ExploreResult {
  dataset: string;
  mode: 'rows' | 'aggregate';
  columns: string[];
  rows: Record<string, unknown>[];
  /** The same query as a data API path, for a dashboard to call with its key. */
  api_path: string;
}

export interface SqlResult {
  columns: string[];
  rows: Record<string, unknown>[];
  truncated: boolean;
  ms: number;
}

export interface ScopeGrant {
  scope: string;
  granted_by: string;
  granted_at: string;
}

/** Everything the screens need. Two implementations: the real API, and the design preview. */
export interface GatewayApi {
  readonly demo: boolean;
  me(): Promise<Me | null>;
  logout(): Promise<void>;
  overview(): Promise<Overview>;
  products(): Promise<Product[]>;
  product(id: string): Promise<Product>;
  createProduct(body: ProductCreate): Promise<Product>;
  updateProduct(id: string, body: ProductUpdate): Promise<Product>;
  keys(productId: string): Promise<ApiKeyMeta[]>;
  createKey(productId: string, body: KeyCreate): Promise<NewApiKey>;
  rotateKey(keyId: string, body: KeyRotate): Promise<NewApiKey>;
  revokeKey(keyId: string, body: KeyRevoke): Promise<ApiKeyMeta>;
  scopes(productId: string): Promise<ScopeGrant[]>;
  setScopes(productId: string, scopes: string[]): Promise<ScopeGrant[]>;
  datasets(): Promise<Dataset[]>;
  audit(productId?: string): Promise<AuditEventView[]>;
  connector(productId: string): Promise<Connector | null>;
  saveConnector(productId: string, body: ConnectorPut | SheetConnectorPut): Promise<Connector>;
  createChangeHook(connectorId: string): Promise<NewChangeHook>;
  revokeChangeHook(connectorId: string): Promise<{ revoked: string }>;
  serviceAccount(): Promise<{ email: string | null }>;
  runConnector(connectorId: string): Promise<ConnectorRun>;
  connectorRuns(connectorId: string): Promise<ConnectorRun[]>;
  exploreDatasets(): Promise<ExploreDataset[]>;
  exploreQuery(dataset: string, params: Record<string, string>): Promise<ExploreResult>;
  exploreSql(sql: string): Promise<SqlResult>;
  landingTables(): Promise<LandingTable[]>;
  queryTables(): Promise<QueryTable[]>;
  runQuery(body: QueryRun): Promise<SqlResult & { params: { name: string; type: string }[] }>;
  savedQueries(): Promise<(SavedQuery & { disabled: boolean })[]>;
  savedQuery(code: string): Promise<SavedQuery & { disabled: boolean }>;
  createQuery(body: SavedQuerySave): Promise<SavedQuery & { disabled: boolean }>;
  updateQuery(code: string, body: SavedQuerySave): Promise<SavedQuery & { disabled: boolean }>;
  setQueryAccess(code: string, enabled: boolean, confirmCode?: string): Promise<SavedQuery & { disabled: boolean }>;
  publishDataset(body: DatasetPublish): Promise<{ name: string }>;
  unpublishDataset(name: string, confirmName: string): Promise<{ name: string; revoked_from_products: number }>;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields: Record<string, string> = {},
  ) {
    super(message);
  }
}

/** Full-page navigation to the IdP; comes back to the current page. */
export function goToLogin(): void {
  const here = window.location.pathname + window.location.search;
  window.location.assign(`/api/auth/login?return_to=${encodeURIComponent(here)}`);
}

/** The real admin-api, same origin under /api (ADR-0008). */
export function createHttpApi(): GatewayApi {
  let csrf = '';

  async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
    const res = await fetch(url, {
      method,
      headers: {
        accept: 'application/json',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(method !== 'GET' ? { 'x-csrf-token': csrf } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (res.status === 401) {
      goToLogin();
      throw new ApiError(401, 'unauthenticated', 'Signing you in again');
    }
    if (!res.ok) {
      const err = (await res.json().catch(() => null)) as ApiErrorBody | null;
      throw new ApiError(res.status, err?.error.code ?? 'error', err?.error.message ?? 'Something went wrong', err?.error.fields);
    }
    return (await res.json()) as T;
  }

  return {
    demo: false,
    async me() {
      const res = await fetch('/api/me', { headers: { accept: 'application/json' } });
      if (res.status === 401) return null;
      if (!res.ok) throw new ApiError(res.status, 'error', 'The admin service is not responding');
      const me = (await res.json()) as Me;
      csrf = me.csrf_token;
      return me;
    },
    async logout() {
      const { logout_url } = await request<{ logout_url: string }>('POST', '/api/auth/logout');
      window.location.assign(logout_url);
    },
    overview: () => request('GET', '/api/overview'),
    products: () => request('GET', '/api/products'),
    product: (id) => request('GET', `/api/products/${encodeURIComponent(id)}`),
    createProduct: (body) => request('POST', '/api/products', body),
    updateProduct: (id, body) => request('PATCH', `/api/products/${encodeURIComponent(id)}`, body),
    keys: (productId) => request('GET', `/api/products/${encodeURIComponent(productId)}/keys`),
    createKey: (productId, body) => request('POST', `/api/products/${encodeURIComponent(productId)}/keys`, body),
    rotateKey: (keyId, body) => request('POST', `/api/keys/${encodeURIComponent(keyId)}/rotate`, body),
    revokeKey: (keyId, body) => request('POST', `/api/keys/${encodeURIComponent(keyId)}/revoke`, body),
    scopes: (productId) => request('GET', `/api/products/${encodeURIComponent(productId)}/scopes`),
    setScopes: (productId, scopes) => request('PUT', `/api/products/${encodeURIComponent(productId)}/scopes`, { scopes }),
    datasets: () => request('GET', '/api/datasets'),
    connector: (productId) => request('GET', `/api/products/${encodeURIComponent(productId)}/connector`),
    saveConnector: (productId, body) => request('PUT', `/api/products/${encodeURIComponent(productId)}/connector`, body),
    createChangeHook: (connectorId) => request('POST', `/api/connectors/${encodeURIComponent(connectorId)}/change-hook`),
    revokeChangeHook: (connectorId) => request('POST', `/api/connectors/${encodeURIComponent(connectorId)}/change-hook/revoke`),
    serviceAccount: () => request('GET', '/api/google/service-account'),
    runConnector: (connectorId) => request('POST', `/api/connectors/${encodeURIComponent(connectorId)}/run`),
    connectorRuns: (connectorId) => request('GET', `/api/connectors/${encodeURIComponent(connectorId)}/runs`),
    exploreDatasets: () => request('GET', '/api/explore/datasets'),
    exploreQuery: (dataset, params) => request('POST', '/api/explore/query', { dataset, params }),
    exploreSql: (sql) => request('POST', '/api/explore/sql', { sql }),
    landingTables: () => request('GET', '/api/landing-tables'),
    queryTables: () => request('GET', '/api/query-tables'),
    runQuery: (body) => request('POST', '/api/queries/run', body),
    savedQueries: () => request('GET', '/api/queries'),
    savedQuery: (code) => request('GET', `/api/queries/${encodeURIComponent(code)}`),
    createQuery: (body) => request('POST', '/api/queries', body),
    updateQuery: (code, body) => request('PUT', `/api/queries/${encodeURIComponent(code)}`, body),
    setQueryAccess: (code, enabled, confirmCode) =>
      request('POST', `/api/queries/${encodeURIComponent(code)}/access`, enabled ? { enabled } : { enabled, confirm_code: confirmCode }),
    publishDataset: (body) => request('POST', '/api/datasets', body),
    unpublishDataset: (name, confirmName) =>
      request('POST', `/api/datasets/${encodeURIComponent(name)}/unpublish`, { confirm_name: confirmName }),
    audit: (productId) =>
      request('GET', productId ? `/api/audit?product_id=${encodeURIComponent(productId)}&limit=500` : '/api/audit?limit=500'),
  };
}
