# Local runtime, set up by hand

This page is for a Linux machine set up by hand: Teiresias run from a checkout under systemd, with PostgreSQL and pgvector on the same machine, image files in a folder, the HTTP/MCP router and dashboard in one service, and the scheduled daemon tick in a timer, behind an authenticated HTTPS door. The names below (`teiresias-local.service`, `teiresias-daemon.timer`, `/etc/teiresias`, `/var/lib/teiresias`, `/opt/teiresias`) are placeholders: use your own where you set one up.

**Self-hosting on your own computer is the `teiresias` command** (`init`, `start`, `stop`, `status`, `doctor`, `backup`, `restore`, `service`): it makes and runs its own Postgres, serves the dashboard and runs the half-hourly tick in the same process. See `docs/install.md`. The rest of this page, the systemd units and the two root-owned env files, is the way a server that is set up by hand runs (`npm run local:start` and `npm run local:daemon`).

## Canonical ownership

| Concern | Canonical owner |
|---|---|
| Relational data | Local PostgreSQL, one database and role per Mind |
| Vector data | pgvector in each Mind's PostgreSQL database |
| Images | `/var/lib/teiresias/images/<tenant>/` |
| HTTP, MCP, and dashboard | `teiresias-local.service` |
| Scheduled cognition | `teiresias-daemon.timer` and `teiresias-daemon.service` |
| Public ingress | Authenticated tunnel/reverse proxy to `127.0.0.1:8797` |
| Embeddings | Cloudflare Workers AI EmbeddingGemma, selected per Mind |
| Reflection and consolidation text | Workers AI over REST |
| Dream composition voice | Workers AI over REST |

The provider APIs above are model seams, not storage or runtime owners.

## Runtime shape

```text
HTTPS tunnel -> 127.0.0.1:8797 -> HTTP/MCP router
                                  -> local PostgreSQL/pgvector
                                  -> /var/lib/teiresias/images/<tenant>
systemd timer -> scheduled handler -> every configured tenant
```

Connector URLs retain the `/mcp/<connector-secret>` shape. PostgreSQL is loopback-only and is never exposed through the tunnel.

## Configuration

Two root-owned files are loaded by systemd:

- `/etc/teiresias/postgres-tenants.env` — local database/user/password triplets.
- `/etc/teiresias/runtime.env` — listener, roster, connector secrets, and provider keys.

Use `config/local.env.example` for `runtime.env` and `config/postgres-tenants.env.example` for the database triplets. Keep both installed files mode `0600`; never commit populated values.

```bash
sudo install -d -o root -g root -m 0700 /etc/teiresias
sudo install -o root -g root -m 0600 config/local.env.example /etc/teiresias/runtime.env
sudo install -o root -g root -m 0600 config/postgres-tenants.env.example /etc/teiresias/postgres-tenants.env
```

Edit the installed copies through the host's secret-management boundary; the committed examples intentionally contain no credentials.

`TENANT_SLUGS` names the tenants other than the base mind. Each listed slug needs:

- `MIND_<SLUG>_DATABASE`, `MIND_<SLUG>_USER`, `MIND_<SLUG>_PASSWORD`
- `<SLUG>_MIND_API_KEY`
- optionally `<SLUG>_MCP_CONNECTOR_SECRET`

The base mind (the house's first mind) is named by `BASE_MIND_SLUG`; the server does not start without it. It uses `MIND_<BASE>_DATABASE`, `MIND_<BASE>_USER` and `MIND_<BASE>_PASSWORD` (for `WREN`, `MIND_WREN_DATABASE` and so on), plus the unprefixed `MIND_API_KEY` and `MCP_CONNECTOR_SECRET`, whatever it is called.

Tenant lifecycle is deliberately a host operation. There is no HTTP endpoint that creates, destroys, or releases a Mind. Add or remove a tenant only with a reviewed database, filesystem, secret, and roster change plus a verified backup.

### PostgreSQL bootstrap

**A new mind is onboarded with `scripts/maintenance/onboard-mind.ts`**, following `docs/runbooks/onboard-a-mind.md`: it makes the role (with a password it generates and never prints), the database, `vector`, every migration applied by logging in as the role, the mind's first `mind_settings` rows, the env lines and the roster, and runs the privilege check. Don't do those steps by hand for a new mind.

The manual form below is kept for rebuilding the base mind or a restore. For each Mind, create one login role and one database owned by that role. Keep PostgreSQL bound to loopback. Run the migrations against each new database with the runner before adding the slug to `TENANT_SLUGS` (the server also runs them, for every mind in its roster, each time it starts, and does not start if one fails):

```bash
# Example names only; choose the role/database named in postgres-tenants.env.
sudo -u postgres createuser --pwprompt mind_wren_app
sudo -u postgres createdb --owner=mind_wren_app mind_wren
sudo -u postgres psql -v ON_ERROR_STOP=1 -d mind_wren \
  -c 'CREATE EXTENSION IF NOT EXISTS vector'
# The runner applies migrations/postgres in order as the application role and records them in schema_migrations.
read -rs PGPASSWORD && export PGPASSWORD   # the role's password, not kept in shell history
PG_URL=postgresql://mind_wren_app@127.0.0.1/mind_wren npm run migrate
```

Set the role password in PostgreSQL and the matching `MIND_<SLUG>_PASSWORD` in `/etc/teiresias/postgres-tenants.env` without placing it in shell history. Before enabling services, connect as the application role and verify `SELECT 1`, confirm the `vector` extension is present, and read from a migrated table.

## Development and verification

```bash
npm ci
npm --prefix dashboard ci
node --version  # must satisfy package.json engines.node
npm run typecheck
npm test
npm run build
npm run local:start
npm run local:daemon
```

For dashboard development, Vite proxies `/api` to `http://127.0.0.1:8797` by default. Set `MIND_PROXY` only when targeting another verified runtime.

Verify the loopback service before testing a public door:

```bash
curl -fsS http://127.0.0.1:8797/health
curl -fsS http://127.0.0.1:8797/mcp/<connector-secret>
```

For release acceptance, also exercise:

1. MCP initialize and `tools/list`
2. one authenticated backend read per major tool family
3. a tagged disposable write/read/delete round trip
4. a known-anchor vector search
5. each tenant's images folder present and writable by the service (the image tool is removed; the folder keeps stored pictures)
6. one daemon tick with non-zero failure propagation
7. service restart and listener ownership
8. cross-tenant isolation

## Systemd

Two services and a timer, installed under `/etc/systemd/system/`. These are examples; change the names, the account and `WorkingDirectory` to your own.

`teiresias-local.service`, the persistent HTTP/MCP/dashboard service:

```ini
[Unit]
Description=Teiresias local server (HTTP, MCP and dashboard)
After=network-online.target postgresql.service
Wants=network-online.target
Requires=postgresql.service

[Service]
Type=simple
User=teiresias
Group=teiresias
WorkingDirectory=/opt/teiresias
Environment=NODE_ENV=production
EnvironmentFile=/etc/teiresias/postgres-tenants.env
EnvironmentFile=/etc/teiresias/runtime.env
ExecStart=/usr/bin/npm run local:start
Restart=on-failure
RestartSec=5
TimeoutStartSec=60
TimeoutStopSec=30
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=read-only
ReadWritePaths=/var/lib/teiresias
CapabilityBoundingSet=
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6

[Install]
WantedBy=multi-user.target
```

`teiresias-daemon.service`, one scheduled tick (the same hardening lines as above; `Type=oneshot`, `After=postgresql.service teiresias-local.service`, `ExecStart=/usr/bin/npm run local:daemon`, `TimeoutStartSec=20min`), and `teiresias-daemon.timer`, the 30-minute cadence:

```ini
[Unit]
Description=Run the Teiresias daemon every 30 minutes

[Timer]
OnCalendar=*:0/30
AccuracySec=1min
Unit=teiresias-daemon.service

[Install]
WantedBy=timers.target
```

Create a dedicated non-login account before installing the units:

```bash
id teiresias >/dev/null 2>&1 || \
sudo useradd --system --home-dir /var/lib/teiresias --shell /usr/sbin/nologin teiresias
sudo install -d -o teiresias -g teiresias -m 0700 /var/lib/teiresias
```

Install units only after the environment files exist and the account can read the checkout, connect to the tenant databases, and write `/var/lib/teiresias`:

```bash
sudo -u teiresias test -r /opt/teiresias/package.json
sudo systemctl daemon-reload
sudo systemctl enable --now teiresias-local.service teiresias-daemon.timer
sudo systemctl start teiresias-daemon.service
sudo systemctl --no-pager --full status teiresias-local.service teiresias-daemon.service teiresias-daemon.timer
```

Then verify listener ownership, `/health`, an authenticated backend read, and `journalctl -u teiresias-daemon.service`. A successful oneshot means every registered scheduled promise fulfilled; logged tenant failures propagate to systemd as a failed run.

## External model seams

- `src/local/workers-ai.ts` calls Workers AI over REST with `CF_ACCOUNT_ID` and `CF_API_TOKEN` (Workers AI: Read) for embeddings, reflection, consolidation and dream composition. If unavailable, text passes fail explicitly and the night retains its template dream.
- A new mind is onboarded with `embedding_provider = "workers-gemma-2"` (EmbeddingGemma 2), and a missing provider setting selects it too; a mind set to `"workers"` stays on the 300m model until it is moved (`teiresias embedder move`). An unrecognized setting refuses embedding. See `docs/embedders.md`.
- When Workers AI does not answer (a timeout, a 5xx, no connection), embedding calls in that process fail at once for 60 seconds, a tool call has 25 seconds of embedding time in all, and the daemon's embedding backfill stops for the tick at the first failure; the rows wait and are embedded on a later tick. The dream voice has a 120 second deadline.
- Database timeouts: every connection is sent `statement_timeout` (30 s) and `idle_in_transaction_session_timeout` (60 s). `PG_STATEMENT_TIMEOUT_MS` and `PG_IDLE_IN_TRANSACTION_TIMEOUT_MS` (milliseconds, 0 for none) change them for a deployment. The nightly audits run on a session of their own with five minutes a statement, and the maintenance scripts with none.
- Embeddings are 768-dimensional but model-specific: changing providers requires a deliberate re-embedding migration. Never relabel vectors of one model as another's.
- Future decision models belong behind a separate typed decision-provider interface. They must not be coupled to embeddings, storage, or tenant routing.

## Backups

Keep verified off-host backups of:

- every tenant database in a restorable PostgreSQL format (`pg_dump -Fc`);
- each tenant image directory including metadata sidecars;
- the two systemd environment files through a secret-safe encrypted channel;
- the Git repository and exact deployed commit.

A backup is accepted only after checksum verification and at least one test restore. A server that runs from the installed `teiresias` command has `teiresias backup` and `teiresias restore` for this (`docs/install.md`).

If you reach the dashboard over Tailscale, serve it on the loopback port (`tailscale serve` to 8797); the admin pages are gated by `ADMIN_KEY`.
