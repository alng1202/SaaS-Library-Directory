# SaaS Directory — demo build

A self-hosted catalog of the software a company uses: which apps are approved, who has them,
what they cost, and the request/approval workflow around them. This copy runs entirely on your
own computer with made-up sample data. It needs no cloud account, API keys or internet connection
(except to load app icons and to read vendor websites when you use "Generate" or "Import apps").

## Screenshots

### Import a list of apps

Paste or upload a list of apps:

![Import apps page with a list of eight apps pasted in](docs/screenshots/import-list.png)

Each app is read in the background. A progress bar shows how many apps are done and how long is
left:

![Import in progress: 5 of 8 done, about 3 seconds left](docs/screenshots/import-progress.png)

Then the results show each app's generated description, category and vendor, and how the apps
were grouped by vendor:

![Import finished: 7 apps added, Microsoft and Atlassian apps grouped into vendor folders](docs/screenshots/import-results.png)

In the directory, the imported apps sit in their vendor's folder with the apps already there:

![The Microsoft vendor folder in the directory, with the imported Outlook and Microsoft Teams next to GitHub and Microsoft 365](docs/screenshots/directory-vendor-folder.png)

## Run it

Works on macOS, Windows and Linux. You need **Node.js 22.13 or newer** (check with `node -v`;
get the LTS installer from [nodejs.org](https://nodejs.org)). The sample data is created the first
time it starts.

Get the code with `git clone https://github.com/alng1202/SaaS-Library-Directory.git`, or on GitHub
click **Code → Download ZIP** and unzip it.

### macOS

Double-click **`Start Demo.command`**. It installs what it needs, starts the server and opens your
browser. (The first time, macOS may say it can't verify the file: right-click it, choose **Open**,
then **Open** again.)

Or, in Terminal, from the project folder:

```bash
npm install
npm start
```

Then open **http://localhost:3000**.

### Windows

Open **PowerShell** or **Command Prompt** in the project folder (in File Explorer, click the
address bar, type `powershell` and press Enter), then run:

```powershell
npm install
npm start
```

Then open **http://localhost:3000**. (`Start Demo.command` is a Mac script and does nothing on Windows.)

### Options

| | macOS / Linux | Windows PowerShell | Windows Command Prompt |
|---|---|---|---|
| Use another port | `PORT=8080 npm start` | `$env:PORT=8080; npm start` | `set PORT=8080 && npm start` |
| Reset the sample data | `npm run reset` | `npm run reset` | `npm run reset` |
| Stop the server | `Ctrl+C` | `Ctrl+C` | `Ctrl+C` (see [Stop it](#stop-it)) |

### Stop it

The server keeps running, using memory and port 3000, until you stop it. It doesn't install a
background service or start on its own after a reboot, so once it's stopped it uses nothing.

**Normal way:** click the window it's running in (Terminal, PowerShell or Command Prompt) and press
**Ctrl+C**. You're back at the prompt when it has stopped. Closing that window also stops it (macOS
Terminal asks first; choose **Terminate**).

**If you've lost the window**, stop whatever is using port 3000 (use your port if you changed it):

- **macOS / Linux** (Terminal):
  ```bash
  kill $(lsof -ti tcp:3000 -sTCP:LISTEN)
  ```
- **Windows** (PowerShell):
  ```powershell
  Stop-Process -Id (Get-NetTCPConnection -LocalPort 3000 -State Listen).OwningProcess
  ```
  Or open **Task Manager** (Ctrl+Shift+Esc), find **Node.js JavaScript Runtime**, and choose **End task**.

These stop the program on that port, so check that nothing else of yours uses it.

Stopping doesn't delete anything: your changes stay in `data/` for next time (`npm run reset` clears
them). Changes to the server code (`server.js`, `api/`) only take effect after a stop and start;
changes to the page (`index.html`, `frontend/`) show up on a browser reload.

### Show it on another device

To open it on a phone or second laptop on the same Wi-Fi, use the "On your network" address the
server prints when it starts, e.g. `http://192.168.1.20:3000`.

- **macOS** asks once whether to allow incoming connections for Node: choose **Allow**.
- **Windows** shows a **Windows Defender Firewall** prompt for Node.js: tick **Private networks**
  and choose **Allow access**.

### Pricing pages

**Generate** in Add app reads vendor websites. Pages that build their prices with JavaScript are read
with Google Chrome, on any of the three systems, when Chrome is installed. Without Chrome, those
pages are read as plain HTML.

## Signing in

The app opens on a sign-in screen. Use one of the demo accounts (they're also listed on the
screen; click one to fill it in):

| Account  | Email                          | Password   | Sees                                              |
|----------|--------------------------------|------------|---------------------------------------------------|
| Admin    | admin@northwind.example        | `admin123` | Directory plus the Admin view (dashboard, review queues, contracts, activity log, snapshots) |
| End user | priya.shah@northwind.example   | `user123`  | The directory, and request software / My requests |
| Outsider | visitor@example.com            | `guest123` | The "Access restricted" screen: a valid login that isn't in a group with access |

A wrong password is rejected, as in a real login. Once signed in, the **DEMO** bar at the top
switches to another account in one click, and **Sign out** returns to the sign-in screen. Sessions
last 8 hours, and restarting the server signs everyone out.

The accounts live in `api/auth/demo-accounts.js`. Who is an admin is decided separately, from the
email, in `api/auth/groups-core.js`, the same way production asks Google Groups. These are made-up
demo passwords; don't reuse real ones there.

## Things to try

- **Search and filter** the directory by category, entity, vendor folder and core business group.
- **Request software** as the end user, then switch to Admin and approve or reject it in the queue.
  The end user sees the decision on **My requests**.
- **Add app** (Admin view): paste a vendor URL and press **Generate** to fill in the description,
  category and pricing from the vendor's website.
- **Import apps** (Admin view): paste or upload a list of apps to see how the directory would look
  with them. See [Importing a list of apps](#importing-a-list-of-apps).
- **Snapshots** (Admin view): export the directory as Excel, CSV or PDF.
- **Activity log**: every admin change is recorded.

## Importing a list of apps

Sign in as the admin and open **Import apps** in the sidebar ([screenshots](#import-a-list-of-apps)). Put one app on each line. A website
after a comma is optional:

```
Trello
Microsoft Teams, teams.microsoft.com
Figma, figma.com
```

You can also upload a `.csv` or `.txt` file. A header row such as `name,url` is fine. The limit is
200 apps per import.

For each app, the import:

- finds the website if you didn't give one
- writes the description and picks the category from the site, or from public sources if the site
  can't be read
- works out the vendor (for example, Trello → Atlassian)
- skips apps already in the directory

When the list is done, apps from the same vendor are grouped into that vendor's folder, together
with any apps already in it. A progress bar shows how many apps are done and roughly how long is
left. The estimate is based on how fast the apps so far took, usually a few seconds each.

You can **Cancel** partway through. **Undo this import** removes every app the import added and
puts moved apps back where they were.

Tips:

- Use full product names ("Microsoft Teams", not "Teams"), or add the website, for names that mean
  more than one thing.
- Descriptions are generated, so check them. Any app can be fixed with **Edit app**.
- The import needs an internet connection to read vendor sites.

## What the demo replaces

The production version runs on Google Cloud. In this build each cloud service is swapped for a
local stand-in with the same interface, so the rest of the code is unchanged:

| Production                     | Demo                                                         |
|--------------------------------|--------------------------------------------------------------|
| BigQuery                       | SQLite file `data/demo.db` (Node's built-in `node:sqlite`); `api/bigquery/bq-core.js` translates the BigQuery SQL |
| Google sign-in + Google Groups | Email + password demo accounts with the same signed session cookie; roles by email (`api/auth/groups-core.js`) |
| Google Admin directory         | A fixed list of fictional people (`api/auth/directory-core.js`) |
| Gmail notifications            | Written to `data/outbox.log` and printed in the terminal     |
| Cloud Storage (snapshots)      | Files under `data/storage/`                                  |
| Google Sheets import, Slack, Jira | Not connected                                             |

## Reset the sample data

```bash
npm run reset
```

This deletes `data/`. The next `npm start` rebuilds it from `api/bigquery/seed.js`, where you can
change the sample apps, entities and requests.

## Built with

Plain Node.js (no framework) and vanilla JavaScript/CSS in the browser. `exceljs` and `pdfkit`
create the export files; `playwright-core` optionally renders JavaScript-heavy pricing pages
when Chrome is installed.

All company names, people and email addresses in the sample data are fictional.
