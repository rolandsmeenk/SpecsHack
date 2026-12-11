# AtomS3R rumble receiver

Plug the U059 into the AtomS3R’s Grove port. The yellow wire connects the U059’s DIN to GPIO 2. [AtomS3R pin map](https://docs.m5stack.com/en/core/AtomS3R) · [U059 pin map](https://docs.m5stack.com/en/unit/Unit_Vibrator)

```sh
pio run -e m5stack-atoms3r -t upload
```

With firmware v1.0.16 or later, press the AtomS3R's display button to toggle the motor. The display shows **RUMBLE ON** or **RUMBLE OFF**. Switching off stops the active effect and discards queued rumbles. New Wi-Fi rumble requests receive HTTP 423 until the motor is enabled. The Atom starts with rumble enabled after power-up.

The default Wi-Fi or BLE rumble is a 200 ms pulse at 50% PWM intensity.

Bump `kFirmwareVersion` in `src/main.cpp` with each firmware change. The installed version appears at the bottom of the display and in the serial log at startup.

## Wi-Fi vibration trigger

1. Install firmware v1.0.10 or later. Open the PlatformIO Serial Monitor on COM3 at 115200 baud with local echo disabled.
2. Type `wifi` and press Enter. Follow the prompts for the 2.4 GHz network name and password. Press Enter at the password prompt for an open network. The Atom saves the credentials and reconnects on startup. Enter `wifi` again to change networks.
3. Wait for `Rumble server ready at http://...`. Enter `?` to show the address again. Put the computer and Specs on the same local network as the Atom.
4. Open `http://ATOM_IP/health` in a browser to check connectivity. To test the motor from Windows, run `curl.exe -i -X POST http://ATOM_IP/rumble` with the Atom's IP in place of `ATOM_IP`. The Atom returns `202 Accepted` when it queues the request and prints `Rumble started via Wi-Fi` when the motor starts.
5. In Lens Studio, select **Atom Rumble** and enter the Atom's IPv4 address in **Atom Wi-Fi IP**. Keep **Experimental APIs** enabled and **Use BLE Test** off. On Specs, use a discovery or reveal cue to trigger rumble. Check the Lens Studio Logger and the Atom serial monitor to verify receipt. [Snap local HTTP example](https://www.developers.snap.com/spectacles/about-spectacles-features/asset-library/transformServerPlugin)

The Lens uses `GET /specs-rumble?pulse=1` because Specs received HTTP 405 when sending `POST /rumble` during testing. The health page is separate and can be opened without triggering a pulse.

To test from Lens Studio on the computer, join the same network as the Atom and turn on **Preview Atom Rumble**. Select **SPECS 27** and an **Interactive Preview** room, then reset Preview. Look at the gold sphere to hear the discovery heartbeat and hold your gaze until it transitions to the portal effects. The Logger records the heartbeat stop and portal rumble requests. Use physical Specs to test Bluetooth or the north trigger.

The [Lens audio-only fallback guide](../Assets/BendReality/Docs/components/04_Haptics_AtomS3R.md#audio-only-fallback) covers muting the motor, testing audio during a dropout, and checking recovery in the Logger.

### Intensity and patterns

With firmware v1.0.14 or later, **Rumble Intensity (%)** and **Rumble Mode** on **Atom Rumble** configure the north trigger. Portal cues set their own intensity and pattern. **Master Rumble Scale (%)** adjusts the final intensity for all cues. A final intensity of 1% may be too weak to move the motor.

| Mode | Pattern |
| --- | --- |
| `pulse` | One 200 ms beat |
| `double` | Two equal beats with a pause |
| `ramp` | Four steps of increasing strength |
| `heartbeat` | A strong first beat and a softer second beat |
| `portal` | A continuous 4.7-second rise, impact, and fade for `portalOpeningSound.wav` (v1.0.18 or later) |

The Atom accepts optional `intensity` and `mode` query parameters on either rumble endpoint. For example, `GET /specs-rumble?pulse=1&intensity=70&mode=heartbeat`. The existing command without parameters still uses the default pulse. Other Lens scripts can call `requestRumble(70, "heartbeat")` on `AtomRumbleController` to send a one-off command.

### Continuous heartbeat

Firmware v1.0.15 adds `GET /specs-heartbeat`. Use the Atom's current IP shown by the serial `?` command.

| Request | Effect |
| --- | --- |
| `GET /specs-heartbeat?intensity=45&intervalMs=1000` | Start a heartbeat every second at 45% intensity. |
| `GET /specs-heartbeat?intensity=75&intervalMs=620` | Speed up the running heartbeat and make it stronger. |
| `GET /specs-heartbeat?intensity=0` | Stop the continuous heartbeat. |

`intensity` accepts 0–100. `intervalMs` accepts 300–4000 and measures the time between heartbeat pairs. An optional `leaseMs` turns the heartbeat off if updates stop for that long. The Lens uses a 2500 ms lease and sends a stop when the target leaves its cue range. Turn on **Preview Atom Rumble** in Lens Studio to send the same commands from Interactive Preview. Older firmware uses individual Wi-Fi heartbeat commands.

Firmware v1.0.17 accepts `sync=1` on a running heartbeat request. The `X-Atom-Beat-Interval-Ms` and `X-Atom-Beat-Phase-Ms` response headers report the Atom's interval and the elapsed milliseconds in its current beat cycle. Lens Studio uses that timing for the audio and applies **Heartbeat Audio Delay (ms)** after the estimated beat onset. With continuous firmware v1.0.15–v1.0.16, Lens Studio estimates the beat timing from the command response.

## BLE vibration trigger

Enable **Use BLE Test** on **Atom Rumble** for direct Bluetooth testing.

| Field | Value |
| --- | --- |
| Advertised name | `AtomS3R Compass` |
| Service UUID | `09f23cbd-8ebe-4784-bb6b-ef88bca10341` |
| Writable characteristic UUID | `09f23cbd-8ebe-4784-bb6b-ef88bca10342` |
| Payload | `0x01` for the default pulse, or three bytes `[0x01, intensity, mode]` with firmware v1.0.14 or later |
| Write type | Write with response or write without response (firmware v1.0.11 or later) |

Send the Lens to Specs and wait for `Rumble characteristic ready for writes` in the Lens Studio Logger. For the standalone north test, turn on **Enable North Heading Test**, face within 8° of north, then turn at least 15° away to re-arm the trigger. Enable location and Extended Permissions in the Specs app. In Lens Studio, Bluetooth uses Experimental APIs.

A test against the Atom uses Write with response by default. To test the other mode, enable **Prefer BLE Write Without Response** and resend the Lens. Confirm receipt in the Atom serial log, which reports the write mode and motor start.

The BLE mode byte is `0` for pulse, `1` for double, `2` for ramp, `3` for heartbeat, and `4` for portal. The receiver ignores additional triggers while a pattern is queued or playing. The AtomS3R resumes advertising after disconnect.

The cyan `BLE RX` badge appears for one second after any write to the trigger characteristic. It confirms the write reached the board, including when the firmware ignores the command or the motor is busy.

### BLE pairing

Type `pair` and press Enter in the Atom serial monitor. Connect or reconnect to **AtomS3R Compass** from your BLE central. The Atom requests Just Works pairing and bonding on that connection, without a PIN. Accept the request if your central shows a prompt. Type `?` to see the bond count and whether a pairing request is armed. Use `pair cancel` before connecting to clear an armed request. [Espressif pairing guide](https://github.com/espressif/esp-idf/blob/master/examples/bluetooth/bluedroid/ble/gatt_security_server/tutorial/Gatt_Security_Server_Example_Walkthrough.md)

The Atom also accepts pairing initiated by a BLE central. Pairing is optional for the rumble characteristic. A device must support the pairing request for a bond to complete.

## Debugging the connection

Open the PlatformIO Serial Monitor at 115200 baud and the Lens Studio Logger. Type `?` in the serial monitor to print the firmware version, whether a BLE central is connected, and the last advertising start result. Press Enter if the monitor is configured to send text on Enter. Close any phone BLE test connection, then open the Lens on Specs. Keep the glasses away from north during this test so the manual pulse is easy to identify.

| Step | Specs Logger | Atom serial monitor |
| --- | --- | --- |
| Advertise and find the Atom | `Scan started`, then `Scan found` with RSSI | `Advertising start status=0x00`, or `Last advertising start status=0x00` after `?` |
| Connect | `Calling connectGatt`, then `connectGatt resolved` or a pending/error message | `Central connected`, optionally `MTU changed` |
| Find the writable characteristic | `Rumble service found`, then `Rumble characteristic ready for writes` | GATT service and characteristic UUIDs printed at startup |
| Enter the north trigger window | `Writing … with response (north heading)`, then `acknowledged` | `GATT write at rumble characteristic`, `Received rumble command 0x01`, then `Rumble started via BLE` and `Rumble stopped` |
| Close the Lens | `Closing the GATT handle` if the Lens logs during shutdown | `Central disconnected` with reason, followed by advertising status |

Specs groups its BLE logs by attempt and timestamps them relative to Lens start. Atom timestamps are milliseconds since boot. If the run stalls, capture the lines from both sides starting at that attempt's `Scan started`.

For a phone control test, switch off the Atom and set the LightBlue virtual device name to `SpecsBLE`. Use the service and writable characteristic from the table above. Keep LightBlue open in the foreground while running the Lens. The Lens accepts the advertised service UUID or the test device name, then verifies both GATT UUIDs before sending a write.
