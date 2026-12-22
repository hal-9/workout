import { useState } from 'react';
import { formatPlanDate } from '../../lib/planV2View.js';
import PlanExportButton from './PlanExportButton.jsx';
import Button from '../ui/Button.jsx';

function untilLabel(days) {
  if (days <= 0) return 'heute';
  if (days === 1) return 'morgen';
  return `in ${days} Tagen`;
}

// Vorgemerkter v2-Plan: startet erst am start_date, bis dahin bleibt der alte Plan aktiv.
export default function PlanPendingCard({ pending, hasActivePlan, onEdit, onDelete }) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState(null);

  const handleDelete = async () => {
    if (!window.confirm(`Vormerkung „${pending.name}“ löschen?`)) return;
    setDeleting(true);
    setError(null);
    try {
      await onDelete();
    } catch {
      setError('Löschen fehlgeschlagen.');
      setDeleting(false);
    }
  };

  return (
    <div className="neu-raised" style={{ borderRadius: 20, padding: 16, marginBottom: 20 }}>
      <div style={{ fontSize: 13, color: 'var(--primary)', fontWeight: 600 }}>Vorgemerkt</div>
      <div style={{ fontSize: 17, fontWeight: 700, lineHeight: 1.35, marginTop: 2 }}>{pending.name}</div>
      <div style={{ fontSize: 15, marginTop: 4 }}>
        Startet am {formatPlanDate(pending.start_date)} ({untilLabel(pending.days_until_start)})
      </div>
      <div style={{ color: 'var(--muted)', fontSize: 13, lineHeight: 1.45, marginTop: 4 }}>
        {pending.weeks} Wochen · {pending.slots_count} Termine
        {hasActivePlan && ' · Dein aktueller Plan bleibt bis dahin aktiv.'}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 14 }}>
        <Button variant="secondary" onClick={onEdit} style={{ flex: '1 1 40%' }}>
          Bearbeiten
        </Button>
        <PlanExportButton planId={pending.plan_id} name={pending.name} style={{ flex: '1 1 40%' }} />
        <Button
          variant="ghost"
          onClick={handleDelete}
          disabled={deleting}
          style={{ flex: '1 1 100%', color: 'var(--danger)' }}
        >
          {deleting ? 'Wird gelöscht…' : 'Vormerkung löschen'}
        </Button>
      </div>
      {error && (
        <div role="alert" style={{ color: 'var(--danger)', fontSize: 14, marginTop: 8 }}>
          {error}
        </div>
      )}
    </div>
  );
}
