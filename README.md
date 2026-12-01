# Up Bank → [Actual Budget](https://github.com/actualbudget/actual-server) Importer

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> [davos1997/ActualBudget-UpBank-TransactionImporter-2up-support](https://github.com/davos1997/ActualBudget-UpBank-TransactionImporter-2up-support) – fork of [Nodemana/ActualBudget-UpBank-TransactionImporter](https://github.com/Nodemana/ActualBudget-UpBank-TransactionImporter)
> adding **2Up / multiple Up users**, a **web UI** for setup, and **editable settings** such as sync frequency.

**Automatically sync your Up Bank transactions with Actual Budget** – no manual CSV exports needed!

🚀 **Key Features**:
- **Web UI**: Set everything up in your browser – no `.env` editing or copying IDs from logs.
- **2Up & multiple Up users**: Add a token for each person. Shared 2Up accounts are detected and imported once, and transfers between your accounts and 2Up are linked.
- **Settings you can change any time**: Sync frequency (every 15 min to weekly), timezone, look-back window, start date – applied instantly, no restart.
- **Self-Hosted & Private**: Your data stays on your machine.
- **Backwards compatible**: Existing `.env` / docker-compose setups keep working unchanged.

Built for Up Bank users who love Actual Budget but hate manual imports.

## Roadmap

- [x] **Docker**: Containerised setup.
- [x] **2Up Compatibility**: Allow for multiple Up accounts including 2Up.
- [x] **Web UI**: Browser-based setup for non-technical users.
- [x] **Settings**: Allow users to easily change settings like sync frequency.
- [ ] **Stock Portfolio Import**: Automatic imports of your stock portfolio as an off-budget account.

## Quickstart (Docker + web UI)

### 1. Start the container

Save this as `docker-compose.yml` (or use the one in this repo):

```yml
services:
  actualbudgetupimporter:
    build: https://github.com/davos1997/ActualBudget-UpBank-TransactionImporter-2up-support.git#main
    container_name: actualbudget-up-sync
    ports:
      - "8080:8080"
    volumes:
      - ./up-importer-data:/data   # keeps your settings
    environment:
      - TZ=Australia/Brisbane
    restart: unless-stopped
```

Then run `docker compose up -d`.

ℹ️ If Actual runs on the **same machine** and you normally open it at `http://localhost:5006`, either use your machine's LAN IP
(e.g. `http://192.168.1.20:5006`) in the web UI, or add `network_mode: host` (and remove `ports:`).
On **Docker Desktop (Windows/Mac)** use `http://host.docker.internal:5006`.

### 2. Open the web UI

Go to `http://<your-server>:8080` and work through the four steps on the Overview page:

1. **Up accounts** – paste your Up personal access token (get one at [api.up.com.au](https://api.up.com.au)). If you have a
   2Up partner, they add their own token too. Each token is tested before it's saved.
2. **Actual Budget** – server URL, password and Sync ID (Actual → Settings → Show advanced settings). Hit **Test connection**.
3. **Account mapping** – pick which Actual account each Up account imports into. No more copying IDs out of the logs.
4. **Settings** – choose how often to sync and your timezone.

After you save the mapping you'll be offered a first sync. That's it.

### 3. Set a password

If anyone else can reach port 8080, set a web UI password under **Settings** (or with the `WEBUI_PASSWORD` environment variable).
The UI never sends your tokens or passwords back to the browser, and `config.json` is stored with `0600` permissions.

## 2Up and multiple Up users

Each Up token only sees one person's accounts plus any 2Up accounts they're part of. To sync both partners:

- Add a token for each person on the **Up accounts** tab (or `UP_BANK_ACCESS_TOKEN_2` etc. – see below).
- The 2Up account shows up under both people but is **fetched and imported once**.
- Map both partners' Spending accounts and the 2Up account. Transfers between them (e.g. "Transfer to 2Up") are then recorded
  as transfers in Actual instead of spending + income.
- If one token stops working, the other person's accounts and the shared 2Up account keep syncing.

You can also use this with a single token – 2Up accounts already visible to your token are now paginated correctly, so people
with lots of Savers no longer lose accounts past the first page.

## Settings

| Setting | What it does | Default |
|---|---|---|
| Sync automatically | Turn scheduled syncing on/off | On |
| How often | Every 15/30 min, hourly, every 2/6 h, twice a day, daily at a time, weekly, or a custom cron expression. A preview shows the next three runs. | Hourly |
| Timezone | Used for the schedule **and** transaction dates (so a 11pm purchase lands on the right day) | `TZ` env or UTC |
| Days to look back | Each scheduled sync re-checks this many days, so pending transactions that settle later are updated | 7 |
| Import transactions from | Nothing before this date is imported | All history |
| Full resync on container start | Re-imports everything since the start date each time the container starts | On for env-var setups, off for web-UI setups |
| Match by name | Unmapped Up accounts go to an Actual account with the same name | On |

The very first sync always imports everything since your start date; after that, syncs only look back the configured number of days.
**Full resync** on the Overview page re-imports everything again any time – duplicates are skipped by Actual.

## Upgrading from the original image / using environment variables

Nothing breaks. If `/data/config.json` doesn't exist, the importer reads the same environment variables as before
(`UP_BANK_ACCESS_TOKEN`, `UP_ACCOUNT_MAPPING`, `CRON_SCHEDULE`, `UP_BANK_SYNC_START`, `UTC_TIMEZONE_OFFSET`, `ACTUAL_BUDGET_*`).
The web UI shows those values, and the first time you click **Save** they're copied into `/data/config.json`, which then takes priority.

To keep the web UI's settings across container rebuilds, mount a volume at `/data` and publish port 8080.

New optional environment variables:

| Variable | Purpose |
|---|---|
| `UP_BANK_ACCESS_TOKEN_2`, `UP_BANK_ACCESS_TOKEN_3`, … | Extra Up users (e.g. your 2Up partner) |
| `UP_BANK_PROFILE_NAME_2`, … | Display name for each extra token |
| `UP_BANK_ACCESS_TOKENS` | Alternative: `{"David":"up:yeah:…","Natalia":"up:yeah:…"}` or a comma-separated list |
| `TZ` | Timezone, e.g. `Australia/Brisbane` (preferred over `UTC_TIMEZONE_OFFSET`) |
| `LOOKBACK_DAYS` | Days re-checked on each scheduled sync (default 7) |
| `FULL_SYNC_ON_STARTUP` | `true`/`false` |
| `WEBUI_PASSWORD` | Password for the web UI (overrides one set in the UI) |
| `WEB_PORT` | Web UI port (default 8080) |
| `DISABLE_WEB_UI` | `true` to run headless like the original |
| `DATA_DIR` | Where settings/state are stored (default `/data` in Docker) |

⚠️ **Security Note**: Never commit your `.env` file or `config.json`. Up Bank tokens have full read access to your transactions!

## Project layout

```
BankAPICollect/
  update.js            entry point: web UI + scheduler + startup sync
  startup.js           one-off sync for host cron (node startup.js [--incremental])
  src/config.js        config.json + legacy env vars
  src/up.js            Up API client (multi-token, paginated, 2Up de-duplication)
  src/actual.js        Actual API wrapper (serialised access)
  src/transform.js     Up → Actual transaction rules (transfers, Round Up, Cover/Forward, cashback)
  src/sync.js          sync engine + history
  src/cron.js          timezone-aware cron
  src/scheduler.js     applies the schedule live
  src/web/             web UI (no extra dependencies)
  test/run.js          npm test
```

## Need Help? Found a Bug?

- [Open an Issue](https://github.com/davos1997/ActualBudget-UpBank-TransactionImporter-2up-support/issues)

## Contributing

1. Fork the repo
2. Create a feature branch: `git checkout -b feat/awesome-feature`
3. Commit changes: `git commit -m 'feat: add awesome feature'`
4. Push: `git push origin feat/awesome-feature`
5. Open a PR!

<details>
<summary>Source Code Installation Steps</summary>

#### 1. Clone the Repository:
- Open a terminal window (Command Prompt on Windows, Terminal on Mac/Linux). You can use a free online terminal emulator if you don't have one installed.
- Navigate to the directory where you want to download the project files. Then, run the following command to clone the repository:

```git clone https://github.com/YOUR_USERNAME/ActualBudget-UpBank-TransactionImporter.git```

- Replace YOUR_USERNAME with your GitHub username.

#### 2. Install nvm:
  - Open a terminal window.
  - Run the following command to download and install the nvm script: **NOTE You will need a WSL terminal if on Windows.**

    `curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.3/install.sh | bash`

    Note: Replace v0.39.3 with the latest nvm version number if you prefer. Check the official nvm GitHub repository for the latest version: https://github.com/nvm-sh/nvm
  - Close and reopen your terminal window for the changes to take effect.

#### 3. Verify nvm installation:
- Run the following command to check if nvm is installed correctly:
    `nvm -v`
This should print the installed nvm version.

#### 4. Install Node.js version 20:
- Use the following command to install Node.js version 20:
  `nvm install 20`

#### 5. Verify Node.js installation:
- Run the following commands to verify the installed Node.js version and npm version:
```
node -v
npm -v
```
These should print v20.x for Node.js and the corresponding npm version.

#### 6. Install Project Dependencies:
Navigate to the cloned repository directory using the cd command in your terminal. Then, run the following command to install the project's dependencies:

`npm install`
This will download and install all the necessary libraries needed for the script to function.

#### 7. Obtain Up Bank API Key:
- Log in to your Up Bank online banking portal.
- Navigate to the developer section (may vary depending on Up Bank's interface).
- Generate a new API key and copy it for later use.

#### 8. Obtain Actual Budget Credentials:
- Log in to your Actual Budget account.
- Navigate to your profile settings.
- Locate your Actual Budget ID (a unique identifier for your account).
- Locate your Actual Budget Account IDs. (These are IDs for each of your individual on or off budget accounts).

#### 9. In The autorun.sh File:
- In the project's root directory (where you cloned the repository), there is a file called autorun.sh. This file is used to store sensitive information like API keys and passwords securely and is the entry point of the automated script.
- Open the autorun.sh file with a text editor and add your credentials to the other side of the equals signs:

```
export ACTUAL_BUDGET_ID=
export ACTUAL_BUDGET_PASSWORD=
export ACTUAL_BUDGET_SERVER_URL=    # http://localhost:5006

# left is up id, right is actual budget id
export UP_ACCOUNT_MAPPING='{
    "up_account1": "actual_budget_account1",
    "up_account2": "actual_budget_account1"
}'

export UP_BANK_ACCESS_TOKEN=

```
**Important**: Never commit this file to your version control system (e.g., GitHub) as it contains sensitive information.

#### 10. Running the Script (Simplified Method):

Tip: `npm start` (from `BankAPICollect/`) runs the full app with the web UI on port 8080, so you can skip editing `autorun.sh` and set everything up in the browser instead.

Option 1: Manual Execution

Open a terminal window and navigate to the project's root directory.

Run the following command to execute the script:
`./autorun.sh`

Option 2: Scheduled Execution (Recommended - Cron Job)

To automate the script to run periodically (e.g., daily), you can use cron (on Linux/macOS) or Task Scheduler (on Windows).

Example Cron Job (runs daily at 3:00 AM):
- Open your crontab for editing:
    `crontab -e`
- Add the following line to the crontab (adjust the path to your autorun.sh script):
`0 3 * * * /path/to/your/project/autorun.sh`
- Replace `/path/to/your/project/autorun.sh` with the absolute path to the autorun.sh file. You can get the absolute path by running pwd in your project directory and then appending /autorun.sh.

Explanation of the Cron Expression:
- 0: Minute (0-59)
- 3: Hour (0-23)
- *: Day of the month (1-31)
- *: Month (1-12)
- *: Day of the week (0-6, Sunday is 0)

This setup will run the script every day at 3:00 AM.

</details>

## Synology Docker Compose Instructions

If you setup your Synology using the [Dr_Frankenstein's Synology Docker Guides](https://drfrankenstein.co.uk/) then the following docker compose should work for you. The below uses only docker compose, there is no .env file. Assumed pre-requisites are:
- You are using Actual with Tailscale
- You are running GluTUN on your synology

```yml
services:
  ts-actual-server:
    image: tailscale/tailscale:latest
    ports:
      # This line makes Actual available at port 5006 of the device you run the server on,
      # i.e. http://localhost:5006. You can change the first number to change the port, if you want.
      - '5006:5006'
    container_name: ts-actualserver
    hostname: actual-server
    environment:
      - PUID=[Synology User Id of user that has access to "volumes" below]
      - PGID=[corresponding Group Id for the above synology user]
      - TZ=[Europe/London or your relevant timezone]
      - TS_AUTHKEY=[Tailscale auth key. Looks like "tskey-auth-xxxxxxxxxxxx"]
      - TS_STATE_DIR=/var/lib/tailscale
      - TS_USERSPACE=false
      - TS_SERVE_CONFIG=/config/serve-config.json
    volumes:
      - /volume1/docker/actualbudget/state:/var/lib/tailscale # Tailscale state directory
      - /volume1/docker/actualbudget/config:/config # Tailscale config directory
    devices:
      - /dev/net/tun:/dev/net/tun # TUN device for Tailscale. Assumes you are running GluTUN on your synology
    cap_add:
      - net_admin
    restart: always

  actual_server:
    image: docker.io/actualbudget/actual-server:latest
    container_name: actual-budget
    network_mode: service:ts-actual-server
    depends_on:
      - ts-actual-server
    volumes:
      # Change './actual-data' below to the path to the folder you want Actual to store its data in on your server.
      # '/data' is the path Actual will look for its files in by default, so leave that as-is.
      - /volume1/data/actualbudget:/data
    healthcheck:
      # Enable health check for the instance
      test: ['CMD-SHELL', 'node src/scripts/health-check.js']
      interval: 60s
      timeout: 10s
      retries: 3
      start_period: 20s
    restart: always

  actualbudgetupimporter:
    image: nodemana/actualbudgetupimporter:latest
    container_name: actual-budget-up-sync-ben
    environment:
      - ACTUAL_BUDGET_ID=[actual budget sync Id]
      - ACTUAL_BUDGET_PASSWORD=[actual budget password]
      - UP_BANK_ACCESS_TOKEN=[your up bank access token]
      - ACTUAL_BUDGET_SERVER_URL=http://192.168.X.XXX:5006 # replace with your actual server URL or IP
      - UP_BANK_SYNC_START=2025-09-01T00:00:00+00:00
      - UP_ACCOUNT_MAPPING={"Up bank account id 1":"Actual Budget account id 1"} # left is up id, right is actual budget id
    network_mode: service:ts-actual-server
    restart: unless-stopped
    ```
