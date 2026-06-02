// Import Tailwind (index.css) FIRST so its preflight layer lands before MUI's
// CssBaseline mounts. This keeps the cascade order deterministic and avoids
// Tailwind preflight fighting MUI's baseline resets.
import './index.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';

import { router } from '@/App';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element "#root" not found in index.html');
}

createRoot(rootElement).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
