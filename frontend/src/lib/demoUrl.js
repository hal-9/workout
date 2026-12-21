/** YouTube-Suche statt Embed — kein externes Skript, keine CSP-Probleme. */
export function demoSearchUrl(exercise) {
  const query = exercise?.video_query?.trim() || `${exercise?.name ?? ''} Technik`;
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
}
