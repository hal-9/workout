import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { PLAN_TEMPLATES } from '../data/templates/index.js';
import { clonePlan } from '../lib/planDefaults.js';
import { formatPlanDate } from '../lib/planV2View.js';
import PlanTemplatePicker from '../components/plan/PlanTemplatePicker.jsx';
import PlanEditor from '../components/plan/PlanEditor.jsx';
import PlanWizard from '../components/plan/PlanWizard.jsx';
import PlanOverview from '../components/plan/PlanOverview.jsx';
import PlanAdvancedImport from '../components/plan/PlanAdvancedImport.jsx';
import PlanPendingCard from '../components/plan/PlanPendingCard.jsx';
import PrioritiesDialog from '../components/plan/PrioritiesDialog.jsx';
import { loadDraft } from '../lib/planDraft.js';
import { invalidateSchedule, usePlanSchedule } from '../lib/usePlanSchedule.js';
import '../styles/plan.css';

const MODES = {
  overview: 'overview',
  wizard: 'wizard',
  picker: 'picker',
  editor: 'editor',
};

export default function Plan() {
  const queryClient = useQueryClient();
  const { data: plan, error: planError, isLoading } = useQuery({
    queryKey: ['plan'],
    queryFn: () => api.get('/plan'),
    retry: false,
  });
  // Vorgemerkter v2-Plan (startet später) — auch wenn GET /plan 404 liefert.
  const { schedule } = usePlanSchedule();
  const pending = schedule?.pending ?? null;

  const [mode, setMode] = useState(null);
  const [editorPlan, setEditorPlan] = useState(null);
  const [isEditingExisting, setIsEditingExisting] = useState(false);
  // v2-Bearbeitung: { planId, state } — gespeichert wird als neue Revision.
  const [editTarget, setEditTarget] = useState(null);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [successMessage, setSuccessMessage] = useState(null);

  const refreshPlan = () => Promise.all([queryClient.invalidateQueries({ queryKey: ['plan'] }), invalidateSchedule(queryClient)]);

  // Einstiege von außen: Folgeblock bearbeiten, Prioritäten aus einem Vorschlag.
  const [params, setParams] = useSearchParams();
  const [prioritiesOpen, setPrioritiesOpen] = useState(params.has('prioritaeten'));
  useEffect(() => {
    if (!params.size) return;
    const draft = params.has('entwurf') ? loadDraft()?.plan : null;
    if (draft) {
      setEditorPlan(draft);
      setIsEditingExisting(false);
      setMode(MODES.editor);
    }
    setParams({}, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const hasActivePlan = Boolean(plan);
  const activeMode = mode ?? (hasActivePlan ? MODES.overview : MODES.wizard);

  // POST /plan; ist schon ein Plan vorgemerkt (409), nach Rückfrage ersetzen.
  // null = Nutzer hat abgebrochen.
  const postPlan = async (planPayload, query = '') => {
    try {
      return await api.post(`/plan${query}`, planPayload);
    } catch (err) {
      const other = err.status === 409 ? err.data?.pending : null;
      if (!other) throw err;
      const confirmed = window.confirm(
        `Vorgemerkten Plan ersetzen?\n„${other.name}“ (Start ${formatPlanDate(other.start_date)}) wird verworfen.`
      );
      if (!confirmed) return null;
      return api.post(`/plan${query ? `${query}&` : '?'}replace=1`, planPayload);
    }
  };

  const resultMessage = (result, planPayload, fallback) => {
    if (result.unchanged || result.idempotent) return 'Keine Änderungen — der Plan ist unverändert.';
    if (result.state === 'pending') {
      return `Plan vorgemerkt — startet am ${formatPlanDate(planPayload.start_date)}. Bis dahin bleibt dein bisheriger Plan aktiv.`;
    }
    return fallback;
  };

  const handleSavePlan = async (planPayload) => {
    setSaving(true);
    setSuccessMessage(null);
    try {
      const query = planPayload.schema_version === 2 && editTarget ? `?revision_of=${editTarget.planId}` : '';
      const result = await postPlan(planPayload, query);
      if (!result) return;
      setSuccessMessage(resultMessage(result, planPayload, 'Plan erfolgreich gespeichert.'));
      setMode(MODES.overview);
      setEditorPlan(null);
      setIsEditingExisting(false);
      setEditTarget(null);
      await refreshPlan();
    } finally {
      setSaving(false);
    }
  };

  const handleImportPlan = async (planPayload) => {
    setImporting(true);
    setSuccessMessage(null);
    try {
      const result = await postPlan(planPayload);
      if (!result) return false;
      setSuccessMessage(resultMessage(result, planPayload, 'Plan erfolgreich importiert.'));
      setMode(MODES.overview);
      await refreshPlan();
      return true;
    } finally {
      setImporting(false);
    }
  };

  const openEditor = (target, planId, state) => {
    setEditorPlan(planId ? { ...clonePlan(target), plan_id: planId } : clonePlan(target));
    setEditTarget(target.schema_version === 2 ? { planId, state } : null);
    setIsEditingExisting(true);
    setMode(MODES.editor);
    setSuccessMessage(null);
  };

  const handleStartEdit = () => {
    if (!plan) return;
    openEditor(plan, plan.plan_id, 'active');
  };

  const handleEditPending = () => openEditor(pending.plan, pending.plan_id, 'pending');

  const handleDeletePending = async () => {
    await api.delete('/plan/pending');
    setSuccessMessage('Vormerkung gelöscht.');
    await refreshPlan();
  };

  const handleStartNew = () => {
    setMode(MODES.wizard);
    setEditorPlan(null);
    setIsEditingExisting(false);
    setEditTarget(null);
    setSuccessMessage(null);
  };

  const handleSelectTemplate = (templatePlan) => {
    setEditorPlan(templatePlan);
    setIsEditingExisting(false);
    setMode(MODES.editor);
  };

  const handleCancelEditor = () => {
    setEditorPlan(null);
    setIsEditingExisting(false);
    setEditTarget(null);
    setMode(hasActivePlan ? MODES.overview : MODES.wizard);
  };

  const handleRefineInEditor = (planPayload) => {
    setEditorPlan(planPayload);
    setIsEditingExisting(false);
    setEditTarget(null);
    setMode(MODES.editor);
  };

  return (
    <div className="wrap">
      <h2 style={{ margin: '16px 0 16px', fontSize: 28, fontWeight: 700, letterSpacing: '-0.02em', lineHeight: 1.15 }}>Plan</h2>

      {isLoading && (
        <p style={{ color: 'var(--muted)' }}>Plan wird geladen…</p>
      )}

      {planError && planError.status !== 404 && !isLoading && (
        <p style={{ color: 'var(--danger)' }}>Plan konnte nicht geladen werden.</p>
      )}

      {successMessage && (
        <div
          style={{
            marginBottom: 16,
            padding: '12px 16px',
            borderRadius: 14,
            background: 'var(--success-dim)',
            color: 'var(--success)',
            fontSize: 15,
            fontWeight: 500,
          }}
          role="status"
        >
          {successMessage}
        </div>
      )}

      {pending && (activeMode === MODES.overview || activeMode === MODES.wizard) && (
        <PlanPendingCard
          pending={pending}
          hasActivePlan={hasActivePlan}
          onEdit={handleEditPending}
          onDelete={handleDeletePending}
        />
      )}

      {activeMode === MODES.wizard && (
        <>
          {!hasActivePlan && !pending && (
            <p style={{ color: 'var(--muted)', fontSize: 15, margin: '0 0 16px' }}>Noch kein aktiver Plan — bau dir in ein paar Schritten einen.</p>
          )}
          <PlanWizard
            onSave={handleSavePlan}
            onRefine={handleRefineInEditor}
            onUseTemplate={() => setMode(MODES.picker)}
            onCancel={hasActivePlan ? () => setMode(MODES.overview) : undefined}
            saving={saving}
          />
        </>
      )}

      {activeMode === MODES.picker && (
        <PlanTemplatePicker
          templates={PLAN_TEMPLATES}
          onSelect={handleSelectTemplate}
          onBlank={() => setMode(MODES.wizard)}
        />
      )}

      {activeMode === MODES.editor && editorPlan && (
        <PlanEditor
          initialPlan={editorPlan}
          hasActivePlan={hasActivePlan}
          isEditingExisting={isEditingExisting}
          scheduleLocked={editTarget?.state === 'active'}
          onSave={handleSavePlan}
          onCancel={handleCancelEditor}
          saving={saving}
        />
      )}

      {activeMode === MODES.overview && plan && (
        <PlanOverview plan={plan} onEdit={handleStartEdit} onNewPlan={handleStartNew} onPriorities={schedule?.active ? () => setPrioritiesOpen(true) : null} />
      )}
      {prioritiesOpen && plan?.schema_version === 2 && <PrioritiesDialog plan={plan} onClose={() => setPrioritiesOpen(false)} />}

      {(activeMode === MODES.overview || activeMode === MODES.wizard) && (
        <PlanAdvancedImport
          hasActivePlan={hasActivePlan}
          onImport={handleImportPlan}
          importing={importing}
        />
      )}
    </div>
  );
}
