# Running Supabase on a Raspberry Pi

Self-host Supabase on your Pi so the SupersellScanner app talks to a server you
own instead of the hosted cloud project. Works on a Raspberry Pi 4 (4GB RAM) or
newer with **Raspberry Pi OS 64-bit** (Bookworm or later).

> Minimum supported spec is 4GB RAM. All Supabase images ship `arm64` builds,
> so no emulation is needed.

## What you get

- Full Supabase stack in Docker: Postgres, Auth (GoTrue), PostgREST API,
  Studio dashboard, Realtime, Storage, Edge Functions, and Kong as the API
  gateway.
- The scanner app only needs **Postgres + Auth + PostgREST**; the rest can be
  trimmed from `docker-compose.yml` later to save RAM.

## Live deployment (this Pi)

The instance at `192.168.1.22` was installed with these customisations:

| Setting | Value | Why |
| --- | --- | --- |
| API gateway | **Kong** on port **8001** | Envoy's TCMalloc crashed on the Pi; port 8000 is used by Azuracast |
| HTTPS listener | `KONG_HTTPS_PORT=8444` | 8443 was already taken on the Pi |
| Public URL | `http://192.168.1.22:8001` | set in `.env` (`SUPABASE_PUBLIC_URL`, `API_EXTERNAL_URL`) |
| Email | `ENABLE_EMAIL_AUTOCONFIRM=true` | no SMTP server → sign-ups auto-confirm |
| Destroyed service | `imgproxy` removed from `docker-compose.yml` | its binary crashed on this kernel and the app never uses image transforms |
| Publishable key | from `sh run.sh secrets` (`SUPABASE_PUBLISHABLE_KEY`) | already wired into `App.js` |

Dashboard: `http://192.168.1.22:8001` (basic-auth `supabase` / `DASHBOARD_PASSWORD` in `.env`).

To refresh the rest from a fresh checkout, the steps below still apply, but
remember to repeat the gateway/port customisations after any `sh run.sh update`.

## 1. Prep the Pi

1. Flash 64-bit Raspberry Pi OS and boot it.
2. Connect it to the same Wi-Fi/LAN as your phone.
3. Find its IP (`hostname -I`) — you'll need it a few times below.
4. (Recommended) Enable a bigger swap file if you only have 4GB RAM:

   ```bash
   sudo nano /etc/dphys-swapfile      # set CONF_SWAPSIZE=1024
   sudo systemctl restart dphys-swapfile
   ```

## 2. Install Supabase

Copy `setup-pi.sh` to the Pi (e.g. from this folder: `scp pi/setup-pi.sh pi@<pi-ip>:~`) and run it:

```bash
bash ~/setup-pi.sh
```

`setup-pi.sh` checks the CPU architecture, installs `git`/`curl`, then runs the
official Supabase self-host installer ([supabase.link/setup.sh](https://supabase.link/setup.sh)),
which installs Docker, generates all secrets and keys, and prompts for URLs.

Use your Pi's LAN IP when prompted, e.g.:

- `SUPABASE_PUBLIC_URL`: `http://192.168.1.22:8000`
- `API_EXTERNAL_URL`: `http://192.168.1.22:8000/auth/v1`
- `SITE_URL`: `http://192.168.1.22`

Then start everything:

```bash
cd ~/supabase-project
sh run.sh start            # docker compose up -d --wait
docker compose ps          # wait until all services are healthy
```

### If port 8000 is taken (common on a busy Pi)

Set the gateway port and regenerate:

```bash
cd ~/supabase-project
sed -i 's|^API_GW_HTTP_PORT=.*|API_GW_HTTP_PORT=8001|; s|^KONG_HTTP_PORT=.*|KONG_HTTP_PORT=8001|' .env
sed -i 's|^SUPABASE_PUBLIC_URL=.*|SUPABASE_PUBLIC_URL=http://<pi-ip>:8001|' .env
sed -i 's|^API_EXTERNAL_URL=.*|API_EXTERNAL_URL=http://<pi-ip>:8001/auth/v1|' .env
sh run.sh start
```

### If the default Envoy gateway crashes

Envoy's allocator can fail on constrained Pi setups (`MmapAligned() failed`,
restart loop). Switch to the official Kong gateway, which is lighter:

```bash
cd ~/supabase-project
sh run.sh config add kong
# free port 8443 is also usually needed:
echo 'KONG_HTTPS_PORT=8444' >> .env
sh run.sh start
```

## 3. Save your credentials

```bash
cd ~/supabase-project
sh run.sh secrets
```

Write down:

- `SUPABASE_PUBLIC_URL` → becomes `SUPABASE_URL` in the app
- `SUPABASE_PUBLISHABLE_KEY` → becomes `SUPABASE_ANON_KEY` in the app
- Dashboard username + `DASHBOARD_PASSWORD` → for Studio login

## 4. Create the app tables

Open Studio at `http://<pi-ip>:8001` (log in with the dashboard creds), go to
**SQL Editor**, paste the whole contents of [`init.sql`](./init.sql), and hit
**Run**. This creates the `inventory` and `subscriptions` tables with RLS
policies matching how the app currently works (any signed-in user may read and
write inventory). (If you kept the default port, use `:8000` instead.)

Quick smoke test from any terminal once the containers are up:

```bash
curl http://<pi-ip>:8001/rest/v1/inventory -H "apikey: <SUPABASE_PUBLISHABLE_KEY>"
```

## 5. Point the app at the Pi

In `App.js`:

```js
const SUPABASE_URL = 'http://192.168.1.22:8001';          // your Pi's IP + gateway port
const SUPABASE_ANON_KEY = 'sb_publishable_...';            // from sh run.sh secrets
```

Reload the app. Sign up as usual, and Vault/Sell now hit your Pi.

### Android clears HTTP on non-https URLs

Since the Pi serves `http://` (no TLS), Android releases block cleartext. Two
easy workarounds:

- **Expo Go** — already allows cleartext, works out of the box.
- **Production APK** — when you rebuild, allow cleartext by setting
  `android:usesCleartextTraffic="true"` on the `<application>` tag in
  `android/app/src/main/AndroidManifest.xml` (or add the `expo-build-properties`
  plugin with `usesCleartextTraffic: true` in `app.json`).

For HTTPS later, put Caddy or Nginx in front of the gateway port (see the
[Supabase proxy guide](https://supabase.com/docs/guides/self-hosting/self-hosted-proxy-https)).

## 6. (Optional) Trim services to save RAM

On a 4GB Pi you can drop services the scanner never uses. In
`~/supabase-project/docker-compose.yml`, comment out (and remove their
`depends_on` references / gateway routes):
`storage`, `imgproxy`, `functions`, and optionally `realtime` and `studio`.
(`imgproxy` is already removed on this Pi — its binary crashes on the Pi's
kernel and the app stores photos on-device, not in Storage.)
Then `sh run.sh recreate`.

## Useful commands (run from `~/supabase-project`)

| Command                      | What it does                          |
| ---------------------------- | ------------------------------------- |
| `sh run.sh start` / `stop`   | Start / stop the whole stack          |
| `sh run.sh restart <svc>`    | Restart one service                   |
| `sh run.sh secrets`          | Print credentials                     |
| `sh run.sh logs <svc>`       | Follow a service's logs               |
| `sh run.sh update`           | Update to the latest release          |
| `sh reset.sh`                | **Destroys all data** + resets `.env` |

## Troubleshooting

- **Service not healthy** → `sh run.sh logs <service>` and check
  `docker compose ps`.
- **Pi feels slow / OOM** → enable swap (step 1), then trim services (step 6).
- **Phone can't reach the Pi** → both devices must be on the same network, and
  the Pi's firewall must allow the gateway port (8001 here).
- **401/403 from the app** → the `SUPABASE_ANON_KEY` in `App.js` must equal
  `SUPABASE_PUBLISHABLE_KEY` from `sh run.sh secrets`.
- **Rows returned as strings for price** → keep `price` as `DOUBLE PRECISION`
  (already set in `init.sql`); `toFixed()` needs a number, not text.