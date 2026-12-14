# Kestrel-7 Soil Sensor — Product Manual

The Kestrel-7 is Glimmerfield Labs' flagship wireless soil sensor. It measures soil moisture, soil temperature, and electrical conductivity (EC), and reports readings over LoRaWAN to a Glimmerfield gateway.

## Specifications

- Moisture range: 0–60% volumetric water content, accuracy ±2%
- Temperature range: −20 °C to 60 °C, accuracy ±0.3 °C
- EC range: 0–5 dS/m
- Radio: LoRaWAN, EU868 and US915 variants, typical range 4.5 km in open fields
- Enclosure: IP68, UV-stabilised polycarbonate
- Probe length: 18 cm
- Battery: replaceable 3.6 V lithium cell (type ER26500)
- Battery life: about 14 months at the default 15-minute reporting interval; about 30 months at a 60-minute interval
- Weight: 240 g

## Installation

1. Choose a spot that is representative of the field and at least 2 metres away from irrigation emitters.
2. Dig a pilot hole with the included auger to a depth of 20 cm.
3. Insert the probe vertically until the collar rests on the soil surface. The soil must touch all three prongs; air gaps cause readings that are too low.
4. Hold the magnet key against the "K" logo for 3 seconds. The LED blinks green three times when the sensor has joined the network.

## LED status codes

- 3 green blinks: joined the network successfully
- 1 slow amber blink every 30 seconds: searching for a gateway
- Rapid red blinking: battery below 10%, replace the cell soon
- Solid red for 5 seconds: hardware fault, contact support

## Error codes

Error codes appear in the Glimmerfield dashboard next to the sensor.

- E-04: Probe not in contact with soil. Reinstall the probe and remove air gaps.
- E-12: Gateway unreachable for more than 6 hours. Check gateway power and move the sensor or gateway closer together.
- E-17: Readings out of range, usually caused by fertiliser salts accumulating on the prongs. Clean the prongs with distilled water.
- E-21: Firmware update failed. The sensor automatically retries at 02:00 the next night; if it fails three times, contact support.

## Calibration

The Kestrel-7 is factory-calibrated for loam soils. For sandy or clay soils, run the field calibration wizard in the dashboard: take one reading in dry soil and one immediately after saturating the soil, and the dashboard computes a custom curve. Recalibrate every 12 months or after moving the sensor to a different field.

## Warranty

The Kestrel-7 carries a 3-year limited warranty covering manufacturing defects. Damage from lightning, ploughing machinery, or opening the sealed electronics compartment is not covered. Batteries are considered consumables and are not covered by the warranty.
