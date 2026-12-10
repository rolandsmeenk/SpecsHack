# AtomS3R haptic compass

Plug the U059 into the AtomS3R’s Grove port. The yellow wire connects the U059’s DIN to GPIO 2. [AtomS3R pin map](https://docs.m5stack.com/en/core/AtomS3R) · [U059 pin map](https://docs.m5stack.com/en/unit/Unit_Vibrator)

```sh
pio run -t upload
```

For the first calibration, hold the display face up and level, turn the unit through a full circle, then press the display button to save. Press the button again from the compass screen to recalibrate. Keep the motor in its intended position relative to the AtomS3R while calibrating. If the heading is unstable, move the motor farther from the AtomS3R and recalibrate.

The colored tip points toward magnetic north and turns green when the AtomS3R is aligned. The motor pulses only when it receives the BLE command below.

Bump `kFirmwareVersion` in `src/main.cpp` with each firmware change. The installed version appears at the bottom of the display.

## BLE vibration trigger

| Field | Value |
| --- | --- |
| Advertised name | `AtomS3R Compass` |
| Service UUID | `09f23cbd-8ebe-4784-bb6b-ef88bca10341` |
| Writable characteristic UUID | `09f23cbd-8ebe-4784-bb6b-ef88bca10342` |
| Payload | One binary byte `0x01` |
| Write type | Write with response |

The Specs Lens sends one command when the wearer faces within 8° of north. Turn at least 15° away before facing north again to trigger another pulse. Enable location and Extended Permissions in the SPECS app for on-device testing. In Lens Studio, Bluetooth uses Experimental APIs.

A valid write triggers a 200 ms pulse, including during compass calibration. Wait at least 500 ms between writes to give the motor time to stop and the magnetometer time to settle. The AtomS3R resumes advertising after disconnect.

The cyan `BLE RX` badge appears for one second after any write to the trigger characteristic. It confirms the write reached the board, including when the firmware ignores the command or the motor is busy.

## Debugging the connection

- On Specs, look for `[North Haptics]` in the Lens Studio Logger. It reports scan and connection progress, heading accuracy, entry into the north window, and the GATT write acknowledgment or error.
- On the AtomS3R, open the PlatformIO Serial Monitor at 115200 baud. A dot each second shows that the firmware loop is running. Look for `[Atom BLE]` to confirm the connection and receipt of `0x01`, then `[Atom Motor]` to confirm the motor started and stopped or see why the command was dropped. Reset the board with the monitor open to see the startup logs.
