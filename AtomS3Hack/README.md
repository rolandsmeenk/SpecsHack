# AtomS3R rumble receiver

Plug the U059 into the AtomS3R’s Grove port. The yellow wire connects the U059’s DIN to GPIO 2. [AtomS3R pin map](https://docs.m5stack.com/en/core/AtomS3R) · [U059 pin map](https://docs.m5stack.com/en/unit/Unit_Vibrator)

```sh
pio run -e m5stack-atoms3r -t upload
```

Press the AtomS3R's display to arm BLE pairing. The default Wi-Fi or BLE rumble is a 200 ms pulse at 50% PWM intensity.

Bump `kFirmwareVersion` in `src/main.cpp` with each firmware change. The installed version appears at the bottom of the display and in the serial log at startup.

## Wi-Fi vibration trigger

1. Install firmware v1.0.10 or later. Open the PlatformIO Serial Monitor on COM3 at 115200 baud with local echo disabled.
2. Type `wifi` and press Enter. Follow the prompts for the 2.4 GHz network name and password. Press Enter at the password prompt for an open network. The Atom saves the credentials and reconnects on startup. Enter `wifi` again to change networks.
3. Wait for `Rumble server ready at http://...`. Enter `?` to show the address again. Put the computer and Specs on the same local network as the Atom.
4. Open `http://ATOM_IP/health` in a browser to check connectivity. To test the motor from Windows, run `curl.exe -i -X POST http://ATOM_IP/rumble` with the Atom's IP in place of `ATOM_IP`. The Atom returns `202 Accepted` when it queues the request and prints `Rumble started via Wi-Fi` when the motor starts.
5. In Lens Studio, select **SpecsBleTestSender** in the scene and enter the Atom's IPv4 address in **Atom Wi-Fi IP**. Keep **Experimental APIs** enabled and **Use BLE Test** off. Save the Lens and send it to Specs. Pinch and release **Pulse**, **Double**, **Ramp**, or **Heartbeat** above the guided scan controls. Check the Lens for `Atom queued the Wi-Fi rumble command` and the Atom serial monitor for `Rumble started via Wi-Fi`. [Snap local HTTP example](https://www.developers.snap.com/spectacles/about-spectacles-features/asset-library/transformServerPlugin)

The Lens uses `GET /specs-rumble?pulse=1` because Specs received HTTP 405 when sending `POST /rumble` during testing. The health page is separate and can be opened without triggering a pulse.

To test from Lens Studio on the computer, join the same network as the Atom. Select **SPECS 27** and an **Interactive Preview** room in the Preview panel, then click **Reset**. Click a rumble button and look for `Rumble test button pressed` and `Atom queued the Wi-Fi rumble command` in the Logger. The Preview uses manual Wi-Fi commands. Use physical Specs to test Bluetooth or the north trigger.

### Intensity and patterns

With firmware v1.0.14 or later, set **Rumble Intensity (%)** on **Specs BLE Test Sender** in the Inspector. For a motor test, set it to `70`. A value of `1` sends 1% PWM duty, which may be too weak to move the motor. The setting applies to all four test buttons and the north trigger. Each button selects its own pattern. **Rumble Mode** sets the pattern for the north trigger. At 0, the motor stays quiet.

| Mode | Pattern |
| --- | --- |
| `pulse` | One 200 ms beat |
| `double` | Two equal beats with a pause |
| `ramp` | Four steps of increasing strength |
| `heartbeat` | A strong first beat and a softer second beat |

The Atom accepts optional `intensity` and `mode` query parameters on either rumble endpoint. For example, `GET /specs-rumble?pulse=1&intensity=70&mode=heartbeat`. The existing command without parameters still uses the default pulse. Other Lens scripts can call `requestRumble(70, "heartbeat")` on **SpecsBleTestSender** to send a one-off command.

### Continuous heartbeat

Firmware v1.0.15 adds `GET /specs-heartbeat`. Use the Atom's current IP shown by the serial `?` command.

| Request | Effect |
| --- | --- |
| `GET /specs-heartbeat?intensity=45&intervalMs=1000` | Start a heartbeat every second at 45% intensity. |
| `GET /specs-heartbeat?intensity=75&intervalMs=620` | Speed up the running heartbeat and make it stronger. |
| `GET /specs-heartbeat?intensity=0` | Stop the continuous heartbeat. |

`intensity` accepts 0–100. `intervalMs` accepts 300–4000 and measures the time between heartbeat pairs. An optional `leaseMs` turns the heartbeat off if updates stop for that long. The Lens uses a 2500 ms lease and sends a stop when the target leaves its cue range. Turn on **Preview Atom Rumble** in Lens Studio to send the same commands from Interactive Preview. Older firmware uses individual Wi-Fi heartbeat commands.

## BLE vibration trigger

Enable **Use BLE Test** on **SpecsBleTestSender** for direct Bluetooth testing.

| Field | Value |
| --- | --- |
| Advertised name | `AtomS3R Compass` |
| Service UUID | `09f23cbd-8ebe-4784-bb6b-ef88bca10341` |
| Writable characteristic UUID | `09f23cbd-8ebe-4784-bb6b-ef88bca10342` |
| Payload | `0x01` for the default pulse, or three bytes `[0x01, intensity, mode]` with firmware v1.0.14 or later |
| Write type | Write with response or write without response (firmware v1.0.11 or later) |

Send the Lens to Specs, wait for `Rumble characteristic ready for writes` in the Lens Studio Logger, then pinch and release any of the four rumble test buttons. The buttons work at any heading. The Lens also sends a command when the wearer faces within 8° of north. Turn at least 15° away before facing north again to trigger another rumble. Enable location for heading and Extended Permissions in the Specs app. In Lens Studio, Bluetooth uses Experimental APIs.

A test against the Atom uses Write with response by default. To test the other mode, enable **Prefer BLE Write Without Response** and resend the Lens. Confirm receipt in the Atom serial log, which reports the write mode and motor start.

The BLE mode byte is `0` for pulse, `1` for double, `2` for ramp, and `3` for heartbeat. The receiver ignores additional triggers while a pattern is queued or playing. The AtomS3R resumes advertising after disconnect.

The cyan `BLE RX` badge appears for one second after any write to the trigger characteristic. It confirms the write reached the board, including when the firmware ignores the command or the motor is busy.

### BLE pairing

With firmware v1.0.13 or later, press the display button and look for **BLE pairing ready**. You can also type `pair` and press Enter in the Atom serial monitor. Connect or reconnect to **AtomS3R Compass** from your BLE central. The Atom requests Just Works pairing and bonding on that connection, without a PIN. Accept the request if your central shows a prompt. Type `?` to see the bond count and whether a pairing request is armed. Use `pair cancel` before connecting to clear an armed request. [Espressif pairing guide](https://github.com/espressif/esp-idf/blob/master/examples/bluetooth/bluedroid/ble/gatt_security_server/tutorial/Gatt_Security_Server_Example_Walkthrough.md)

The Atom also accepts pairing initiated by a BLE central. Pairing is optional for the rumble characteristic. A device must support the pairing request for a bond to complete.

## Debugging the connection

Open the PlatformIO Serial Monitor at 115200 baud and the Lens Studio Logger. Type `?` in the serial monitor to print the firmware version, whether a BLE central is connected, and the last advertising start result. Press Enter if the monitor is configured to send text on Enter. Close any phone BLE test connection, then open the Lens on Specs. Keep the glasses away from north during this test so the manual pulse is easy to identify.

| Step | Specs Logger | Atom serial monitor |
| --- | --- | --- |
| Advertise and find the Atom | `Scan started`, then `Scan found` with RSSI | `Advertising start status=0x00`, or `Last advertising start status=0x00` after `?` |
| Connect | `Calling connectGatt`, then `connectGatt resolved` or a pending/error message | `Central connected`, optionally `MTU changed` |
| Find the writable characteristic | `Rumble service found`, then `Rumble characteristic ready for writes` | GATT service and characteristic UUIDs printed at startup |
| Pinch **Pulse** at 50% | `Writing 0x01 with response (pulse test button)`, then `acknowledged` | `GATT write at rumble characteristic`, `Received rumble command 0x01`, then `Rumble started via BLE` and `Rumble stopped` |
| Close the Lens | `Closing the GATT handle` if the Lens logs during shutdown | `Central disconnected` with reason, followed by advertising status |

Specs groups its BLE logs by attempt and timestamps them relative to Lens start. Atom timestamps are milliseconds since boot. If the run stalls, capture the lines from both sides starting at that attempt's `Scan started`.

For a phone control test, switch off the Atom and set the LightBlue virtual device name to `SpecsBLE`. Use the service and writable characteristic from the table above. Keep LightBlue open in the foreground while running the Lens. The Lens accepts the advertised service UUID or the test device name, then verifies both GATT UUIDs before sending a write.
