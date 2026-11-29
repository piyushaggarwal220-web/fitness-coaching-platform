-- Clients no longer insert check-ins directly.
-- POST /api/checkin/submit validates the form, sets client_id to the signed-in user, and writes the row with the
-- service role. A direct insert from the client would skip those checks.
-- NOT APPLIED YET: apply to the live project only after review.

DROP POLICY IF EXISTS "Clients can insert own checkins" ON checkins;
