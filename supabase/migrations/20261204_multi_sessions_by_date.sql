-- ==============================================================================
-- Migration Multi-Sessions par Date & Lieu pour QuizMaster Pro
-- Projet: ncaahysqlobecigoaqna | Suffixe obligatoire: _quiz
-- ==============================================================================

-- 1. Colonnes de date et lieu sur sessions_quiz (indexées pour tri/filtrage)
ALTER TABLE public.sessions_quiz
    ADD COLUMN IF NOT EXISTS session_date TEXT,
    ADD COLUMN IF NOT EXISTS session_location TEXT;

CREATE INDEX IF NOT EXISTS idx_sessions_quiz_session_date
    ON public.sessions_quiz(session_date);

-- Remplir les métadonnées depuis le JSON state si déjà présentes
UPDATE public.sessions_quiz
SET
    session_date = COALESCE(session_date, state->>'sessionDate'),
    session_location = COALESCE(session_location, state->>'sessionLocation')
WHERE session_date IS NULL OR session_location IS NULL;

-- 2. Colonnes d'isolation par session sur history_quiz
ALTER TABLE public.history_quiz
    ADD COLUMN IF NOT EXISTS session_id TEXT NOT NULL DEFAULT 'default',
    ADD COLUMN IF NOT EXISTS session_date TEXT,
    ADD COLUMN IF NOT EXISTS session_location TEXT;

CREATE INDEX IF NOT EXISTS idx_history_quiz_session_id
    ON public.history_quiz(session_id);

CREATE INDEX IF NOT EXISTS idx_history_quiz_session_date
    ON public.history_quiz(session_date);

-- Rattraper d'éventuelles lignes créées avant migration avec le préfixe <sessionId>::
UPDATE public.history_quiz
SET session_id = split_part(id, '::', 1)
WHERE id LIKE '%::%' AND (session_id IS NULL OR session_id = 'default');
