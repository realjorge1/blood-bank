import { StateBadge } from '@/components/domain/state-badge';
import type { ResultView } from '@/lib/data/gateway';
import { TEST_OUTCOMES, TEST_OUTCOME_LABELS, type TestOutcome } from '@/lib/domain/enums';
import { testOutcomeTone } from '@/lib/presentation';

function isOutcome(value: string): value is TestOutcome {
  return (TEST_OUTCOMES as readonly string[]).includes(value);
}

/**
 * What a result says, in words.
 *
 * A grouping is shown as the group the bench found, never as the outcome
 * word the database stores for it ("negative" means "determined" there and
 * would read as an RhD type). Whether a result blocks release is the
 * server's call (`blocking`, from the assay's blocking outcomes); this only
 * draws it.
 */
export function ResultOutcome({ result }: { readonly result: ResultView }) {
  if (result.verification === 'amended') return <StateBadge tone="neutral">Superseded</StateBadge>;
  if (result.verification === 'rejected') return <StateBadge tone="neutral">Rejected</StateBadge>;

  if (result.category === 'abo_rh_grouping') {
    if (result.group === null) return <StateBadge tone="blocked">Group indeterminate</StateBadge>;
    return (
      <span className="font-mono text-sm text-foreground">
        {result.group.abo} RhD {result.group.rh}
      </span>
    );
  }

  const label = isOutcome(result.outcome) ? TEST_OUTCOME_LABELS[result.outcome] : result.outcome;
  const tone = result.blocking
    ? 'blocked'
    : isOutcome(result.outcome)
      ? testOutcomeTone(result.outcome)
      : 'caution';
  return <StateBadge tone={tone}>{label}</StateBadge>;
}

/** Whether a result has been independently checked, and by whom. */
export function ResultVerification({ result }: { readonly result: ResultView }) {
  switch (result.verification) {
    case 'verified':
      return (
        <span className="text-xs text-muted-foreground">{result.verifiedBy ?? 'Verified'}</span>
      );
    case 'unverified':
      return <StateBadge tone="caution">Awaiting verification</StateBadge>;
    case 'rejected':
      return (
        <span className="text-xs text-muted-foreground">
          Rejected by {result.verifiedBy ?? '—'}
        </span>
      );
    case 'amended':
      return <span className="text-xs text-muted-foreground">Amended</span>;
  }
}
