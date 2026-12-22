import { recoveryOffer } from 'shared/recovery';

/** Hinweise zur Tagesform — feste Regeln, nur Angebote, keine KI. */
export function readinessAdaptations(readiness) {
  if (!readiness) return null;
  const { light, reasons, pain } = recoveryOffer(readiness);
  const hints = [];
  if (pain) hints.push('Bei Schmerzen die Übung stoppen, tauschen oder überspringen');
  if (light) hints.push(`${reasons.join(' und ')}, leicht trainieren ist in Ordnung`);
  if (readiness.time_available_min && readiness.time_available_min <= 45) hints.push('Wenig Zeit, die Einheit lässt sich kürzen');
  return hints.length ? hints : ['Alles bereit'];
}
