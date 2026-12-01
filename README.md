# Last Man Standing

A Premier League last man standing game for your mates. Pick one team each gameweek: if they win you're through, if they draw or lose you're out, and you can't use the same team twice. Picks stay sealed, even from the organiser, until the deadline. Fixtures and results update automatically from the official Premier League data.

It's a plain website (HTML, CSS and JavaScript, no build step) hosted on GitHub Pages, with Google sign-in and a Firestore database from a free Firebase project.

## Files

| File | What it is |
| --- | --- |
| `index.html`, `styles.css`, `app.js` | The website |
| `fixtures.json` | 2026/27 Premier League fixtures, UK kick-off times |
| `firebase-config.js` | Your Firebase project's settings (paste them in once) |
| `firestore.rules` | The database's security rules: who can read and write what |
| `test/` | Automated tests for the security rules |
| `scripts/sync-fixtures.mjs` | Copies kick-off times, deadlines and results from the official Premier League data |
| `.github/workflows/sync-results.yml` | Runs that copy every 15 minutes on GitHub |

## One-time setup (about 15 minutes)

### 1. Create the Firebase project

1. Go to <https://console.firebase.google.com> and sign in with your Google account.
2. Click **Create a project**. Call it something like `last-man-standing`. You can turn Google Analytics off.
3. Choose the free **Spark** plan if asked. Nothing here needs a paid plan.

### 2. Turn on Google sign-in

1. In the left menu: **Build → Authentication → Get started**.
2. **Sign-in method → Google → Enable**. Pick your email as the support email and **Save**.
3. **Settings → Authorized domains → Add domain**, and add your GitHub Pages domain, for example `yourname.github.io`.

### 3. Create the database

1. **Build → Firestore Database → Create database**.
2. Location: `eur3 (europe-west)` or `europe-west2 (London)`. Start in **production mode**.
3. Open the **Rules** tab, delete what's there, paste the whole of `firestore.rules` from this repository, and click **Publish**.

### 4. Connect the website to the project

1. **Project settings** (the cog at the top left) → **Your apps** → the **</>** (Web) button.
2. Give it a nickname, leave Firebase Hosting unticked, and click **Register app**.
3. Copy the values from the `firebaseConfig` block it shows into `firebase-config.js`, replacing each `PASTE_...` placeholder. These values aren't secret; the security rules protect the data.

### 5. Publish on GitHub Pages

1. In the repository on GitHub: **Settings → Pages**.
2. **Source: Deploy from a branch**, **Branch: `main`**, folder **`/ (root)`**, then **Save**.
3. After a minute or two the page shows your link, for example `https://yourname.github.io/last-man-standing/`.

### 6. Set up the game

1. Open the link and sign in with Google. You must be the first person to do this.
2. Tap **Set up the game**. You become the organiser and the season's fixtures load.
3. Join the game yourself, then send the link to your mates.

### 7. Turn on automatic fixtures and results

A scheduled job on GitHub copies kick-off times, deadlines, full-time scores and postponements from the official Premier League data (the free Fantasy Premier League feed) into the database every 15 minutes. It needs permission to write to your Firebase project:

1. In Firebase: **Project settings → Service accounts → Generate new private key → Generate key**. A `.json` file downloads.
2. In this repository on GitHub: **Settings → Secrets and variables → Actions → New repository secret**.
3. Name: `FIREBASE_SERVICE_ACCOUNT`. Secret: open the downloaded file in a text editor and paste its whole contents. Click **Add secret**.
4. **Actions** tab → **Sync fixtures and results** → **Run workflow** to run it straight away.
5. Delete the downloaded file. It can change anything in your Firebase project, so don't share it or commit it.

## Running the game

- **Each week** your mates open the link, sign in with Google and tap the team they think will win.
- **Picks close** 1 hour before the first kick-off of the gameweek.
- **Results arrive automatically** within about 15 minutes of each full-time whistle. Players are knocked out once every score in the gameweek is in. You can still type or correct a score in **Organiser → Enter results**; the official score replaces it when it arrives.
- **Kick-off times and deadlines** follow the official fixtures, including TV changes. A deadline that has already passed is never moved.
- **Postponed games** are marked automatically. Anyone who picked a team whose game is postponed goes through.
- **Start a new game** from the Organiser tab clears all players and picks. Fixtures and scores stay.

## How picks stay sealed

The database rules, not just the page, decide who can read a pick:

- A pick can only be read by the player who made it until the gameweek's deadline passes. That includes the organiser.
- Until the deadline, players can change their pick as often as they like. After it, picks are locked and everyone's team is shown.
- Nobody can make or change a pick for someone else.
- Only the organiser can change fixtures, results and settings.

The organiser keeps the list of players still in up to date (the page does this automatically when the organiser opens it).

## Testing the rules

Needs Node.js and Java.

```bash
cd test
npm install
npm test
```
