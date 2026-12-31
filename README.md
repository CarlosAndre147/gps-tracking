# GPS Tracker

GPS Tracker shows where a company's people are on a live map. A user signs in on the phone app or in the browser and starts a tracking session. While the session is open their position goes to the API, and the admins of the companies they belong to see the marker move without reloading the page. The interface is in Portuguese.

## What it does

There are three roles, and each one opens on a different screen.

A regular user has a button that starts and stops tracking, the list of companies that can see their position, and a history of past sessions with start, end and duration. On the phone, tracking continues in the background, so the app only starts a session after location access is set to "always". In the browser it depends on the tab staying open.

A company admin gets the live map with the users of the companies they manage. They can filter by company, search by name, e-mail or phone, and open a marker to see the time and accuracy of the last position or to follow the coordinates into Google Maps, Waze or Apple Maps. A second page lists the same people with their last access and session history.

The system admin manages companies and users in the web app. That covers creating and editing them, linking users to companies, resetting passwords, and activating or deactivating accounts. There is also a dashboard with current counts and an audit log that records logins, failed logins and administrative changes. The web app has no map for this role. The mobile app shows a live map to both kinds of admin, and the system admin sees every active company there.

Positions are saved in Postgres, but no screen draws the route of a past session. I haven't built password recovery either, and the mobile login screen just tells people to contact their company.

## How it is built

The repository is a pnpm workspace run with Turborepo.

`apps/api` runs on Bun with Elysia. It handles authentication, the role checks, the REST routes and the WebSocket, and it keeps the Drizzle schema, migrations and seed in `apps/api/drizzle`. `apps/web` is a React app built with Vite, with Leaflet and OpenStreetMap tiles for the map. `apps/mobile` is an Expo app that uses `expo-location` for background updates and `react-native-maps` for the admin map. Both clients call the API through Eden Treaty, typed by the contract in `apps/api/src/contract.ts`.

A position takes this path from the phone to the browser:

1. A background task on the phone sends each update to `POST /tracking/location`. The web client sends the same data over the WebSocket and falls back to that route when the socket is closed.
2. The API accepts at most one position per second from each user and ignores the rest.
3. It writes a row to Postgres when there is no recent position to compare with, when the user has moved more than 10 metres, when more than a minute has passed since the last saved row, or when the accuracy got much worse. In every case the latest position stays in Redis for ten minutes.
4. It publishes the position on a Redis channel for each company the user belongs to.
5. The API also subscribes to those channels and forwards each message to the admins connected to `/ws/tracking`. An admin who has just connected first receives a snapshot of the last known positions.

Access tokens last 15 minutes and refresh tokens last seven days. Each refresh token can be used only once. If one is used a second time, the API revokes all of that user's refresh tokens, so every device has to sign in again once its access token expires. Five failed logins from the same IP block that address for 15 minutes.

The registration route needs no login and only creates regular users. Company admins are created by the system admin. Login, registration and token refresh accept 100 requests per minute from each IP. The routes that need a login accept 300 per minute from each user, positions included, except the session status check, which has no limit. The WebSocket has no request limit either.

The login block and the limits by IP use the address of the connection and ignore headers such as `X-Forwarded-For`, because any client can write them. Behind a proxy or CDN everyone would then count as a single address, so set `TRUST_PROXY=true` there, as long as the API can only be reached through it and it replaces or removes the headers listed in `.env.example`.

## Running it

Copy the environment files first. The values in them are enough to run everything on your own machine, but change the secrets and passwords before using it anywhere else.

```bash
cp .env.example .env
cp apps/web/.env.example apps/web/.env
cp apps/mobile/.env.example apps/mobile/.env
```

### With Docker

This starts Postgres, Redis, the API and the web app. The API container applies the migrations when it starts, so only the seed is left to run.

```bash
docker compose up --build -d
docker compose exec api bun run db:seed
```

The web app is at `http://localhost:5173` and the API at `http://localhost:3000`, with a health check at `/health`. With the example `.env`, the API reference is at `/docs` and asks for `SCALAR_USER` and `SCALAR_PASSWORD`.

If those ports are taken, the web build and the allowed origins have to change along with them:

```bash
API_PORT=3300 WEB_PORT=5174 \
VITE_API_URL=http://localhost:3300 VITE_WS_URL=ws://localhost:3300 \
ALLOWED_ORIGINS=http://localhost:5174 \
docker compose up --build -d
```

Use `docker compose logs -f` to follow the logs and `docker compose down` to stop.

### Without Docker for the apps

You need Node.js 20 or later, pnpm and Bun. Postgres and Redis still come from Docker. Stop the full Docker setup first, because it uses the same ports.

```bash
docker compose up -d postgres redis
pnpm install
pnpm db:migrate
pnpm db:seed
```

Then start the API and the web app in separate terminals:

```bash
pnpm dev:api
pnpm dev:web
```

`pnpm dev` starts both of them together with the Expo server. After changing the schema, `pnpm db:generate` creates the migration.

### Mobile

With the API running, build and install the app once with `pnpm android` or `pnpm ios`. After that, `pnpm dev:mobile` is enough to start the Expo server. That script uses Unix shell syntax, so in a plain Windows terminal run `pnpm --filter @gps-tracker/mobile run dev`.

The app finds the API through `EXPO_PUBLIC_API_URL` in `apps/mobile/.env`. On a physical phone, `localhost` is the phone itself, not your computer, so use your computer's address on the local network, such as `http://192.168.x.x:3000`. The Android emulator reaches the host at `http://10.0.2.2:3000`. For an Android phone connected by USB, this command forwards port 3000 and lets you keep `localhost`:

```bash
pnpm --filter @gps-tracker/mobile run android:usb
```

The app config does not include a Google Maps key, and `react-native-maps` needs one to show the admin map on Android.

### Local seed accounts

The seed creates sample companies and users for local use. These three cover the roles:

| Role | E-mail | Password |
| --- | --- | --- |
| System admin | `admin@gps-tracker.local` | `ChangeMe123!` |
| Company admin | `company.admin@example.com` | `Password123!` |
| User | `alice.user@example.com` | `Password123!` |

The system admin's login comes from `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` in `.env`. Alice belongs to two of the companies that the company admin manages, so you can start tracking as Alice in one browser and watch the map as the admin in another.
