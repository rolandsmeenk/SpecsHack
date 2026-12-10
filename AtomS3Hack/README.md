# AtomS3R haptic compass

Plug the U059 into the AtomS3R’s Grove port. The yellow wire connects the U059’s DIN to GPIO 2. [AtomS3R pin map](https://docs.m5stack.com/en/core/AtomS3R) · [U059 pin map](https://docs.m5stack.com/en/unit/Unit_Vibrator)

```sh
pio run -t upload
```

For the first calibration, hold the display face up and level, turn the unit through a full circle, then press the display button to save. Press the button again from the compass screen to recalibrate. Keep the motor in its intended position relative to the AtomS3R while calibrating. If the heading is unstable, move the motor farther from the AtomS3R and recalibrate.

The colored tip points toward magnetic north. Align it with the top of the display to feel a 200 ms pulse. Turn away by at least 15° to re-arm the trigger.

## BLE vibration trigger

| Field | Value |
| --- | --- |
| Advertised name | `AtomS3R Compass` |
| Service UUID | `09f23cbd-8ebe-4784-bb6b-ef88bca10341` |
| Writable characteristic UUID | `09f23cbd-8ebe-4784-bb6b-ef88bca10342` |
| Payload | One binary byte `0x01` |
| Write type | Write with response |

Use the advertised service UUID to scan and connect. A valid write triggers the same 200 ms pulse, including during compass calibration. Wait at least 500 ms between writes to give the motor time to stop and the magnetometer time to settle. The AtomS3R resumes advertising after disconnect.
