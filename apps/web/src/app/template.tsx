import type * as React from 'react';

/**
 * Remounts on navigation between sections, so each new screen settles in
 * with a short rise.
 *
 * Kept to 180 ms: long enough to read as a change of screen, short enough
 * that nobody waits for it. It stops entirely under reduced motion (see
 * `globals.css`). The layout above — navbar and background grid — does not
 * remount, so the grid keeps its state across screens.
 */
export default function Template({ children }: { readonly children: React.ReactNode }) {
  return <div className="animate-page-in">{children}</div>;
}
