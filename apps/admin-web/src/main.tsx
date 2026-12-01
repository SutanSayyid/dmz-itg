import '@fontsource-variable/inter';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createHttpApi, type GatewayApi } from './lib/api';

async function start() {
  // VITE_DEMO is replaced at build time. In the real build this branch is
  // dead code, so the sample-data module is not even included in the bundle.
  let api: GatewayApi;
  if (import.meta.env.VITE_DEMO === '1') {
    const { createDemoApi } = await import('./lib/demo');
    api = createDemoApi();
  } else {
    api = createHttpApi();
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App api={api} />
    </StrictMode>,
  );
}

void start();
