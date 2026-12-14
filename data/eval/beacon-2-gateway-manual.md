# Beacon-2 Gateway — Product Manual

The Beacon-2 is the Glimmerfield Labs LoRaWAN gateway. It collects readings from Kestrel-7 soil sensors and forwards them to the Glimmerfield dashboard over Ethernet or LTE.

## Specifications

- Capacity: up to 500 sensors per gateway
- Radio: 8-channel LoRaWAN, EU868 and US915 variants
- Backhaul: Gigabit Ethernet, with LTE Cat-4 fallback
- Power: PoE (802.3af) or 12 V DC
- Power consumption: 6.5 W typical
- Enclosure: IP67, pole or wall mount
- Operating temperature: −30 °C to 65 °C
- Weight: 1.1 kg

## LED status

- Solid blue: online and connected to the dashboard
- Blinking blue: booting
- Alternating amber and blue: firmware update in progress
- Solid red: no backhaul connection

## Error codes

Error codes appear in the Glimmerfield dashboard next to the gateway.

- G-02: Ethernet backhaul lost. The gateway switches to the LTE fallback within 90 seconds. Check the cable and the switch port.
- G-09: Time synchronisation failed. The gateway could not reach an NTP server; readings are timestamped late until this is fixed.
- G-14: Radio module overheating. The radio shuts down when it reaches 80 °C. Move the gateway out of direct sunlight or add a sun shield.
- G-31: Certificate expired. Re-provision the gateway from the dashboard to download a new certificate.

## Firmware updates

Firmware updates install automatically on Sunday at 03:00 local time. If the post-update health check fails three times in a row, the gateway rolls back to the previous firmware version on its own.

## Factory reset

Hold the pinhole reset button for 12 seconds until the LED blinks white. A factory reset removes the certificate, so the gateway must be re-provisioned from the dashboard.

## Warranty

The Beacon-2 carries a 5-year limited warranty covering manufacturing defects. Damage from flooding, lightning, or tampering with the sealed enclosure is not covered.
