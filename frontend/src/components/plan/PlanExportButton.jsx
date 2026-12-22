import { useState } from 'react';
import { api } from '../../api.js';
import { slugify } from '../../lib/planDefaults.js';
import Button from '../ui/Button.jsx';

// Lädt den Plan ohne Laufzeitfelder (plan_id, schedule) vom Server — derselbe
// JSON-Stand, den ein Reimport wieder annimmt.
export default function PlanExportButton({ planId, name, style }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const handleExport = async () => {
    setBusy(true);
    setError(null);
    try {
      const plan = await api.get(`/plan/export?plan_id=${encodeURIComponent(planId)}`);
      const url = URL.createObjectURL(new Blob([JSON.stringify(plan, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${slugify(name ?? plan.name)}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError('Export fehlgeschlagen.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant="secondary" onClick={handleExport} disabled={busy} style={style}>
        {busy ? 'Export…' : 'Export'}
      </Button>
      {error && <span role="alert" style={{ color: 'var(--danger)', fontSize: 13 }}>{error}</span>}
    </>
  );
}
