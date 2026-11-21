/**
 * Hospital portal shell.
 *
 * Deliberately narrow. The portal's navigation enumerates everything a
 * hospital can do, and the list is short by design: check aggregate
 * availability, raise and track requests, acknowledge receipt, report an
 * outcome. There is no screen anywhere in this build that could display a unit
 * identifier, a donor, or another hospital's data (FR-HSP-05).
 *
 * The availability banner is not decoration. FR-HSP-07 requires that
 * availability is presented as indicative, with a freshness timestamp, and does
 * not constitute a reservation. A hospital that believes a count is a promise
 * will plan a theatre list around it.
 */

import { NavLink, Route, Routes } from 'react-router-dom';
import type { ApiRequestError } from './lib/api-client.js';

const NAVIGATION = [
  { to: '/', label: 'Availability', section: 'Section 2 — M5' },
  { to: '/requests/new', label: 'New request', section: 'Section 2 — M5' },
  { to: '/requests', label: 'My requests', section: 'Section 2 — M5' },
  { to: '/deliveries', label: 'Deliveries', section: 'Section 2 — M5' },
  { to: '/outcomes', label: 'Outcomes', section: 'Section 2 — M5' },
];

/**
 * The freshness notice that accompanies every availability figure.
 */
export function AvailabilityFreshness({ asOf }: { asOf: Date | null }) {
  return (
    <p className="freshness" role="note">
      <strong>Indicative only.</strong> These counts show units that were issuable
      {asOf !== null ? ` as at ${asOf.toLocaleTimeString()}` : ' at the time of loading'}. They are
      not a reservation and do not guarantee supply. The blood bank selects and reserves specific
      units after compatibility testing.
    </p>
  );
}

export function PortalErrorPanel({ error }: { error: ApiRequestError }) {
  return (
    <section className="notice notice-blocked" role="alert">
      <h2 className="notice-heading">We could not complete that</h2>
      <p className="notice-body">{error.message}</p>
      {error.requiredAction !== null && <p className="notice-body">{error.requiredAction}</p>}
      <p className="notice-reference">
        Reference <code>{error.correlationId}</code> — quote this if you contact the blood bank.
      </p>
    </section>
  );
}

function Placeholder({ title, section }: { title: string; section: string }) {
  return (
    <section className="panel">
      <h1 className="panel-heading">{title}</h1>
      <p className="panel-body">
        This screen is implemented in <strong>{section}</strong>. The Section 1 foundation provides
        the shell, routing, the portal-scoped API client and the shared contracts.
      </p>
    </section>
  );
}

export function App() {
  return (
    <div className="app-shell">
      <header className="app-header">
        <span className="app-title">Haemos</span>
        <span className="app-context">Hospital portal</span>
      </header>

      <nav className="app-nav" aria-label="Main">
        {NAVIGATION.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            className={({ isActive }) => (isActive ? 'nav-link nav-link-active' : 'nav-link')}
            end={item.to === '/'}
          >
            {item.label}
          </NavLink>
        ))}
      </nav>

      <main className="app-main">
        <Routes>
          {NAVIGATION.map((item) => (
            <Route
              key={item.to}
              path={item.to}
              element={<Placeholder title={item.label} section={item.section} />}
            />
          ))}
          <Route path="*" element={<Placeholder title="Not found" section="no module" />} />
        </Routes>
      </main>

      <footer className="app-footer">
        <p>
          Unit selection, compatibility testing and authorisation are performed by the blood bank.
          Availability figures are indicative.
        </p>
      </footer>
    </div>
  );
}
