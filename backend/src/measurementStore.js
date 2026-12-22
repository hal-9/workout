/**
 * Upsert eines Messtags: nur gesendete Felder ändern sich, null löscht. Ein Tag
 * ohne Werte verschwindet. `fields` sind geprüfte Spaltennamen (Zod-Schema).
 */
export function saveMeasurement(db, userId, date, values) {
  const sent = Object.keys(values).filter((f) => values[f] !== undefined);
  return db.transaction(() => {
    db.prepare('INSERT OR IGNORE INTO measurements (user_id, local_date) VALUES (?, ?)').run(userId, date);
    if (sent.length) {
      db.prepare(
        `UPDATE measurements SET ${sent.map((f) => `${f} = ?`).join(', ')}, updated_at = datetime('now')
         WHERE user_id = ? AND local_date = ?`
      ).run(...sent.map((f) => values[f]), userId, date);
    }
    const { user_id: _user, updated_at: _at, ...row } = db
      .prepare('SELECT * FROM measurements WHERE user_id = ? AND local_date = ?')
      .get(userId, date);
    if (Object.entries(row).every(([key, value]) => key === 'local_date' || value === null)) {
      db.prepare('DELETE FROM measurements WHERE user_id = ? AND local_date = ?').run(userId, date);
      return null;
    }
    return row;
  })();
}
