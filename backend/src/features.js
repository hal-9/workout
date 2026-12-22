// Schalter für neue Integrationen: FEATURE_<NAME>=off sperrt neue Schreibzugriffe
// serverseitig; gespeicherte Daten bleiben lesbar, exportierbar und löschbar.
export const FEATURES = ['health_import', 'coaching', 'challenges'];

export const featureEnabled = (name) => process.env[`FEATURE_${name.toUpperCase()}`] !== 'off';

export const featureFlags = () => Object.fromEntries(FEATURES.map((name) => [name, featureEnabled(name)]));

export function requireFeature(name) {
  return (_req, res, next) => (featureEnabled(name) ? next() : res.status(503).json({ error: 'feature disabled', feature: name }));
}
