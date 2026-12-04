-- One fresh disposable database; all rows are invented test inputs.
\set ON_ERROR_STOP on
\ir ../synthetic-bootstrap.sql
\ir synthetic-column-prerequisites.sql
\ir ../PROPOSAL-up.sql
\ir ../../../release/production-cutover/LOGOS-up.sql
\ir ../../../release/lean-tiers/LEAN-TIERS-up.sql
\ir ../../../release/capacity3/CAPACITY3-up.sql
\ir ../../../release/odds-display/ODDS-DISPLAY-up.sql
\ir ../../../release/leans-cap/LEANS-CAP-up.sql
\ir ../../../release/board-information/VERSIONED-DELIVERY-up.sql
\ir seed.sql
