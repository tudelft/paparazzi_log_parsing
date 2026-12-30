# User guide

## Setup and further help

For a local trial, follow the [quick start](../README.md#quick-start). Installation, settings, permissions, the API and
the detailed rules of each feature are in the [technical guide](TECHNICAL.md); longer explanations are also under
**Help** on each page.

The logbook holds flight logs and the flights, crew, projects, aircraft and locations behind them. Every page needs
sign-in; what you see depends on your projects. Where TU Delft sign-in is set up, **Sign in with a local account**
opens the username/password form.

The menu has **Home**, **Logbook**, **Agenda**, **Training** and **Safety** (when enabled) and **Directory ▾** (People,
Aircraft, Projects, Locations, Documents, Logs, Statistics). At the top right, **⬇ Download logs** shows how to fetch
logs from Python or MATLAB, **⬆ Upload** uploads files (or drop them on any page), and your name opens My account,
Night mode, local/UTC times and Sign out. Dates and times are UTC unless you choose local times.

There is no Edit mode: what you may change is offered where it applies (**Edit flight**, **Edit aircraft**, …), rare
actions are under **⋯**, imports under **Manage ▾**, and ticking rows shows a selection bar at the bottom.

## Everyday use

### Home

**Home** shows what needs your attention (expiring qualifications, flights without a date, location or pre-flight
inspection, approvals for admins), your flying, coming bookings, the weather, the latest flights, photos and videos,
and your projects. **Customize** chooses and orders the cards; choose the weather location under **My account**.

### Logbook

- **Flight filters** (top menu) choose the period, tags, operator and category, and hide indoor flights, non-flights
  (ground runs, uncertain flights, simulations), logs without flights or unknown dates. They apply to the Logbook,
  Statistics, Locations and every detail page, and stay saved in this browser.
- Search finds flights by text, tag, file name, a paper record's reference (F00090) or number (`#1234`). **Columns**
  shows more columns (Pre-flight, Tags, …) and moves them: drag **⋮⋮**, or use the arrow keys on it; **Default order**
  undoes it. Aircraft, People and the Flights and Log files of an item's page have the same menu. **Export CSV** has all columns.
- **No.** is the flight number used by `ml.fetch` and `pprz_fetch` (**⧉** copies it; **Copy numbers** in the
  selection bar copies several).
- **Group by day** (on by default) shows one row per aircraft, crew and place per day; ▸ opens its flights. The 📈
  after a number opens **Path & charts**; Back returns to the same page, filters and scroll position.
- Tick rows for the selection bar: **Change…** (project, crew, location, pre-flight inspection), **Tags…**, **Same
  flight** (join recordings of one flight), **MATLAB ▾** and **Download ▾**.
- SD and GCS recordings of one flight are merged automatically; **⋯ → Split … off this entry** undoes a wrong merge.
- Estimated dates have a dotted underline (hover for why); **date unknown** lets you set the date.
- **Incomplete flights** and missing **pre-flight inspections** of your recent flights show as a notice with
  **Fill in…** or **Confirm…**, also after an upload, on Home, when you open the site (once per session) and as
  reminder emails (the morning after, the next morning, then every 3 days)
  ([incomplete flights](TECHNICAL.md#incomplete-flights), [pre-flight reminders](TECHNICAL.md#pre-flight-reminders)).
- **Aircraft not registered:** an aircraft flown outdoors needs a serial number. The Logbook marks such flights; with
  **Register…** you choose the aircraft, request a new one or say that it was flown indoors
  ([details](TECHNICAL.md#flights-without-a-registered-aircraft)).
- **Administrators** see on Home everyone's outdoor flights that still miss one of these after 14 days; a click shows
  only those flights. **Missing ▾** in the Logbook lists all of them, however old, also indoor flights without a date
  ([details](TECHNICAL.md#missing-information-for-administrators)).
- **Manage ▾** has **Add paper record…**, **Review** (possible duplicates and conflicts between paper records and logs),
  hidden records and, for admins, **Tags…** and **Import CSV** ([paper records](#add-or-correct-information)).

### Flight page

- **Overview** shows the aircraft, crew, project, operator and category, the flight plan, distance, battery, wind and
  how many parts and versions changed since the previous flight.
  **Edit flight** changes them in one dialog (click a value to open it at that field); **⋯** re-parses or deletes the log.
  **⋯ → Add to technical log…** writes down
  what happened to the aircraft on this flight.
- **Configuration** lists the parts and software the aircraft flew with next to those of its previous flight, what
  changed first; for the others, since which flight they are the same and what it was before. **Changes** shows the
  changed lines of the airframe or flight plan.
- **Path & charts** opens in **3D** (or **Map**) with a play bar: **▶** (0.1×–30×), **Follow**, the time slider and the
  flight modes, which zoom with the charts (drag or Ctrl/⌘ + scroll on a chart; on its numbers to zoom vertically).
  Ctrl/⌘ + scroll also zooms the map, the 3D view and 360° videos; in fullscreen scroll alone does. **View ▾** sets how
  much of the path shows (all, or only around the time shown), the flight plan, model, ground, buildings, arrows for
  the velocity and acceleration (3D) and events (which kinds, and from which message level), and **Default view** there puts it all back; **+ Add chart** chooses what is
  plotted (also **Battery**); **Overlapping flights ▾** adds aircraft that flew at the same time; **🔗 Link to this
  view** copies a link to exactly this view. Details: [3D world](TECHNICAL.md#3d-world),
  [aircraft model](TECHNICAL.md#aircraft-3d-model), [setpoint](TECHNICAL.md#setpoint),
  [velocity and acceleration](TECHNICAL.md#motion-arrows).
  Under the play bar are the main values at the time shown; **All values ▾** shows the rest.
  **+ Any message…** above the charts makes a chart of any fields of any messages in a Paparazzi log, such as the RPM of
  each motor: click the fields, also of several messages, then **Add chart**. **+ Add** above a chart has it too. Zoomed
  in, these charts get up to every logged value.
  The funnel beside a line of these charts chooses its filter: **Low-pass**, **Median** (against spikes) or
  **Derivative**, with the logged line faintly behind it if you like. Links, saved plots, sets and exports keep it.
  Motor RPM, acceleration and gyro rates have a filter when you add them; **No filter** there takes it off.
  **+ Add chart** also has the target attitude (dashed) with the measured one (solid, in the same colour), and the
  attitude error.
  **+ Add chart** › **X/Y chart** draws one value against another (motor current against RPM), and **Spectrum** shows
  the frequencies in messages (vibration in the gyro), both for the time the charts show.
  **Save plot…** above a chart (for who may edit the project's flights or the aircraft) keeps it for the project or
  aircraft: as a choice in **Saved plots ▾** or as a default that opens with every flight. **Save as** in that dialog
  puts the chart in place of a saved plot, for example with other lines or names.
  **Saved plots ▾** › **Save all charts as a set…** keeps all charts together under one name. A default set opens with
  every flight in place of the standard charts, so that everyone starts with the same view; **Standard charts** in that
  menu brings those back.
  Drag a chart by **⠿** to change the order; links, sets and exports keep it.
  Click the name of a line to give it another one, for example *Front angle* in place of
  `EFF_SCHEDULING.front_deg`; links, saved plots and sets keep it (✎ in an X/Y chart).
  **Export** above the charts saves all of them, with the 3D view when it is open, as a PDF or an image; **Save image**
  above a chart saves that one.
- **Instruments ▾** shows an artificial horizon and values such as airspeed, height and heading over the map or 3D view.
  Tick what to show, and drag the panel by its title.
- **Videos and photos** attached to the flight play along with the replay; **🎬 Video ▾** sets the layout and
  **⛶ Fullscreen** (F) or **🖥 Two screens ▾** give more room. When a video's time is off, use **⋯ → Sync…** on it;
  when it is dark, the **Brightness** and **Contrast** sliders in the same menu (the file itself does not change).
  On a slow link (eduVPN, 4G), **Video ▾ → Keep
  offline** first downloads the videos into your browser, so the replay plays them without the network. 360° Insta360 clips: export them as an
  equirectangular MP4 first ([media sync](TECHNICAL.md#media-sync)).
- **Checklist** shows the recorded checklist answers; **Pre-flight** (under Operation) whether the pre-flight
  inspection and the last-minute risk assessment are recorded, with **Confirm…** when they are not.
- **Location** in Edit flight sets where the flight took off and landed ([details](TECHNICAL.md#flight-location)).
- **MATLAB ▾** exports this flight, all flights or the whole log as a `.mat` file (format in the
  [MATLAB README](../matlab/README.md)); **Open in Flight Plotter ▾** opens Betaflight/INDIFlight logs in their viewer.

### Upload and download

- **⬆ Upload** takes Paparazzi `.data` + `.log` pairs, PX4 `.ulg`, ArduPilot `.bin`/`.log`/`.tlog`,
  Betaflight/INDIFlight `.bfl`/`.bbl`, ZIP archives and folders. Photos, videos and documents dropped with them are
  matched to your flights by time, with a review before anything is uploaded. Interrupted large uploads resume
  ([details](TECHNICAL.md#resumable-browser-uploads)); tags given in the dialog apply to the logs you upload.
- **Logs** (Directory ▾) lists every log you can see with its parsing status; filter by **Filename** or **Status**.
  A log without a date gets a **suggested date** when another log or its name gives one. Uploading a file someone
  else already uploaded makes you a co-uploader.
- ArduPilot logs link to aircraft by their board ID: link the board once under Aircraft → **Shared names**
  ([details](TECHNICAL.md#default-autopilot-names)).
- **⬇ Download logs** shows the Python and MATLAB code; **Download ▾** in the selection bar or **With attachments ▾**
  on Logs downloads logs with their files.

### Operator and category

Each flight has an **operator** and a **category** (national rules before 2021, then OPEN, SPECIFIC, LUC or indoor).
The default is OPEN under our own operator; set another on the project or location, in Plan flight, or for one flight
in Edit flight. Grey values are inferred (hover for where from). Admins manage operators, categories and who may choose
them under Projects ([order and rules](TECHNICAL.md#operator-per-flight)).
A red **(check)** marks a flight that needs a look, such as a PIC without a valid qualification on that day, who is
also marked **(not qualified)**
([which flights](TECHNICAL.md#qualifications-of-the-pic)).

### Statistics and audit log

**Statistics** shows the totals for aircraft, projects and crew under the flight filters; admins also see the server
tabs. The **Audit log** (admins) lists every admin change, deletion and sent email
([details](TECHNICAL.md#audit-log)).

## Add or correct information

- **Paper records** (Logbook → **Manage ▾ → Add paper record…**, or **Import CSV** for admins) add flights without logs:
  counts and time, no telemetry. They need a PIC, project and, unless flown indoors, a ticked pre-flight inspection. A
  paper record that clearly matches a log is linked to it and counts once; unclear cases go to **Review**. CSV format
  and matching: [paper records](TECHNICAL.md#paper-records-linked-to-logs) and the CSV template in the dialog.
- **Classification** in Edit flight (Automatic, Flight, Not a flight) corrects a wrongly detected non-flight.
- **Hide** (admins) takes entries out of the logbook without deleting them. Flight records are kept for 3 years and
  cannot be deleted before then, except by an admin with a reason.
- **Tags** are shared labels such as `sim-study-3`; a tag can be hidden by default (for simulation studies).
- **Aircraft:** project members can **Request aircraft**; a project manager or admin approves it. Managers and the
  aircraft's manager edit status, user and comments; admins link unknown log names under **Unlinked names**, mark
  generic names **ambiguous**, and discard or delete aircraft (⋯).
- **Aircraft page** ([details](TECHNICAL.md#technical-log)), for the aircraft's editors and its pilots:
  - **Technical log**: **Add entry** for anything found, done or changed, with photos or files. Tick **Open issue** when
    something still has to be solved, and that it grounds the aircraft when it may not fly: its status is then
    Maintenance, until a later entry resolves the issue and an editor sets it back. The Aircraft list shows ⚠ with the number of open issues.
  - **Configuration**: the parts fitted by date and, from the logs, the airframe, autopilot version and flight plan.
    Click an airframe or flight plan to read it as it was flown, or an autopilot version for its commit on GitHub. When
    the contents changed under the same name, the versions are numbered: open **… versions** to see each,
    and **Changes** for what is different from the version flown before it, or from another one
    that you choose there. The periods run from the first to the last
    takeoff; click the number of flights to see them.
    **Change part** for a new part, with an amount when there is more than one (8× shows before it)
    and then, when useful, their arrangement, such as 4× 6S 11000mAh (12S2P).
    For the past, click a part and choose **Add earlier part** or **Edit** a line:
    flights from then on show it. For several changes in a day, add a time or choose the flight it was fitted for.
    A part that was fitted more than once also shows its total flights and time; **Rename part** is there too.
    Drag a part by ⋮⋮ (or focus it and use ↑ ↓) to change the order, for everyone and also on the flight page.
    For an aircraft that switches between setups, **Add configuration** names one (such as `B: Four batteries`) with
    the parts, amounts, arrangements and values that differ, for example battery, mass or CG. **Set on flights** gives it to several
    flights
    at once, with other values for those flights when needed; the table shows the flights and time of each.
  - **Configuration from the PprzGCS checklist**: add this line to the `<checklist>` of the airframe, with your own
    configurations, and choose one before each takeoff:

    ```xml
    <item name="configuration" type="choice" values="A: Two batteries|B: Four batteries">Configuration</item>
    ```

    Leave out `remember="true"`, so that it is asked every time. The last answer before a takeoff counts, also in logs
    already uploaded, unless the configuration was set by hand; the flight page shows which of the two it was. Only the
    name before the colon has to match. One that the aircraft does not have yet shows as **Unknown configuration**;
    **Add** it and its flights follow. To undo one set by hand, choose **Automatic (from the checklist)**.
  - **Documents**: files of this aircraft, such as its manual or insurance, with an optional expiry date.
- **People:** admins add and edit accounts, aliases, qualifications and API keys from the People table or a person's
  page (⋯ for password, merge or removal), and link unknown crew names under **Unlinked crew names**. Logs match
  display names or aliases, never usernames. Admins can **View as** a person
  ([details](TECHNICAL.md#view-as-another-user)).
- **Projects:** **Edit project** sets the name, a short description, the flight defaults (operator, category, default
  location; folded away unless set) and members with their access; managers change members, admins appoint managers
  ([details](TECHNICAL.md#accounts-and-tu-delft-login)). Admins **⋯ → Archive project…** an old project: its flights
  and logs stay in the logbook, it moves under **Archived** and is no longer offered when choosing a project.
- **Locations:** a list with a map; admins **Add location** by drawing it, edit its boundary and properties, and use
  **Only unnamed dots** to name remaining takeoff positions. **Manage ▾ → Drone zones…** imports the government's
  zone file ([details](TECHNICAL.md#drone-zones)).
- **CSV imports** for projects, aircraft and locations are under **Manage ▾** on their pages, each with a template and
  a preview ([details](TECHNICAL.md#project-and-aircraft-csv-imports)).

## Agenda

**Agenda** (optional) is a week agenda of bookable items, such as an indoor arena: one tab per item plus **All**. Drag
in an empty part of a day (or use **New booking**) to book, click a booking to open it, drag your own to move it.
**⋯ → Subscribe** shows the agenda in your calendar app. Some items need a current qualification to book or see them,
or an approval (the booking stays **Pending** until approved). Admins add, edit and order items. Rules:
[booking agenda](TECHNICAL.md#booking-agenda).

**Outdoor operations** (when enabled) plans outdoor flights: **Plan flight** books a slot at a bookable location for
your team, with projects, PIC, crew, aircraft, operator and category. It shows the flight area and ground risk buffer,
the weather forecast and checks of qualifications, aircraft, daylight and NOTAMs. Other teams **Join** a slot; flights
uploaded there later appear in it. Locations booked elsewhere are requested or booked for you. Rules:
[outdoor operations](TECHNICAL.md#outdoor-operations).

## Documents

**Documents** (optional) holds shared documents, such as the ones to show in the field (insurance, operator
registration, manuals), in tabs per group with a search. A line shows its expiry date (orange within 60 days). A
document can be limited to admins, qualifications or roles and to validity dates. **My qualifications** lists your
valid qualifications with their documents. Admins add, edit and import documents. Rules:
[documents](TECHNICAL.md#documents).

## Safety

**Safety** (optional, `/safety`) is where you report a danger, incident or accident with **Report incident**; the
report is emailed to the administrators, optionally without your name in the email. **Emergency: who to call** (when
uploaded) shows whom to call per location and kind of incident. Rules: [safety](TECHNICAL.md#safety).

## Email

When the server sends email, you get reminders before a qualification or your expected end date expires, about
pre-flight inspections, unregistered aircraft and incomplete flights, and about your bookings. Choose per kind under **My account → Email**:
immediately, daily summary or off (reminders about your flights cannot be off). Rules: [email notifications](TECHNICAL.md#email-notifications).

## Qualifications and additional files

**Training** (optional) lists questionnaires: read the material, answer the questions and retry until you pass. A pass
grants the linked qualification, at once or after approval. A training can also send an access request or offer
**Request extension…** ([details](TECHNICAL.md#training-questionnaires)).

**Profile** (optional) asks for your role, department, work, supervisors and expected end date; change it under
**My account**. Only you, admins and your supervisors see it ([details](TECHNICAL.md#person-profiles)).

**Welcome message and notices** written by admins show at the top of Home until you hide them
([details](TECHNICAL.md#welcome-message)).

**Qualifications:** submit your own evidence (one PDF, JPEG or PNG) under **My account**; admins approve it on
**People**. The licence number and dates are read from the file where possible; **Also covers** adds several
qualifications on one certificate. Admins take an approval back with **⋯ → Revoke…**; the record stays. Evidence is private to you and admins
([details](TECHNICAL.md#private-licences-and-qualifications)).

**Additional files:** attach photos, videos and documents to a flight, paper record or log with **Upload files** or
by dropping them on the file list; on a flight, **Upload to** chooses which flights get it. Files have categories,
open on the page and keep earlier versions. **Anyone who can read a linked flight or log can download the file, so
never put private qualification evidence here.**

Historical weather is fetched only on request; it sends rounded takeoff coordinates and the date to Open-Meteo.

## Upload a folder with a script

Create an API key on **My account** (scopes `logs:upload` and `read`) and download [upload_logs.py](upload_logs.py).
It needs Python 3 and skips logs the server already has:

```sh
export LOGDB_SERVER=https://logs.example.org
export LOGDB_API_KEY=your-api-key
python3 upload_logs.py ~/paparazzi/var/logs -n      # preview
python3 upload_logs.py ~/paparazzi/var/logs         # upload
python3 upload_logs.py ~/sim/study3 --tag sim-study-3   # and tag the flights
```

Keep the key private. For a large initial import, see [controlled bulk uploads](TECHNICAL.md#uploading-with-a-script).
To download and upload logs from your own code, use the [mavlab-logbook-client](../python/mavlab-logbook-client/README.md)
Python package or the [MATLAB tools](../matlab/README.md); they sign in through the browser.
