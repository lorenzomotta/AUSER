-- Mezzo usato sul servizio già eseguito
-- Esegui in Supabase → SQL Editor (una sola volta).
-- Dopo questo comando, la scheda servizio può ricordare
-- numero, marca, modello e targa anche se il mezzo viene eliminato.

ALTER TABLE public."Servizi_supa"
    ADD COLUMN IF NOT EXISTS "Mezzo_Numero" text,
    ADD COLUMN IF NOT EXISTS "Mezzo_Marca" text,
    ADD COLUMN IF NOT EXISTS "Mezzo_Modello" text,
    ADD COLUMN IF NOT EXISTS "Mezzo_Targa" text;
