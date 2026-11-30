# cwm.conf reference

`cwm.conf` is a plain JSON object. Any key below can be added to it —
values are read as strings. After editing, restart the server.

Where the server keeps its files:

| | Portable (tar.gz / zip) | Linux rpm | Windows setup |
|---|---|---|---|
| Program | the extracted folder | `/opt/cubrid-admin` | `C:\Program Files\CUBRID Admin Server` |
| `cwm.conf` | `conf/cwm.conf` next to the executable | `/etc/cubrid-admin/cwm.conf` | `%ProgramData%\CUBRID Admin Server\conf\cwm.conf` |
| `cwm-vault/`, data, `ssl/` | next to the executable | `/var/lib/cubrid-admin` | `%ProgramData%\CUBRID Admin Server` |
| Logs | `logs/` next to the executable | `/var/log/cubrid-admin` | `%ProgramData%\CUBRID Admin Server\logs` |

The installers set these with the environment variables `CWM_HOME` (the folder
used instead of the executable's folder), `CWM_CONF_PATH` (the `cwm.conf` file)
and `LOG_DIR`. Upgrading or removing the installed server keeps `cwm.conf`,
`cwm-vault/`, the data and the logs.

```json
{
  "PORT": "8080",
  "ENVIRONMENT": "production",
  "STORAGE_PATH": "./storage",
  "ALLOWED_ORIGINS": "https://your-domain.example",
  "LISTEN_HOST": "127.0.0.1",
  "SSL_CERT_PATH": "/etc/ssl/certs/your-cert.pem",
  "SSL_KEY_PATH": "/etc/ssl/private/your-key.pem",
  "AUTH_REGISTRATION_ENABLED": "false"
}
```

Sign-in requests are limited per client address: login, sign-up, changing
the account password and deleting the account each allow 10 requests a minute,
counted separately for each. Past that the server answers 429 with
`Retry-After`. The session refresh and all other requests are not limited.

The proxy must pass the client's address on: with nginx,
`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`. When the
server listens on a Unix socket (`LISTEN_UNIX_SOCKET`) behind the proxy, a
request has no address of its own, so the default `loopback` cannot match it:
set `TRUST_PROXY=1`. Otherwise all users share one limit, and the server says
so once in its log.

Do not add `SEED` or `SALT` here — they're ignored on purpose. They're
generated automatically on first run and stored in `cwm-vault/secrets.json`.
Never edit or delete that file: doing so makes all previously stored data
unreadable.

| Key | What it controls | Default |
|---|---|---|
| `PORT` | Server port | `8080` |
| `ENVIRONMENT` | `production` or `development` | `production` |
| `STORAGE_PATH` | Where application data is stored; a relative path is taken from the server folder (`CWM_HOME`, or next to the executable) | `./storage` |
| `ALLOWED_ORIGINS` | Comma-separated CORS allowlist. Leave unset for same-origin only. | — |
| `LISTEN_HOST` | Network interface to bind to, e.g. `127.0.0.1` to refuse connections from other machines | all interfaces |
| `SSL_CERT_PATH` / `SSL_KEY_PATH` | Path to a real TLS cert/key pair. Both must be set together, or neither. | self-signed cert, auto-generated |
| `AUTH_REGISTRATION_ENABLED` | Whether new accounts can sign up. A sign-up is always a normal user, never an administrator. An administrator's switch in **User Accounts** overrides this. | open |
| `AUTH_REGISTRATION_APPROVAL` | Whether a new sign-up waits for an administrator to approve it before it can sign in. Every administrator sees waiting requests in **User Accounts**, and any one of them can approve or reject them. Sign-ups while no active administrator exists are active at once. An administrator's switch in **User Accounts** overrides this. | `true` |
| `ADMIN_USERS` | Comma-separated ids of **existing** accounts that are always administrators, e.g. `"admin,ops-lead"`. Use it to name an administrator for an install that has accounts but none of them is an administrator; a fresh install doesn't need it, since it starts with the built-in `admin` account (see below). These accounts can't be demoted, disabled or deleted from the UI, and these ids can't be used to sign up (an administrator can still create them). Read at startup: restart after changing it. If it's removed and no other administrator remains, set it again to regain account control. | — |
| `API_LOG_RETENTION_DAYS` | How many days of the API log (**User Administration > API Log**, files in `<STORAGE_PATH>/admin/api-log/`) are kept. 1–3650; another value uses the default. | `90` |
| `API_LOG_MIN_FREE_MB` | Free disk space, in MiB, below which the API log stops writing. When space is back, one line in the log shows how long it stopped and how many requests it missed. `0` turns the check off. | `512` |
| `HSTS_ENABLED` | Send `Strict-Transport-Security`, so browsers only use https for this server. Turn it on only with your own certificate (`SSL_CERT_PATH`): with the default self-signed certificate, a browser that has seen it no longer lets you past the certificate warning. | `false` |
| `TRUST_PROXY` | Which reverse proxies are believed about the client's address (`X-Forwarded-For`); the login rate limit counts by that address. A hop count (`1`), or addresses and subnets (`10.0.0.5`, `loopback`), comma-separated. The default fits a proxy on the same machine (such as nginx). Set the proxy's address when it runs on another machine, or every user counts as the proxy. A hop count must equal the number of proxies in front of the server. Name only the proxies themselves. Do not use a subnet that clients connect from, nor `uniquelocal` or `linklocal`: such a client would then count as a trusted proxy and could choose its own address. `false` ignores the header. `true` and `/0` subnets are refused (they would let a client choose its own address) and the default is used. | `loopback` |
| `CMS_REJECT_UNAUTHORIZED` | Verify TLS certificates when connecting to CUBRID CMS hosts | `false` |
| `CMS_CA_CERT_PATH` | CA certificate to trust for CMS hosts using a private/self-signed cert | — |
| `CMS_JOB_RETENTION_HOURS` | How long finished background-job records (copy/rename/backup/etc.) are kept | `24` |
| `CMS_JOB_STALE_RUNNING_HOURS` | How long a job can run before it's treated as stalled | `CMS_JOB_LONG_TIMEOUT_HOURS + 1` |
| `CMS_JOB_LONG_TIMEOUT_HOURS` | Max wait for long-running jobs (unload/load) | `12` |
| `CMS_MAX_CONCURRENT_REQUESTS_PER_HOST` | How many requests are sent to one CMS host at the same time; the rest wait in order. `1` sends them one by one. A value outside 1–16 uses the default. Applies without a restart. In the desktop app, put it in `conf/cwm.conf` inside the workspace folder. | `4` |
| `TOPSQL_MAX_LOG_LINES` | Largest log, in lines, that Top SQL analyzes; a longer one is refused with this limit in the message. 1,000–700,000; another value uses the default. Applies without a restart. | `200000` |
| `TOPSQL_MAX_LOG_MB` | Largest log, in MiB, that Top SQL analyzes. CMS reads the whole log at once and needs about 30 times its size in memory, which it keeps afterwards (a 63 MB log took CMS to 1.9 GiB), and CMS runs on the database machine, so raise this with care. The read may take 30 s for every 16 MiB of this limit. 1–64; another value uses the default. Applies without a restart. | `16` |
| `CMS_JOB_RECOVER_ON_STARTUP` | Resume tracking jobs that were still running when the server restarted | `true` |
| `SERVER_IP` | IP to include in the auto-generated self-signed certificate (avoids browser warnings when accessed by IP) | detected from network interfaces |
| `CWM_SSL_DIR` | Directory to read/write the self-signed cert from | `ssl/` in the server folder |
| `LOG_TO_FILE` | Write logs to a file in addition to the console | `true` |
| `LOG_DIR` | Directory for log files | `logs/` in the server folder |
| `LOG_LEVEL` | Minimum level written (`error`, `warn`, `log`, `debug`, `verbose`) — same vocabulary as NestJS | `log` in production, `debug` otherwise |
| `LOG_MAX_SIZE` | Rotate to a new file once the current one reaches this size, e.g. `20m`, `500k` | `20m` |
| `LOG_MAX_FILES` | How long to keep rotated files — a duration like `14d`, or a plain count like `20` | `14d` |
| `LOG_APPEND_ON_RESTART` | `true` to keep appending to today's log file across restarts, `false` to start each restart with a clean file | `true` |
| `CWM_UPDATE_CHECK_REPO` | GitHub `owner/repo` that Help > Check for Updates queries. A malformed value is ignored. On a closed network the check simply reports that it couldn't reach GitHub. | `CUBRID/cubrid-admin` |

## First administrator

On its first start with an empty storage folder, the server creates the account `admin` with a random password. It prints the password to the console (not to the log files) and saves it in `<STORAGE_PATH>/admin/initial-admin-password.txt`, readable only by the server's OS user. Signing in as `admin` asks for a new password before anything else can be used. The file is deleted once the password has been changed, or if another administrator resets that password or deletes the account. An install that already has accounts is left as it is.
