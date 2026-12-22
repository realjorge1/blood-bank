CREATE TABLE planning_runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 facility_id uuid NOT NULL REFERENCES facilities(id),
 user_id uuid NOT NULL REFERENCES users(id),
 saved_at timestamptz NOT NULL DEFAULT now(),
 scenario jsonb NOT NULL
);
CREATE INDEX planning_runs_recent ON planning_runs(facility_id,user_id,saved_at DESC);
ALTER TABLE planning_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE planning_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY personal_runs ON planning_runs FOR ALL
 USING (facility_id=app.current_facility_id() AND user_id=app.current_user_id())
 WITH CHECK (facility_id=app.current_facility_id() AND user_id=app.current_user_id());
GRANT SELECT, INSERT ON planning_runs TO haemos_app;
