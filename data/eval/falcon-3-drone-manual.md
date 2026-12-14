# Falcon-3 Survey Drone — Operator Manual

The Falcon-3 is a multirotor survey drone used to map fields and carry small sensor payloads.

## Specifications

- Flight time: 47 minutes with no payload
- Maximum payload: 2.4 kg
- Maximum wind speed for flight: 12 m/s
- Operating temperature: −10 °C to 45 °C
- Camera: 48 megapixel, 4K video
- Battery: 6S 22,000 mAh lithium polymer pack
- Charging time: 85 minutes with the FC-90 charger
- Storage: keep the battery at 3.8 V per cell when not flying for more than a week

## Return-to-home

The drone returns to its take-off point automatically in three situations: the battery falls below 25%, the radio link is lost for 8 seconds, or the drone crosses the edge of the configured geofence.

## Error codes

- F-101: Compass calibration required. Rotate the drone slowly through all axes away from metal objects.
- F-204: GPS lock lost. Fewer than 8 satellites are visible. Do not take off until the lock is restored.
- F-310: Motor 3 overcurrent. Land immediately and inspect the propeller for damage.
- F-415: Payload exceeds the limit. Remove weight until the total is below 2.4 kg.

## Maintenance

Replace the propellers every 100 flight hours. Perform a full mechanical inspection every 50 flights. Update the flight controller firmware from the ground station only, never in the field.

## Regulations

Drones above 250 g must be registered with the aviation authority. Do not fly above 120 m altitude, and always keep the drone within visual line of sight unless you hold an extended-range licence.

## Warranty

The Falcon-3 carries a 1-year limited warranty. Crash damage, water damage, and use of non-approved batteries are not covered.
