/**
 * Internal application shell.
 *
 * Section 1 provides the shell, the routing skeleton, the status vocabulary and
 * the safety-gate presentation. The operational screens are Section 2 modules.
 *
 * Two UI decisions are made here because they are safety decisions, not styling
 * decisions:
 *
 *  - Status is never conveyed by colour alone (NFR-29). Every status badge
 *    carries a text label and a shape/letter marker, because a cold room is
 *    badly lit and colour blindness is common.
 *  - A safety-gate refusal is rendered as a structured panel listing the
 *    blocking reasons and the required action, not as a toast. A toast
 *    disappears; the operator needs to read, act, and sometimes show a
 *    colleague.
 */

import { Route, Routes, NavLink } from 'react-router-dom';
import type { UnitStatus } from '@haemos/contracts';
import type { ApiRequestError } from './lib/api-client.js';

/**
 * The status vocabulary. One place, so a unit that is quarantined looks the
 * same on every screen.
 */
const STATUS_PRESENTATION: Record<UnitStatus, { label: string; marker: string; tone: string }> = {
  in_preparation: { label: 'In preparation', marker: 'P', tone: 'status-neutral' },
  quarantined: { label: 'Quarantined', marker: 'Q', tone: 'status-blocked' },
  available: { label: 'Available', marker: 'A', tone: 'status-ok' },
  reserved: { label: 'Reserved', marker: 'R', tone: 'status-held' },
  issued: { label: 'Issued', marker: 'I', tone: 'status-held' },
  transfused: { label: 'Transfused', marker: 'T', tone: 'status-neutral' },
  returned: { label: 'Returned', marker: 'N', tone: 'status-held' },
  in_transit: { label: 'In transit', marker: 'X', tone: 'status-held' },
  expired: { label: 'Expired', marker: 'E', tone: 'status-blocked' },
  discarded: { label: 'Discarded', marker: 'D', tone: 'status-blocked' },
  recalled: { label: 'Recalled', marker: '!', tone: 'status-blocked' },
};

export function UnitStatusBadge({ status }: { status: UnitStatus }) {
  const presentation = STATUS_PRESENTATION[status];
  return (
    <span className={`status-badge ${presentation.tone}`}>
      {/* The letter marker carries the meaning when colour cannot. */}
      <span aria-hidden="true" className="status-marker">
        {presentation.marker}
      </span>
      {presentation.label}
    </span>
  );
}

/**
 * Safety-gate presentation.
 *
 * `role="alert"` so a screen reader announces it immediately: the operator may
 * be looking at the bag, not the screen.
 */
export function SafetyGatePanel({ error }: { error: ApiRequestError }) {
  if (!error.isSafetyGate) return null;

  return (
    <section className="gate-panel" role="alert" aria-labelledby="gate-heading">
      <h2 id="gate-heading" className="gate-heading">
        This action was not permitted
      </h2>
      <p className="gate-message">{error.message}</p>

      {error.blockingReasons.length > 0 && (
        <>
          <h3 className="gate-subheading">Outstanding</h3>
          <ul className="gate-reasons">
            {error.blockingReasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </>
      )}

      {error.requiredAction !== null && (
        <>
          <h3 className="gate-subheading">What to do</h3>
          <p className="gate-action">{error.requiredAction}</p>
        </>
      )}

      <p className="gate-reference">
        Reference <code>{error.correlationId}</code> — quote this if you contact support.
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
        the shell, routing, the API client, the barcode scanner hook, the shared contracts and the
        status vocabulary this screen will use.
      </p>
    </section>
  );
}

const NAVIGATION = [
  { to: '/', label: 'Dashboard', section: 'Section 2 — M9' },
  { to: '/donors', label: 'Donors', section: 'Section 2 — M2' },
  { to: '/donations', label: 'Donations', section: 'Section 2 — M2' },
  { to: '/testing', label: 'Testing', section: 'Section 2 — M3' },
  { to: '/inventory', label: 'Inventory', section: 'Section 2 — M4' },
  { to: '/requests', label: 'Requests', section: 'Section 2 — M6' },
  { to: '/issue', label: 'Issue window', section: 'Section 2 — M6' },
  { to: '/quality', label: 'Quality', section: 'Section 2 — M7' },
];

export function App() {
  return (
    <div className="app-shell">
      <header className="app-header">
        <span className="app-title">Haemos</span>
        <span className="app-context">Blood bank operations</span>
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
          Haemos foundation build. Clinical decisions are made by authorised staff; this system
          records and enforces them.
        </p>
      </footer>
    </div>
  );
}
