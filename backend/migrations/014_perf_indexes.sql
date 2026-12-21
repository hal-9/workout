CREATE INDEX IF NOT EXISTS idx_sessions_user_status_finished
  ON sessions (user_id, status, finished_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_user_status_started
  ON sessions (user_id, status, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_plans_user_active
  ON plans (user_id, active);
CREATE INDEX IF NOT EXISTS idx_set_logs_exercise_session
  ON set_logs (exercise_id, session_id);
CREATE INDEX IF NOT EXISTS idx_max_tests_user
  ON max_tests (user_id);
