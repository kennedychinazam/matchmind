# Versioned display HTTP regression

The suite checks real PostgREST responses from an independently owned disposable database and API. Run all commands inside their isolated network namespace, with the API bound to `127.0.0.1:3000`. The tests use invented fixtures. The runner makes anonymous reads and emits only HTTP status, error code and RPC name.

From the repository root, initialize a fresh disposable PostgreSQL 16.6 database with this psql script. Use a session already connected to that database.

```text
\i backend/fixture-delivery/versioned-http/setup.sql
```

Start PostgREST with the public schema, anonymous role `anon`, and the synthetic `authenticator` database login. Run the phases in order.

1. Run `node backend/fixture-delivery/versioned-http/display-http.mjs present --loopback`. It checks both envelopes, public Lean and odds projections, and raw odds access.
2. Apply `deny.sql` from this directory in the disposable database. Run the same command using `denied`. It requires SQLSTATE `42501` over HTTP.
3. Apply `restore.sql`, then `drop-v2.sql`. Wait for PostgREST's schema reload. Run the command using `missing`. It requires HTTP 404 with code `PGRST202` for v2 and a successful v1 read.

The direct mode tests transport contracts without an HTML artifact. To also exercise the released-assignment candidate's actual fallback, append the path to its hash-verified HTML. The candidate loader extracts its display reader, deadline, account guards and schema validator. The `denied` phase then requires a single v2 call and an empty screen cache. The `missing` phase requires exactly v2 followed by v1. A caller supervising HTTP from outside the network namespace can select `--stdio` instead of `--loopback`. In this mode the runner emits one JSON request per line and expects a reply containing `status` and parsed JSON `body` on stdin.

The caller owns database/API startup, readiness, teardown, and exclusive execution. Dispose of the synthetic database after the missing-function check.
