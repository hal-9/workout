import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { planSlots, scheduleAt } from 'shared';
import { ToastProvider } from '../context/ToastContext.jsx';
import { pickSlot } from '../lib/planV2Today.js';
import Fortschritt from './Fortschritt.jsx';
import Kalender from './Kalender.jsx';

// P1.2 Regression: Dienstag, 29.12.2026 mittags in Berlin, keine Sessions.
// Heute, Kalender und Fortschritt müssen denselben nächsten Termin zeigen.
const plan = JSON.parse(readFileSync(new URL('../../../backend/test/fixtures/foundation.v2.json', import.meta.url), 'utf8'));
const today = '2026-12-29';

function schedule() {
  const slots = planSlots(plan).map((s) => {
    const day = plan.days.find((d) => d.key === s.day_key);
    return { ...s, name: day.name, focus: day.focus, weekday: day.weekday, minutes: day.minutes, status: 'open', session_id: null, mode: null, finished_at: null };
  });
  const view = { name: plan.name, start_date: plan.start_date, weeks: plan.weeks, timezone: plan.timezone, slots, pauses: [], checkpoints: [], user_state: {} };
  return { today, active_schema_version: 2, active: scheduleAt(view, today), pending: null };
}

function render(node) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['plan'], { ...plan, plan_id: 1 });
  client.setQueryData(['plan-schedule'], schedule());
  client.setQueryData(['me'], { id: 1, name: 'test' });
  client.setQueryData(['sessions-range', '2026-12-28'], { sessions: [] });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter>{node}</MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>
  );
}

const rows = (html) => [...html.matchAll(/<li[^>]*>(.*?)<\/li>/gs)].map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());

describe('P1.2 eine Terminlogik', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-29T11:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('Heute: Dienstag Ausdauer, Montag bleibt über die Terminauswahl erreichbar', () => {
    const { active } = schedule();
    expect(pickSlot(active, null)).toEqual({ date: today, day_key: 'ausdauer' });
    expect(active.week_slots[0]).toMatchObject({ day_key: 'kraft', status: 'open' });
  });

  it('Kalender: Montag bleibt am Montag, Dienstag ist als Nächstes dran', () => {
    const days = rows(render(<Kalender />));
    expect(days[0]).toContain('Ganzkörper A');
    expect(days[0]).not.toContain('Als Nächstes');
    expect(days[1]).toContain('Ausdauer und Beweglichkeit');
    expect(days[1]).toContain('Als Nächstes');
    expect(days[2]).toContain('Pause');
  });

  it('Fortschritt: derselbe Termin und genau ein Wochenzähler', () => {
    const text = render(<Fortschritt />).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Heute · Ausdauer und Beweglichkeit');
    expect(text.match(/0\/4|0 von 4/g)).toHaveLength(1);
  });
});
