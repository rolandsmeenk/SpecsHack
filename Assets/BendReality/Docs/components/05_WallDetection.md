# 05 Vertical wall detection + wall placement

**Superseded on 10 Dec.** No wall placer now: the Geiger hunt ends at a wall and a rift opens there. Hunt and
WallSeeker: [SPEC F6](../SPEC.md#f6-geiger-signal-and-hunt-signal-hunt); rift: [F7](../SPEC.md#f7-rift-portal-emerge);
portal contract: [INTEGRATION §10](../INTEGRATION.md#10-0900-plug-ins-portal-and-payoff). Still applies: Key APIs only.
WallFinder and WallPlacer are day-1 history: `WallSeeker` uses 450 cm rays, ±12°, every 150 ms, LOCK at ≤ 220 cm
(SPEC F6.5–F6.6). Sofya's portal plugs in as a `PortalModule`.

Folder: `Scripts/Hunt/` (`WallSeeker`: Claude); `Scripts/Wall/` was never created · Day-1 owner: Sofya, now on the rift
only (`Scripts/Portal/`) · Spec: F6 (WallSeeker), F7 (rift)

## Goal
While in `FindWall`, measure the distance to the vertical surface the user is facing, drive the haptic
pulse rate, lock at ≤ 2 m, then mount the model on the wall.

## Display: the model you receive (day 1, superseded: `ModelResult` is cut; the rift gets an `Asset`)
- Until generation is merged, use **any stand-in model**, such as a GLB or prefab with its longest side scaled to 35 cm.
- Later it arrives as a `ModelResult` from Harry's `GenerationService.onModelReady`, through AppController
  (see [INTEGRATION §3](../INTEGRATION.md#3-the-plug-points)). `object` is disabled and centred on its bounds, and
  `sizeCm` is its size, which you use for the wall offset and the collider.
- `onModelReady` fires **twice**: first the untextured shape, then the skinned model. `swapModel()` replaces the first
  with the second in the same pose, whether it's still a ghost or already on the wall.
- After placement: IK `Interactable` + `InteractableManipulation` + a box collider of `sizeCm`, so the user can grab it.

## Key APIs
```ts
const WorldQueryModule = require("LensStudio:WorldQueryModule")
const opts = HitTestSessionOptions.create()
opts.filter = true
const session = WorldQueryModule.createHitTestSessionWithOptions(opts)
session.start()                       // REQUIRED, or no results
session.hitTest(rayStart, rayEnd, (r: WorldQueryHitTestResult | null) => {
  // r.position: vec3, r.normal: vec3; r is null when there's no hit or the ray is outside the camera FOV
})
session.stop()                        // when leaving FindWall/Placing
```
Results update at about 5 Hz and come from the depth map, so the range is limited. Expect reliable hits
within about 3–4 m and gaps beyond that (measure in spike K3).

## WallFinder.ts
- Each update (throttled to 5 Hz): head = camera world transform. Cast 3 rays from the head, length
  `maxRayCm` (600): forward, and forward yawed ±`sideRayDeg` (15°). Camera forward is **−Z** of the
  camera transform (`transform.back` in Lens terms).
- Hit is **vertical** when `Math.abs(normal.normalize().y) < TUNING.wall.verticalNormalMaxY` (0.25).
- Use the nearest vertical hit. Filter its distance with the median of the last 3 samples.
- Fire `onWallSample(WallSample)`.
- Lock: `distance ≤ lockDistanceCm (200)` → `onLockChanged(true)`. Unlock at `> unlockDistanceCm (230)`.
- No vertical hit for 1.5 s → `WallSample{hit:false}`, so AppController sends a slow "searching" pulse
  (`Proximity` at 1500 ms) or Stop.

Pulse mapping (in `BendRealityTypes.ts`): `proximityIntervalMs(d)` gives 1000 ms at ≥ 600 cm, falling
linearly to 120 ms at 200 cm. AppController → `HapticsLink.send({command: Proximity, intervalMs, strength})`.

### Range fallback
If World Query rarely returns hits beyond 3 m, use one of these:
1. Start the pulses from the first vertical hit instead (rarely a problem indoors).
2. Use `DeviceTracking` world mesh hit tests (`hitTestWorldMesh`), if available on the device build, for longer range.

## WallPlacer.ts
- In `Placing`: run a hit test from the IK targeting ray (the user points at the wall), or head-forward if
  there's no hand.
- Show the `WallGhost` prefab (outline of the model's footprint plus a translucent model) at the hit.
- Orientation: the model faces out of the wall. `rot = quat.lookAt(normal, vec3.up())`; if the wall normal is
  nearly vertical, it isn't a wall, so reject it.
- Position: `hit.position + normal * (halfDepthCm + wallGapCm)`, where half-depth comes from ModelNormalizer.
- Pinch → `place()`: reparent the model to a world-space `BR_WallAnchor`, play the reveal effect, stop the
  session, and send `Stop` haptics.

## Editor / Preview
World Query gives partial results in Preview with a simulated room. Add a `debugDistanceCm` slider input
that overrides the sample, so the haptics and UI can be tested without walking.

## Done when (day 1, superseded: don't build)
- [ ] On device: facing a wall from 5 m gives samples with `isVertical = true`, and the distance drops while walking.
- [ ] The floor and tables never count as walls.
- [ ] It locks at about 2 m with no flicker (hysteresis works).
- [ ] The placed model sits flush, upright, and faces the user.
