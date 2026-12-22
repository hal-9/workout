import { Suspense, lazy, useEffect, useRef } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from './api.js';
import { cacheSet, cachedFallback } from './lib/offlineCache.js';
import BottomNav from './components/BottomNav.jsx';
import Header from './components/Header.jsx';
import OfflineIndicator from './components/OfflineIndicator.jsx';
import LoadingScreen from './components/ui/LoadingScreen.jsx';
import { hideSplash } from './lib/splash.js';
import { setQueueUser } from './offlineQueue.js';
import Heute from './screens/Heute.jsx';

// Nur Heute (der Gym-Screen) ist im Start-Bundle; der Rest lädt beim ersten Besuch.
const Login = lazy(() => import('./screens/Login.jsx'));
const Register = lazy(() => import('./screens/Register.jsx'));
const Onboarding = lazy(() => import('./screens/Onboarding.jsx'));
const Plan = lazy(() => import('./screens/Plan.jsx'));
const Fortschritt = lazy(() => import('./screens/Fortschritt.jsx'));
const Freunde = lazy(() => import('./screens/Freunde.jsx'));
const Kalender = lazy(() => import('./screens/Kalender.jsx'));
const Woche = lazy(() => import('./screens/Woche.jsx'));
const Mahlzeiten = lazy(() => import('./screens/Mahlzeiten.jsx'));
const Auswertung = lazy(() => import('./screens/Auswertung.jsx'));

// Kalibrierseite für die Muskelzonen — nur im Dev-Server, nie im Build.
const MuscleDev = import.meta.env.DEV ? lazy(() => import('./screens/MuscleDev.jsx')) : null;
const CoachDev = import.meta.env.DEV ? lazy(() => import('./screens/CoachDev.jsx')) : null;

function useMe() {
  const query = useQuery({
    queryKey: ['me'],
    queryFn: () => api.get('/me'),
    retry: false,
  });

  useEffect(() => {
    if (query.data) cacheSet('me', query.data);
  }, [query.data]);

  // Kaltstart ohne Netz: die letzte bekannte Anmeldung zählt. Bei 401 nicht —
  // dann hat der Server widersprochen und der Cache ist ohnehin geräumt.
  const cached = cachedFallback(query, 'me');
  const data = query.data ?? cached;
  // Im Render statt im Effect: Kinder-Effects (OfflineIndicator-Sync) laufen
  // vor denen des Elternteils und müssen den Account schon kennen.
  setQueueUser(data?.id);
  return { ...query, data, isLoading: query.isLoading && !cached, isError: query.isError && !cached };
}

function AuthGuard({ children }) {
  const { data: me, isLoading, isError } = useMe();

  if (isLoading) {
    return (
      <main>
        <LoadingScreen label="Session wird geladen…" />
      </main>
    );
  }
  if (isError || !me) return <Navigate to="/login" replace />;
  if (!me.onboarded) return <Navigate to="/willkommen" replace />;

  return (
  <>
    <Header />
    <OfflineIndicator />
    <main className="app-shell">
      <Suspense fallback={<LoadingScreen />}>{children}</Suspense>
    </main>
    <BottomNav />
  </>
  );
}

function OnboardingRoute() {
  const { data: me, isLoading, isError } = useMe();
  const wasOnboarded = useRef(null);

  if (isLoading) {
    return (
      <main>
        <LoadingScreen />
      </main>
    );
  }
  if (isError || !me) return <Navigate to="/login" replace />;
  if (wasOnboarded.current === null) wasOnboarded.current = me.onboarded;
  if (wasOnboarded.current) return <Navigate to="/heute" replace />;

  return <Onboarding />;
}

export default function App() {
  // Splash bleibt, bis klar ist, ob jemand angemeldet ist — kein Flackern dazwischen.
  const { isLoading } = useMe();
  useEffect(() => {
    if (!isLoading) hideSplash();
  }, [isLoading]);

  return (
    <Suspense fallback={null}>
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/registrieren" element={<Register />} />
      <Route path="/willkommen" element={<OnboardingRoute />} />
      <Route path="/heute" element={<AuthGuard><Heute /></AuthGuard>} />
      <Route path="/plan" element={<AuthGuard><Plan /></AuthGuard>} />
      <Route path="/fortschritt" element={<AuthGuard><Fortschritt /></AuthGuard>} />
      <Route path="/freunde" element={<AuthGuard><Freunde /></AuthGuard>} />
      <Route path="/kalender" element={<AuthGuard><Kalender /></AuthGuard>} />
      <Route path="/woche" element={<AuthGuard><Woche /></AuthGuard>} />
      <Route path="/mahlzeiten" element={<AuthGuard><Mahlzeiten /></AuthGuard>} />
      <Route path="/session/:id/auswertung" element={<AuthGuard><Auswertung /></AuthGuard>} />
      {MuscleDev && (
        <Route path="/dev/muskeln" element={<Suspense fallback={null}><MuscleDev /></Suspense>} />
      )}
      {CoachDev && (
        <Route path="/dev/coach" element={<Suspense fallback={null}><CoachDev /></Suspense>} />
      )}
      <Route path="*" element={<Navigate to="/heute" replace />} />
    </Routes>
    </Suspense>
  );
}
