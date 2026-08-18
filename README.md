# Delicious Restaurant

A full-stack restaurant website with menu, cart, orders, table reservations, and admin panel.

## Local Setup

1. Copy `Restro/config.example.js` to `Restro/config.js`
2. Fill in your real values in `config.js`
3. Open `Restro/ui.html` in a browser

## Deploy to Render

### Prerequisites

1. Push this repo to GitHub (make sure `config.js` is NOT committed — it's gitignored)
2. Create a free [Render account](https://render.com)

### Steps

1. Go to [Render Dashboard](https://dashboard.render.com) → **New** → **Static Site**
2. Connect your GitHub repo
3. Render will detect `render.yaml` and auto-configure. If not, set:
   - **Build Command:** `./build.sh`
   - **Publish Directory:** `./Restro`
4. In the **Environment** tab, add these variables (from your real credentials). **All three are required — the build refuses to run with missing, empty, or placeholder values:**

   | Variable | Value | Validation |
   |----------|-------|------------|
   | `GOOGLE_CLIENT_ID` | Your Google OAuth Client ID | Must end in `.apps.googleusercontent.com`, not the placeholder |
   | `ADMIN_EMAIL` | Admin panel email | Must be a valid email, not `admin@restaurant.com` |
   | `ADMIN_PASSWORD` | Admin panel password | Must be ≥ 12 chars, not a known default (`Admin@123`, `CHANGE_ME_TO_A_STRONG_PASSWORD`) |

5. Click **Create Static Site**
6. Your site will be live at `https://delicious-restaurant.onrender.com`

### How It Works

The build script (`build.sh`) runs during deployment, validates all critical environment variables (aborting with a clear error if any are missing or weak), and generates `config.js` with an embedded runtime guard. The app also refuses to start at runtime if `config.js` is missing or still contains placeholders. This keeps secrets out of git while making them available to the frontend at runtime.

### Security Headers

`render.yaml` adds these response headers to every page: `Strict-Transport-Security` (1 year), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, and a restrictive `Content-Security-Policy`. The HTML pages also carry matching CSP/`nosniff`/`XFO` meta tags as a fallback.

## Configuration

| Variable | Description |
|----------|-------------|
| `GOOGLE_CLIENT_ID` | Google OAuth Client ID from [Google Cloud Console](https://console.cloud.google.com/apis/credentials) |
| `ADMIN_EMAIL` | Admin panel login email |
| `ADMIN_PASSWORD` | Admin panel login password |

## Security Warning

**If you previously committed secrets to this repository, rotate them immediately.**

- The Google OAuth client secret (`GOCSPX-...`) was previously present as a JSON file in the repo.
  Go to [Google Cloud Console](https://console.cloud.google.com/apis/credentials) and create new credentials.
- The admin password (`Admin@123`) was previously hardcoded in `admin.html`.
  Change it in your Render environment variables to a strong, unique password.

Git history retains deleted files and old content. Even after removal, secrets remain in previous commits.
Use `git filter-branch` or [BFG Repo-Cleaner](https://rtyley.github.io/bfg-repo-cleaner/) to scrub history,
and force-push / re-clone after cleaning.
