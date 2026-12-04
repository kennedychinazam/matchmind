-- Disposable synthetic fixture adapter. Read-only MM-04 Q1 type provenance accompanies this file.
BEGIN;
ALTER TABLE public.fixtures
  ADD COLUMN home_logo text,
  ADD COLUMN away_logo text,
  ADD COLUMN llogo text;
ALTER TABLE public.odds_snapshots
  ADD COLUMN mins_to_kick integer,
  ADD COLUMN h numeric,
  ADD COLUMN d numeric,
  ADD COLUMN a numeric,
  ADD COLUMN o15 numeric,
  ADD COLUMN u15 numeric,
  ADD COLUMN o25 numeric,
  ADD COLUMN u25 numeric,
  ADD COLUMN o35 numeric,
  ADD COLUMN u35 numeric,
  ADD COLUMN bttsy numeric,
  ADD COLUMN bttsn numeric,
  ADD COLUMN dc1x numeric,
  ADD COLUMN dc12 numeric,
  ADD COLUMN dcx2 numeric,
  ADD COLUMN dnbh numeric,
  ADD COLUMN dnba numeric;
COMMIT;
