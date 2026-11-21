import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App.js';
import { ApiRequestError } from './lib/api-client.js';
import './styles.css';

/**
 * Query defaults chosen for this domain rather than copied from a template.
 *
 * `retry` deliberately does NOT retry a 4xx. A safety-gate refusal (422) is a
 * correct answer, not a transient fault: retrying it would hammer the server
 * and, worse, suggest to the operator that the system is unreliable when in
 * fact it is telling them something true.
 */
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: true,
      retry: (failureCount, error) => {
        if (error instanceof ApiRequestError && error.status < 500) return false;
        return failureCount < 2;
      },
    },
    mutations: {
      // A mutation is never retried automatically. Writes in this system change
      // the custody of blood units; a retry is a decision for a person, made
      // with the idempotency key the client already holds.
      retry: false,
    },
  },
});

const container = document.getElementById('root');
if (container === null) throw new Error('#root element is missing from index.html');

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
