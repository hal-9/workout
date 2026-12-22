import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PRIORITIES } from 'shared/sessionFit';
import { api } from '../../api.js';
import { useToast } from '../../context/ToastContext.jsx';
import Chip from '../ui/Chip.jsx';
import Dialog from '../ui/Dialog.jsx';

const KEY = ['plan-priorities'];

/** Was bei wenig Zeit zuerst entfällt. Getrennt vom Plan gespeichert, Export bleibt gleich. */
export default function PrioritiesDialog({ plan, onClose }) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const { data } = useQuery({ queryKey: KEY, queryFn: () => api.get('/plan/priorities'), retry: false });
  const save = useMutation({
    mutationFn: ([slot, priority]) => api.put('/plan/priorities', { priorities: { [slot]: priority } }),
    onSuccess: (res) => queryClient.setQueryData(KEY, res),
    onError: () => showToast('Speichern fehlgeschlagen', 'error'),
  });
  return (
    <Dialog open onClose={onClose} title="Prioritäten">
      <p style={{ margin: '0 0 14px', fontSize: 14, lineHeight: 1.45, color: 'var(--muted)' }}>
        Bei wenig Zeit entfällt erst C (optional), dann B (Ergänzung). A bleibt.
      </p>
      {data && plan.days.map((day) => (
        <section key={day.key} aria-label={day.name} style={{ marginBottom: 18 }}>
          <h3 style={{ margin: '0 0 8px', fontSize: 16, fontWeight: 600 }}>{day.name}</h3>
          {day.exercises.filter((e) => e.phase !== 'warmup').map((e) => (
            <div key={e.id} style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
              <span style={{ flex: 1, minWidth: 0, fontSize: 14, lineHeight: 1.35 }}>{e.name}</span>
              <div role="group" aria-label={`Priorität ${e.name}`} style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                {PRIORITIES.map((p) => (
                  <Chip key={p} active={data.effective[e.id] === p} onClick={() => save.mutate([e.id, p])} ariaLabel={`${p}: ${e.name}`}>{p}</Chip>
                ))}
              </div>
            </div>
          ))}
        </section>
      ))}
    </Dialog>
  );
}
