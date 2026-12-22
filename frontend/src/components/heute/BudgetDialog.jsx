import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { BUDGET_STEPS } from 'shared/sessionFit';
import Button from '../ui/Button.jsx';
import Chip from '../ui/Chip.jsx';
import Dialog from '../ui/Dialog.jsx';
import { formatSpan } from '../../lib/planV2Today.js';

const muted = { margin: '0 0 12px', fontSize: 14, lineHeight: 1.45, color: 'var(--muted)' };
const text = { margin: '0 0 8px', fontSize: 15, lineHeight: 1.45 };
const names = (list) => list.map((r) => r.name).join(', ');

/**
 * Zeitbudget wählen, Vorschau vom Server sehen, bestätigen. `preview(budget)`
 * und `confirm(preview)` liefern Promises; ein Konflikt bringt eine neue Vorschau mit.
 */
export default function BudgetDialog({ open, onClose, current, running, preview, confirm, onShort }) {
  const [result, setResult] = useState(null);
  const load = useMutation({ mutationFn: preview, onSuccess: setResult });
  const apply = useMutation({
    mutationFn: confirm,
    onSuccess: onClose,
    onError: (err) => err.data?.preview && setResult(err.data.preview),
  });
  const chosen = load.isPending ? load.variables : result ? result.budget : undefined;

  return (
    <Dialog open={open} onClose={onClose} title="Weniger Zeit?">
      <p style={muted}>
        {running
          ? 'Kürzt nur, was noch offen ist. Geloggte Sätze und Begonnenes bleiben.'
          : 'Optionales fällt zuerst weg, dann Ergänzungen, zuletzt einzelne Sätze. Der Plan bleibt, wie er ist.'}
      </p>
      <div role="group" aria-label="Verfügbare Zeit" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
        {[...BUDGET_STEPS, null].map((minutes) => (
          <Chip key={minutes ?? 'original'} active={chosen === minutes} onClick={() => load.mutate(minutes)}>
            {minutes == null ? 'Original' : minutes === 20 ? '15–20 min' : `${minutes} min`}
          </Chip>
        ))}
      </div>
      {load.isError && (
        <p role="alert" style={{ ...muted, color: 'var(--danger)' }}>
          Vorschau gerade nicht möglich. Die Einheit bleibt unverändert.
        </p>
      )}
      {result && !load.isPending && (
        <div role="status">
          {result.fits ? (
            <p style={{ ...text, fontWeight: 600 }}>
              {result.mode === 'short' ? 'Kurzprogramm' : result.budget == null ? 'Ganze Einheit' : 'Gekürzte Einheit'}, {running ? 'noch ' : ''}
              {formatSpan(result.estimate)}
            </p>
          ) : (
            <p style={{ ...text, fontWeight: 600 }}>
              Kürzer als etwa {result.min_minutes} min geht es {running ? 'ab hier' : 'mit dieser Einheit'} nicht.
            </p>
          )}
          {result.removed.length > 0 && <p style={text}>Entfällt: {names(result.removed)}.</p>}
          {result.reduced.length > 0 && (
            <p style={text}>Weniger Sätze: {result.reduced.map((r) => `${r.name} ${r.from} → ${r.to}`).join(', ')}.</p>
          )}
          {!result.fits && (
            <p style={muted}>
              {running ? 'Du kannst jederzeit abschließen — auch ein Teil zählt als Termin.' : 'Das Kurzprogramm dauert 15–20 min und zählt als Termin.'}
            </p>
          )}
          {apply.isError && (
            <p role="alert" style={{ ...muted, color: 'var(--danger)' }}>
              {apply.error.data?.preview ? 'Die Einheit hat sich geändert. Hier ist die neue Vorschau.' : 'Übernehmen fehlgeschlagen. Bitte erneut versuchen.'}
            </p>
          )}
          {!result.fits && !running && (
            <Button fullWidth onClick={onShort} style={{ marginBottom: 10 }}>Kurzprogramm nehmen</Button>
          )}
          <Button
            variant={result.fits ? 'primary' : 'secondary'}
            fullWidth
            disabled={apply.isPending || (result.budget ?? null) === (current ?? null)}
            onClick={() => apply.mutate(result)}
          >
            {(result.budget ?? null) === (current ?? null) ? 'Bereits so eingestellt' : 'Übernehmen'}
          </Button>
        </div>
      )}
    </Dialog>
  );
}
