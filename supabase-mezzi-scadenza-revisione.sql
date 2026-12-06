-- Scadenza revisione dei mezzi
-- Esegui in Supabase → SQL Editor (una sola volta).
-- Dopo questo comando, in Elenco mezzi compare il campo SCADENZA REVISIONE.

ALTER TABLE public."Automezzi_Supa"
    ADD COLUMN IF NOT EXISTS "Scadenza_Revisione" date;
