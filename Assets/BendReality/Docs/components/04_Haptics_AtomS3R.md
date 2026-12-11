# 04 Haptics: AtomS3R vibration over BLE

Folders: `Assets/BendReality/Scripts/Haptics/` (Lens) · `AtomS3Hack/` at the repo root (PlatformIO firmware)
Owner: **Roland** · Branch `roland/ble-haptics` · Spec: F5. Starting points: Roland's compass firmware in `AtomS3Hack/`
(the U059 motor already buzzes on a BLE write), and Liam's Specs → ESP32 test in `Assets/SpecsBleTest/`.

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
BLE **disables camera frames** unless Extended Permissions / Experimental APIs are on. Spike **S1** must prove
camera + internet + BLE together on device in the first hour. If they won't coexist, connect BLE only after
capture is finished (capture first, then switch BLE on before `Generating`).

## Portal reveal effects

Open the **Portal Reveal Effects** prefab to edit the shared composition, or edit its scene instance to try a variation. **Opening** plays a blue expanding ring and continuous rumble that rises into the impact and fades with the buzz. **Opening Sound** plays `portalOpeningSound.wav` 0.12 s later to give the motor a head start. Atom firmware v1.0.18 runs the 4.7-second motor envelope locally. Older Wi-Fi firmware plays a short ramp.

Each enabled child with a **PortalEffectCue** can:

- Start at its own time in seconds. Duplicate a child to add beats or offset a single track.
- Play an expanding ring or a visual prefab. Adjust duration, start and end scale, and offset along the portal normal. The default ring also exposes its radius and color. Set visual duration to zero to skip it.
- Play an audio clip at its own volume. Adjust **Start Time (s)** on **Opening Sound** to tune the audio offset. Clear the track to skip audio.
- Trigger an Atom `pulse`, `double`, `ramp`, `heartbeat`, or `portal` at 0–100% intensity. Zero skips the tactile cue. The player's rumble grace period allows a short wait when the sender is busy.

In Interactive Preview, look at the gold sphere for two seconds to reveal the portal. The sphere disappears, the discovery heartbeat stops, and the effect plays at the sphere's position. **Preview Gaze Hold (s)** on **Atom Rumble** controls the hold duration. Assign **Preview Cue** on the player to audition one child at time zero. **Preview Atom Rumble** controls physical rumble. Reset Preview to restore the sphere.

## Integrate the object-gated search

On `harry/game-loop`, `AppController.join()` emits `onAssetReady` when it has built the finished `Asset`. Use `asset.model` as the search gate even though the model is disabled until the portal shows it. `GuidedObjectScan` photo submission and `MeshyUploadTest.onShapeLoaded` happen earlier in this pipeline.

1. Bring the **Atom Rumble** controller and **Portal Reveal Effects** prefab into the game scene. Set the prefab's **Rumble Sender** to the controller, then expose both as component inputs on `AppController`. The imports from `Scripts/Core/AppController.ts` are `../../../SpecsBleTest/Scripts/AtomRumbleController` and `../Haptics/PortalRevealEffects`. Turn off **Preview Direction Cues** in the game scene and leave **Enable North Heading Test** off. The rumble branch's standalone Preview still uses its gold sphere as the stand-in model.
2. In `enterSignal()`, start the existing Geiger detector after the asset is ready. Feed its `currentAim.position` to the rumble controller as a direction from `brHeadPose().position`. Refresh that bearing during `Signal` and `Hunt` so it follows the Geiger aim when the detector snaps to a wall. Keep the model hidden under `BR_ModelRoot` until the portal shows it. Leave `simulateReady` off. Set the Geiger's `volume` to `0`, turn off `playPortalSound`, and leave `hapticMirror` empty when using these feedback cues.

```ts
const model = this.currentAsset?.model;
const aim = this.geiger?.currentAim;
if (model && aim) {
    this.atomRumble?.beginObjectSearch(model, aim.position.sub(brHeadPose().position));
}
```

Calling `beginObjectSearch` again with the same model updates the bearing without restarting the heartbeat. Missing or destroyed models cannot start a search. Destroying the active model stops it. Call `clearDirectionCue()` when a run is cancelled, reset, or leaves the hunt without finding the object.

3. Use `GeigerCounter.onArrived` through `AppController.arrive()` as the wall confirmation. After the round and stage guards, validate the model before advancing to `Portal`. `confirmObjectFound` accepts the active live model once and stops the heartbeat. If the Director opens the portal directly as a rehearsal bypass, check the current model and call `clearDirectionCue()` before advancing.

```ts
const model = this.currentAsset?.model;
if (!model || isNull(model)) return;
if (this.atomRumble && !this.atomRumble.confirmObjectFound(model)) return;
```

4. In `enterPortal()`, after validating `lastHit` and `currentAsset`, call `playFeedbackAt` once with the same wall pose used by the portal team. This plays the authored audio and rumble. The existing `PortalModule.open(hit, asset, done)` handles the visuals and model reveal. `playAt()` and the standalone sphere preview also play the authored preview visuals.

```ts
this.portalFeedback?.playFeedbackAt(hit.position, quat.lookAt(hit.normal, vec3.up()));
```

Keep placement, generation, and reveal state in the experience controller. The effects player owns timing and playback, and shares the existing Atom sender for haptic writes. An accepted event gets the next motor slot ahead of the discovery heartbeat. The audio and visuals run on the authored schedule while the single motor serializes commands. Tune **Heartbeat Audio Delay (ms)** on **Atom Rumble** to give the motor a head start during discovery. **Master Rumble Scale (%)** on the same component scales every Atom effect. At 10%, a cue authored at 65% sends 7% to the motor. At 0%, audio and visuals still play.

## Audio-only fallback

Select **Atom Rumble** in the Lens Studio Scene Hierarchy and use its Inspector.

| Setting | Effect |
| --- | --- |
| **Master Rumble Scale (%)** = **0%** | Mutes every rumble cue in Preview and on Specs. The authored intensities are preserved. |
| **Preview Atom Rumble** off | Mutes physical rumble in Interactive Preview. The settings used on Specs are preserved. |

When the Atom is switched off or unreachable, the discovery heartbeat uses local audio timing based on the user's heading. It keeps playing during reconnect attempts and resumes Atom-synced timing after a continuous heartbeat acknowledgement. Holding your gaze on the gold sphere stops the discovery heartbeat and starts the portal sequence. The portal plays its configured audio and visual cues on schedule even if a rumble cue fails.

### Check the fallback in Preview

1. Unmute Interactive Preview and reset the Lens. With **Preview Atom Rumble** off, turn toward the gold sphere and listen for the heartbeat. The Logger shows `Audio-only heartbeat`.
2. Set a nonzero master scale and turn on **Preview Atom Rumble**. On a reachable Atom running firmware v1.0.16 or later, press the display button to switch rumble off. The Logger reports `The Atom's rumble switch is off`. Confirm that the heartbeat audio continues and that holding your gaze on the sphere plays the portal audio and visuals.
3. Reset Preview and switch rumble back on. Confirm that the Logger reports `Atom acknowledged the continuous heartbeat`.

The Atom acknowledges commands at the board. The Lens has no feedback from the motor itself. If commands are acknowledged and the motor stays silent, set **Master Rumble Scale (%)** to **0%** for audio-only playback.

## Done when
- [ ] Ping from the Lens buzzes the AtomS3R.
- [ ] ModelReady buzzes when generation finishes (the real event, not a button).
- [ ] Proximity speeds up smoothly while walking to a wall; WallLocked fires once at about 2 m.
- [ ] Turning the AtomS3R off mid-demo doesn't break the Lens, and audio cues take over.
