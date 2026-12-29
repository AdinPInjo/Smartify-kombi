# Changelog

All notable changes, newest first. Versions follow [semantic versioning](https://semver.org):
`0.4.1` is a fix, `0.5.0` adds features.

Each section is shown in the dashboard under Settings → Updates, so write it for
the people using the van. A release needs a `## X.Y.Z - YYYY-MM-DD` section here
(see docs/releasing.md).

## 0.15.1 - 2026-12-29

### Added
- Bluetooth sensors show their battery level and signal strength on the Climate page.
- A notification when a Bluetooth sensor battery drops to 20 % (part of the "Something
  stopped working" alert), so you can replace it before the sensor goes silent.

## 0.15.0 - 2026-12-29

### Added
- Energy: an interactive history like Climate's, for battery %, voltage, current, power,
  solar, alternator and inverter. Hover or touch for values, drag to zoom, step back and
  forth, 1 hour to 90 days. Under it, exact figures for the visible range: lowest and
  highest (with when), average, Ah and Wh charged and used, net, and the energy from
  solar, the alternator and the inverter.
- Energy per day: bars of what went into and out of the battery (Wh or Ah), or of solar,
  alternator and inverter, for 14 to 90 days, with a table per day (charge range, lowest
  voltage). The battery card shows today's totals.
- Map: every drive is found automatically, with distance, driving time, average and top
  speed, altitude range and metres climbed and descended. A speed and altitude profile
  for any time range; "Show" zooms in on one drive. Distance per day as bars with the
  last 7 and 30 days.
- Switches: a Usage card on each switch: how long it was on and how often, the longest
  run, how much was by you, a rule or a schedule, a timeline of every on period and
  hours on per day.
- System: the Pi now records its health every 5 minutes. A chart of CPU temperature,
  load, memory, free disk and database size, and a power supply card that shows when
  the Pi saw under-voltage or throttling (a weak 5 V supply can corrupt the SD card).
- Overview: a status strip with every key number, and real 24-hour charts on the cabin
  and battery cards (and on the tablet panel) with the low, the high and the trend.

### Fixed
- The forecast chart on the Energy page has axes and a tooltip.
- Charging tiles no longer overflow on phones.
- Diesel heaters were set up at start only when Bluetooth sensors were available.

## 0.14.0 - 2026-12-29

### Changed
- Climate history rebuilt for people who want the numbers. The chart has real axes and
  a crosshair: hover or touch anywhere for every sensor's value at that moment (with the
  minimum and maximum of that interval). Drag across it to zoom in, step back and forth
  in time with ‹ ›, or use the arrow keys. Ranges from 1 hour to 90 days.
- Switch the chart between temperature, humidity, dew point and absolute humidity (g/m³,
  to compare rooms at different temperatures). A min/max band shows what the averages
  hide.
- A table under the chart with exact figures for the visible range, per sensor: latest,
  minimum and maximum (with when), average, change, trend per hour, and how much of the
  time the sensor delivered data.
- "All sensors now": every sensor at a glance, with its dew point, in its chart color.
  A sensor that has never delivered a reading says so, instead of showing an empty value.
- The overview, the panel and "Inside now" pick a working sensor instead of a broken one.
- "Inside now" shows the dew point and how much warmer it is inside than outside.

### Fixed
- No more "−0.0" for changes that round to zero.

## 0.13.0 - 2026-12-28

### Added
- Govee Bluetooth thermometers: wireless temperature and humidity sensors on a battery, no
  wires. Sensors → Add sensor → "Govee Bluetooth thermometer" lists the ones nearby with
  their live reading, so you just pick one and name it (e.g. cabin, bed, outside). Add as
  many as you like. No pairing, no Govee app and no account: Smartify listens to what they
  broadcast. Tested with the H5110; the H5100, H5101, H5102, H5104, H5105, H5108, H5174,
  H5177, H5072 and H5075 use the same format.
- Each Govee sensor shows its battery level, and Diagnose shows its Bluetooth signal and
  warns when the battery is low or the signal is weak.

## 0.12.2 - 2026-11-04

### Changed
- Settings: the "More" card (customize the overview, what's new, system status, support,
  log out) moved to the left column, so the two columns are balanced.

## 0.12.1 - 2026-11-04

### Changed
- The overview and the tablet panel only show what your van has: no empty cards for a
  water tank, GPS, Victron or switches you haven't set up. While customizing, those cards
  still appear, marked "not set up yet".
- One temperature sensor is enough: without an outside sensor, the Climate page uses the
  forecast for outside; without that, the outside value is simply left out. A van with only
  an outside sensor no longer calls it "inside".

## 0.12.0 - 2026-11-04

### Changed
- A new Climate page that answers "is the van comfortable?": the temperature inside now
  with humidity and outside, what the heater is doing, all temperatures in one chart, the
  sensors at a glance, and the weather where the van is.
- A condensation hint: when it's humid inside and cold outside, the Climate page says so and
  suggests airing a little (the most common winter problem in vans).
- The fresh water tank moved to Energy, now "Energy & water": your van's supplies on one page.
  Calibrating the tank moved to the Sensors tab (the ruler icon), with the other setup.
- A failed update shows when it happened and a "Try again" button.

## 0.11.1 - 2026-11-04

### Fixed
- Updates no longer depend on how the Smartify folder was cloned: the updater fetches
  releases from the project's public address, so an expired or removed SSH key on the Pi
  can't block them ("Not updated: git … failed").

## 0.11.0 - 2026-11-04

A security release, after an independent review of the whole project.

### Security
- The first login needs the **setup code** the installer prints: someone else on the same
  WiFi can no longer create it before you.
- The remote dashboard's installer belongs to the first browser that opens it.
- After 5 wrong passwords (or setup codes), a 15-minute pause; passwords are checked one
  at a time, so a flood of attempts can't run the Pi out of memory.
- Remote changes get the same checks as changes on the van, and a relay's wiring (GPIO pin,
  active-low) can only be changed at the van.
- The van only sends its data to an https remote dashboard (plain http only on the local
  network), never follows redirects with its token, and refuses oversized answers.
- Changes sent from other websites open in the same browser are refused.
- The connection code no longer travels in the address's query (it stays out of server logs).
- The sensor test can't use a relay's pin, and relays are set again after every test.

### Safety
- A relay's temperature cut-off switches it off when its sensor stops reporting, also in
  manual mode.

### Note
- Optional: run `cd ~/smartify-kombi && sudo ./deploy/install.sh` once to narrow the WiFi
  permission to what the dashboard needs.

## 0.10.0 - 2026-11-04

### Added
- Diagnose for every sensor (Sensors tab): how many reads worked in the last hour, the latest
  readings live, and plain-language hints about the wiring ("SDA and SCL swapped?").
- Debug mode (Settings → Troubleshooting): logs every sensor reading and Bluetooth message
  for 2 or 24 hours, then switches itself off.
- A Logs page with a live readout and a filter; in the side menu while debug mode is on.

### Changed
- Door contacts and motion sensors work on the Raspberry Pi 5 too.
- The README now explains what Smartify does before how it's built.

## 0.9.0 - 2026-11-04

### Added
- A Sensors tab: add sensors from a catalog with a wizard that shows where each wire goes
  on the Pi (with a picture of the pin header), tests the sensor live and saves it. No more
  editing `.env`.
- New sensor types: DS18B20 temperature probes (fridge, tank, outside; several on one pin),
  BME280 / SHT31 / AHT20 over I2C, DHT11, door contacts and motion sensors.
- Alerts when a door opens or motion is seen (off by default, optionally only at night).
- A van without any sensors works too: only Victron and a diesel heater is fine.

### Note
- Your existing sensors (DHT22s, GPS, water tank) are carried over from `.env`
  automatically. After the update, Smartify installs the drivers for the new I2C sensors
  by itself.

## 0.8.0 - 2026-11-04

### Added
- Step-by-step guides for adding Victron devices and a diesel heater: one step at a time,
  written for first-timers, with help when something doesn't work.
- Settings → Look: Dark, Daylight (light) or Auto (follows your phone), and colorful cards:
  water blue, battery green, solar yellow, heater flame-red and more.
- A weather card on the overview: now and the next days, where the van is.
- The diesel heater card has its own little flame: asleep when off, flickering while it
  ignites, burning while heating, cool blue while cooling down.
- A tablet panel button at the top right of the overview.

### Changed
- Scenes are at the top of the Switches page ("Switches & scenes").
- Water level calibration moved from Settings to the Climate page, under the tank.
- Settings → More is tidier: Alerts, Victron devices and the tablet panel have their own places.

## 0.7.0 - 2026-11-04

### Added
- Diesel heater over Bluetooth, without its app: Climate → Diesel heater. Find it nearby,
  enter its PIN, then switch it on and off and set a temperature or power level. Live status:
  heating phase, temperatures, voltage and fault codes. Works with Vevor, BYD, Hcalory,
  Sunster, HeaterCC and other heaters that use apps like AirHeaterBLE.
- The heater in scenes ("Warm up": heater on), on the overview and the tablet panel, and
  from the remote dashboard.
- Alerts for heater faults; a carbon monoxide alarm from the heater is sent right away.

### Fixed
- Releasing two versions at once could mark the older one as the newest, so devices didn't
  see the newer update.

### Note
- Off always lets the heater cool down by itself. Don't switch a diesel heater's power with
  a relay.

## 0.6.0 - 2026-11-04

### Added
- Scenes: one tap switches several relays, e.g. "Night" (heater on its rules, fan off) or
  "Leaving" (everything off). Make up to 8 under Switches → Scenes; they appear as big
  buttons on the tablet panel and as an overview card, and work from the remote dashboard.
- The tablet panel can be arranged like the overview: tap the grid icon, drag cards, pick
  widths and heights. The tablet keeps its own layout.

### Changed
- The tablet panel has a clear Exit button at the top.

## 0.5.1 - 2026-11-04

### Added
- A "Support the project ♥" link in Settings and at the end of this changelog, for anyone
  who would like to buy the maker a coffee on Ko-fi. No pop-ups, no reminders.

## 0.5.0 - 2026-11-04

### Added
- Your own overview: tap the grid icon (or "Customize overview") to drag cards around and
  give each one a width (⅓, ½, ⅔ or full) and a height (1 or 2 rows), like widgets on a
  tablet. Gaps fill themselves. Each phone or tablet keeps its own layout.
- The version is shown bottom-left in the menu; tap it for this changelog
  (also in Settings → What's new).

### Changed
- Settings → Updates explains what to do when updates aren't available yet, instead of
  showing an error.
- The overview's charging card links to the Victron setup when no devices are added yet.

## 0.4.0 - 2026-11-03

### Added
- Updates from the dashboard, on the van and on the remote dashboard: Settings → Updates
  shows what is new and installs it with one tap. Choose "Off", "Tell me" (a phone
  notification) or "Automatic" (at night, while the van is parked).
- Going back: every version since 0.4.0 can be installed again from the version list,
  and your settings and data stay.
- Safe updates: the download is checked against its checksum, your data is backed up
  first, and a version that doesn't start is undone automatically.

### Note
- Coming from 0.3.x, update the van once in the terminal:
  `cd ~/smartify-kombi && sudo ./deploy/update.sh`. After that, updates come from the dashboard.
  The remote dashboard is updated once by uploading `installer.php` again.

## 0.3.1 - 2026-11-03

### Fixed
- Remote dashboard: the map showed "Access blocked" from OpenStreetMap. The site no longer
  hides its address from the map tile server, which OpenStreetMap requires.

## 0.3.0 - 2026-11-03

### Added
- Remote dashboard for your own web hosting, installed like WordPress: upload
  `installer.php` (or the zip), follow the setup guide, and connect the van with one tap.
- Van side: Settings → Remote dashboard, to connect with a code. No `.env` and no restart needed.
- First-run setup screen to create the dashboard login (no password in the terminal).

## 0.2.0 - 2026-11-03

### Added
- Phone notifications through ntfy or Telegram, with a setup guide in the Alerts tab.
- Alerts: battery, charging, cold and heat, water, sensor faults, relay cut-offs, the van
  moving while parked (anti-theft), frost forecast, and energy forecast.
- Travel log with stops and nights on the map.
- Victron devices added from the dashboard over Bluetooth.
- More rule options: time windows, water level, speed. Rules button on every switch.
