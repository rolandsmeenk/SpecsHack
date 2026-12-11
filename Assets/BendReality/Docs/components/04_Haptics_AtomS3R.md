# 04 Haptics: AtomS3R vibration over BLE

**Superseded on 10 Dec.** The Geiger counter is built into the Lens (clicks and a dosimeter; see
[SPEC F6](../SPEC.md#f6-geiger-signal-and-hunt-signal-hunt)). The AtomS3R is an optional Wi-Fi mirror of it (no BLE),
go/no-go at 10:15; `roland/rumble` is not merged. Still applies: the Hardware section. The Wi-Fi endpoints
(`GET /specs-rumble`, `GET /health`) are on `roland/rumble`. The BLE layout, command protocol, `HapticsLink` and
firmware sections below are day-1 history, not in the film build.

Owner: **Roland** · Branch `roland/rumble` (not merged) · Spec: F6.10 · Lens side: the `HapticMirror` adapter on
GeigerCounter's `hapticMirror` input (`setLevel(0..3)`); there is no `Scripts/Haptics/` folder. Firmware: `AtomS3Hack/`
at the repo root (PlatformIO). Day-1 starting points: Roland's compass firmware (the U059 motor buzzes on a BLE write)
and Liam's Specs → ESP32 test in `Assets/SpecsBleTest/`.

## Hardware
- **M5Stack AtomS3R** (ESP32-S3) as a BLE peripheral.
- Vibration motor (coin ERM or the M5 Vibration Motor Unit) on a Grove/GPIO pin, through a transistor or
  driver; never drive a motor directly from the GPIO. PWM with `ledcWrite` for strength.
- Optional: the AtomS3R's built-in display shows the mode, which helps for debugging and looks good on stage.
- Power: USB battery pack or a LiPo base. Strap it to the wrist (or hold it) for the demo.

## BLE layout (the constants live in `Scripts/Core/BendRealityTypes.ts` → `BLE`)
| | UUID | Props | Notes |
|---|---|---|---|
| Service | `09f23cbd-8ebe-4784-bb6b-ef88bca10341` | | same as the existing SpecsBleTest, so the old sender still works |
| Test char | `…10342` | write | existing: `0x01` = ping |
| **Command char** | `…10343` | write, write-no-response | haptic commands (below) |
| Status char | `…10344` | read, notify | `[batteryPct, mode]`, optional |
Advertised name: `BendReality Haptics`. The Lens scans with a **service UUID** filter, as in SpecsBleTest.

## Command protocol (`HapticCommand`, built with `encodeHaptic()`)
| Bytes | Name | Firmware behaviour |
|---|---|---|
| `00` | Stop | motor off, mode idle |
| `01` | Ping | 1 short buzz (100 ms) |
| `10` | ModelReady | 3 × (400 ms on, 200 ms off), then idle |
| `20 II SS` | Proximity | repeat a 60 ms pulse at strength `SS` every `II×10` ms until the next command. **Failsafe:** stop if no command arrives for 3 s |
| `21` | WallLocked | 2 × (150 ms strong, 100 ms off), then idle |
| `30` | Generating | slow "breath": 80 ms soft pulse every 2 s until the next command |

The Lens sends `Proximity` again only when the interval changes by more than 10%, plus a keep-alive every
1.5 s, so the 3 s failsafe never trips while the user is walking.

## Lens side: `HapticsLink.ts`
- `@input bluetoothModule: Bluetooth.BluetoothCentralModule`: reuse the existing
  `Assets/SpecsBleTest/Scripts/Specs BLE Test Module.bluetoothCentralModule` asset.
- `connect()`: `startScan([filter(serviceUuid)], settings{timeoutSeconds:15}, () => true)` →
  `connectGatt(addr)` → `getService` → `getCharacteristic(commandCharUuid)`. Keep the GATT **open**
  (SpecsBleTest closes it after one write; we must not).
- `onConnectionStateChangedEvent` → on disconnect, retry with backoff (2 s, 4 s, 8 s) and fire `onConnectionChanged`.
- `send(msg)`: serialised queue (one write in flight at a time), `writeValue(encodeHaptic(msg))`.
- Editor: `isEditor()` → mock that prints `[Haptics] Proximity 340ms` and flashes a UI dot.
- Fallback when not connected: AppController plays the matching audio cue (`Audio/Ready`, `Audio/Lock`,
  `Audio/Tick`) and shows a visual pulse.

## Firmware: extend `AtomS3Hack/src/main.cpp`
It already advertises the service, receives `0x01` on the test characteristic and drives the motor on GPIO 2. Add:
- Add the command characteristic (WRITE | WRITE_NR) and the status characteristic (READ | NOTIFY).
- Run a non-blocking pattern engine in `loop()` with `millis()` and no `delay()`: current mode, next toggle
  time, strength.
- `onWrite` only parses the bytes and sets the mode/params; no buzzing inside the callback.
- `onDisconnect` → `Stop` + `startAdvertising()`.
- Board: M5Stack AtomS3R in Arduino IDE / PlatformIO (`M5Unified`). Pin: set `MOTOR_PIN` to the Grove signal pin used.

## Platform constraint
BLE **disables camera frames** unless Extended Permissions / Experimental APIs are on. Spike **K1** must prove
camera + internet + BLE together on device in the first hour. If they won't coexist, connect BLE only after
capture is finished (capture first, then switch BLE on before `Generating`).

## Done when
Day 1's BLE list is superseded: don't build it. For the film the only bar is the 10:15 GO
([SPEC F6.10](../SPEC.md#f6-geiger-signal-and-hunt-signal-hunt)):
- [ ] The Atom buzzed live from the Lens on device, over Wi-Fi on the phone hotspot (`rumbleIntensity` 50).
- [ ] With the Atom off or unreachable, the Lens carries on: the mirror switches itself off after a failed `/health` or
      2 slow or failed calls.
