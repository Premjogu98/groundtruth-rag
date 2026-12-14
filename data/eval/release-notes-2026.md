# Glimmerfield Dashboard — Release Notes 2026

## v4.2.0 — 12 February 2026

- New dark mode for the dashboard.
- Added the field calibration wizard for sandy and clay soils (GL-2204).
- Moisture charts now show 30-day averages.

## v4.2.1 — 3 March 2026

- Fixed false E-17 alerts on loam soil, caused by an overly strict conductivity threshold (GL-2291).
- Fixed a bug where the map view ignored the selected date range.

## v4.3.0 — 20 May 2026

- Beacon-2 gateways now support LTE fallback when the Ethernet backhaul is lost.
- Bulk sensor import from CSV, up to 2,000 rows per file.
- Sensors that have not reported for 24 hours are now highlighted in the overview.

## v4.3.1 — 9 June 2026

- Security patch for CVE-2026-1187, an authentication bypass in the export endpoint. All customers should update immediately.
- Improved the speed of the sensor list on accounts with more than 5,000 sensors.

## v4.4.0 — 1 September 2026

- The API rate limit was raised from 300 to 600 requests per minute per key.
- New webhooks for sensor alerts, with up to 5 retries on failure.
- The version 1 API is deprecated and will be switched off on 31 December 2026.

## Known issues

- Exporting more than 100,000 readings to CSV can time out. Split the export into smaller date ranges as a workaround (GL-2377).
- The mobile layout of the calibration wizard cuts off the last step on small screens (GL-2390).
