# routed (Travel Planner)

Angular frontend, Firebase Auth/Firestore storage, and a Python FastAPI backend that uses an
OpenAI-compatible LLM to extract constraints, Google Places & Routes APIs for real travel times,
and Z3 to schedule activities.

```text
Browser → Angular :4200 → /api proxy → FastAPI :8000
                                      ├─ llm.py → configured LLM provider (with web search)
                                      ├─ travel.py / hotels.py → Google Places & Routes APIs
                                      └─ validated constraints → Z3 → Stop[] → calendar / map / schedule
Browser → Firebase Auth / Firestore and Google Maps / Places / Routes
```

## Submission Links

- GitHub repository: [ucla-cs188-fall26/travel-planner](https://github.com/ucla-cs188-fall26/travel-planner)
- Walkthrough video: [Watch on Google Drive](https://drive.google.com/file/d/1dclnz_-ZH5JGLAi8_6TwFyQFGalbSkaN/view?usp=drive_link)

## System Name and Logo
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="frontend/public/routed-logo-dark.svg">
    <img src="frontend/public/routed-logo.svg" alt="routed" width="360">
  </picture>
</p>

**routed** is a group trip planner. Each traveler saves their preferences, and routed merges them, turns disagreements over pace, activity level and active hours into group votes, and lets anyone set the shared daily budget. You chat with the planner to build the itinerary: it suggests places, schedules them with a Z3 constraint solver using real travel times between stops, and keeps the group's must-do activities locked in place. Every change is shown as a preview you approve or undo, and the plan appears on a calendar, a map and a week-view schedule.

## Run Locally

### 1. Prerequisites and clone

- Python 3.11 or newer.
- Node.js 22.12+ (22.x) or 24+ and npm (the project specifies npm 11).
- An OpenAI-compatible LLM API key, base URL, and model name.
- Firebase web app configuration with Google sign-in enabled, `localhost` authorized
  for authentication, and a Firestore database with rules permitting the app's user,
  trip, and trip-message operations for authorized users.
- A Google Maps browser API key with **Maps JavaScript API**, **Places API (New)**, and
  **Routes API** enabled, plus a Google Maps **Map ID**, for the map view, place lookup,
  and street routes.
- *(Recommended for real travel times & transit blocks)* A server-side Google Maps API key
  (no HTTP Referer restriction) with **Places API (New)** and **Routes API** enabled for
  `backend/.env`. Without it, the backend falls back to a fixed 30-minute travel buffer.

**Graders:** API keys and configuration for our team's project are in a restricted Google Doc
linked in our BruinLearn submission PDF (shared with course staff). Paste its contents into the
files named in steps 2 and 3, and skip the prerequisites above that ask for your own API keys,
Firebase project, or Maps setup. Credentials are never committed to this repository.

```sh
git clone https://github.com/ucla-cs188-fall26/travel-planner.git
cd travel-planner
```

### 2. Install and configure the backend

From the repository root:

**macOS / Linux**

Check your version first with `python3 --version`. If it's below 3.11, install 3.11+ from python.org.

```sh
python3.11 -m venv backend/.venv
backend/.venv/bin/python -m pip install -r backend/requirements.txt
```

**Windows**

```bat
py -3.11 -m venv backend\.venv
backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
```

If `backend/.env` does not exist, copy the example:

**macOS / Linux**

```sh
cp backend/.env.example backend/.env
```

**Windows**

```bat
copy backend\.env.example backend\.env
```
Edit `backend/.env` and set:
- `API_KEY`, `BASE_URL`, and `MODEL` for your OpenAI-compatible LLM provider.
- `GOOGLE_MAPS_API_KEY` for server-side place lookup, hotel travel times, pairwise real travel
  times, and automatic public transit blocks (optional; omits live travel times if left blank).

The backend loads this file independently of the shell's working directory. API keys stay in
the backend and are never returned by health checks.

### 3. Configure the frontend

If these files do not already exist, create them from the example:

**macOS / Linux**

```sh
cp frontend/src/environments/environment.example.ts frontend/src/environments/environment.ts
cp frontend/src/environments/environment.example.ts frontend/src/environments/environment.development.ts
```

**Windows**

```bat
copy frontend\src\environments\environment.example.ts frontend\src\environments\environment.ts
copy frontend\src\environments\environment.example.ts frontend\src\environments\environment.development.ts
```

In **both files**, replace `googleMapsApiKey`, `googleMapId`, and the `firebase` object
with your project's configuration. The Firebase object should contain your web app's
`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, and `appId`.
Keep `useMock: false` and `apiBaseUrl: '/api'` for the real LLM + Z3 scenario.
These local configuration files and `backend/.env` are Git-ignored.

### 4. Start both servers

Terminal 1, from the repository root:

**macOS / Linux**

```sh
backend/.venv/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --reload
```

**Windows**

```bat
backend\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --reload
```

Terminal 2, from the repository root (same on all platforms):

```sh
cd frontend
npm ci
npm start
```

Open [http://localhost:4200](http://localhost:4200). Requests to `/api` are proxied to
FastAPI on port 8000. [The health endpoint](http://127.0.0.1:8000/api/health) confirms that
the backend is running and shows whether `llmConfigured` and `mapsConfigured` are true
(without making a live provider call). Keep both terminals running while trying the scenarios below.

## Core Scenario Walkthroughs

### Scenario 1: Planning a group trip before departure

**Goal:** Turn conflicting group preferences and must-dos into a realistic itinerary everyone
agrees on, with explicit user approval for hotels, suggested places, and schedule changes.

1. Open [http://localhost:4200](http://localhost:4200) and click **Sign in with Google**.
2. Open the **Profile** page (or follow the first-time setup prompt on Planner) and save travel
   preferences (daily budget, hotel budget per night, max travel from hotel to must-dos,
   wake-up/bedtime active hours including late-night bedtimes up to 3:00 AM next day, interests,
   dietary needs including custom entries, activity level, and pace). Additional group members can
   do the same on their own accounts.
3. Click **New Trip** and enter a trip name, destination, start/end dates using the calendar date
   range picker, must-do activities (anchors), and optional member emails (each member must have
   signed in at least once). For a quick example, use **Paris with Friends**, a 2–3 day range, and
   **Louvre** and **Eiffel Tower** as must-dos.
4. Expand the **group preferences panel** under the trip title to review merged preferences and
   adjust the shared daily budget. When members disagree on pace, activity level, or
   non-overlapping active hours, cast live **Group votes** so the winning choice becomes the
   trip setting.
5. Click **Suggest first itinerary** (or send a message in chat).
   - First, the planner asks where you will stay (**First, where will you stay?**): search for
     hotels with **Find hotels** and click **Stay here** on one of the hotel cards (which show
     estimated nightly prices and real travel times to must-dos), enter an existing booking via
     **I already booked**, or choose **Skip for now**.
   - Next, review the suggested place cards, check the places you want, and click
     **Build with selected places** (or **Skip these places** / **Suggest other places**).
6. The backend converts the merged preferences, chosen hotel, must-dos, and selected places into
   constraints and runs Z3 using real travel times from Google Places & Routes APIs. Inspect the
   generated itinerary across:
   - **Calendar** panel on the **Planner** page (Month and Day views, with must-dos locked and
     automatic transit blocks when walking exceeds 20 minutes).
   - **Map** panel on the **Planner** page (hotel `H` pin, numbered stop pins, street routes, day
     filter, and Walk / Transit,
     Drive, or Bike travel modes).
   - **Schedule** tab (week view of time blocks with travel times between stops and shaded
     off-hours).
7. Ask the planner in chat to move an activity (e.g., move dinner later), ask for more place
   ideas for a specific day (returned as selectable cards without altering other days), or click
   an unlocked stop to edit its date/time and click **Save time** (unlock it first if needed).
   Review the **Proposed changes** preview (moved/added/removed diff and warnings), then click
   **Apply changes** (or **Cancel**). After applying, click **Undo** if needed.
8. Reload the app and reopen the trip to confirm the itinerary, hotel, group settings, and chat
   history persist in Firestore.

### Scenario 2: Replanning a day mid-trip

**Goal:** Recover a day after a late start without missing the day's locked must-do activities.

1. Open the planned multi-day trip from Scenario 1 (with Day 2 having a locked must-do and other
   activities).
2. In chat, tell the planner the group overslept and needs Day 2 to start in the afternoon while
   keeping the locked must-do and moving or dropping other Day 2 stops if needed.
3. Z3 re-solves Day 2 around the afternoon start constraint, the hotel base, and the locked
   must-do, leaving other trip days untouched.
4. Review the **Proposed changes** preview showing what moved or was removed, click
   **Apply changes**, and confirm the Calendar, Map, and Schedule views update with the new
   Day 2 routes and travel times.

**Recommendation controls:** **Suggest other places** refreshes the place cards. Previously saved
choice cards remain usable after reopening the trip while that proposal is current. Choosing or
skipping suggestions reuses saved candidates without another LLM call; changing trip details or
group preferences requires a fresh proposal.

## Planning behavior

- The LLM returns the versioned schema in `backend/constraints.py`, never executable solver code.
- Z3 enforces trip dates, visit windows, relaxed default durations (120+ min for sights/activities,
  90+ min for meals unless shorter windows require otherwise), active hours, no overlap, pairwise
  travel times from the chosen hotel and between stops, daily activity budget, daily activity
  count, must-do coverage, fixed appointments, and ordering. Optional activities have preference
  scores; hard constraints are never silently relaxed.
- Activities are spread across the group's active hours at clean, rounded start times. When
  `GOOGLE_MAPS_API_KEY` is configured, real travel times come from Google Places & Routes APIs
  and a public transit block is automatically inserted whenever walking exceeds 20 minutes.
  Without a server-side Maps key, a fallback 30-minute travel buffer is used.
- Existing locked stops are retained at their original times. Missing locked stops/anchors or
  incompatible constraints produce an explanation, comparison card, or follow-up question instead
  of a fabricated plan.
- The result uses the existing frontend `Stop` schema. The normalized constraint problem and
  assumptions are saved as `trip.details.plannerConstraints` and `plannerWarnings` for later edits.
- Time edits made in the stop details dialog reuse the saved constraints without an LLM call, pin
  the user's edited times and locked stops, and minimize movement of the remaining visits through
  the same **Proposed changes** (**Apply changes** / **Cancel** / **Undo**) flow.
- Times are destination-local, without timezone offsets. This version supports 1–14 days and
  at most 40 candidate activities, with same-day visits of 15–720 minutes. Each solver phase
  has a 5-second limit. If optimization times out after feasibility is established, the feasible
  schedule is returned with a warning; optimality is not claimed.

Opening hours and costs (normalized to USD per person) may come from web search and can still be
out of date; unverified values are marked as unconfirmed estimates in event notes and planning
notes. The daily budget covers scheduled activities and meals, excluding flights, accommodation,
and transport expenses not explicitly represented as activities. Dietary suitability is estimated
by the LLM rather than proven by Z3. Always confirm hours, prices, and availability before booking.

## API and checks

Python API documentation: [Swagger UI](http://127.0.0.1:8000/docs).

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health` | Server status, solver name, and whether LLM and Maps settings are present (no provider call) |
| `GET /api/trip` | Demo trip fixture (not used in the main UI) |
| `POST /api/chat` | Conversation → hotel options / extra-place choices → explicit selection → Z3 itinerary, or clarification |
| `POST /api/itinerary/change` | Check/replan stop time edits using saved constraints |

Optional response fields are omitted when absent to match frontend Zod validation. Chat conflicts
return `status: 'gathering'` with no new itinerary; edit/input conflicts return HTTP 422 with an
explanation. Provider/configuration failures return HTTP 502/503. The development server uses
same-origin proxy requests. For production, configure your host's `/api` reverse proxy to Python;
Angular's development proxy is not bundled into static production output. This local API binds
to loopback; production authentication/deployment is outside this setup.

```sh
backend/.venv/bin/python -m pip install -r backend/requirements-dev.txt
backend/.venv/bin/python -m pytest backend/tests -q
cd frontend
npm test -- --watch=false
npm run build
```

Backend tests use synthetic constraint inputs and a stubbed LLM, so they require no API key or
paid provider calls. These are independent of any previous teammate's extraction contract.
