# Risks, spikes, demo plan

## Spikes: run these first (M0)
| ID | Question | How | Pass |
|---|---|---|---|
| **S1** | Do Camera + Internet + BLE work **together** in one Lens on our Specs? | Experimental APIs on. A throwaway script: start a CaptureSession and take 1 capture, then `fetch` any https URL, then BLE Ping (SpecsBleTest) | all 3 log success on device |
| **S2** | Does Meshy accept our request, and how long does it take? | curl with the test key → then a real key with 4 phone photos (data URIs) → retexture with a skin photo | task IDs + GLB URL; times written in 02. **Status:** photos → shape → GLB on Specs works (v1). The GLB is 24 MB and needs a few retries. Retexture not yet tried |
| **S3** | How far away can World Query see a wall? | log `distance` + `normal.y` while walking back from a wall | vertical hits out to ≥ 3 m |
| **S4** | Can the AtomS3R vibrate on command? | flash the Esp32 receiver + motor; Ping from the Lens | buzz |

## Risk register
| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Camera/Internet/BLE can't coexist even with Extended Permissions | M | High | Run them one after another: capture → release the camera → upload → connect BLE. If it still fails, fall back to audio + visual cues |
| Meshy generation is slow (> 3 min) | M | High | Instant photo-skin preview, geometry-only first, `Generating` buzz to fill the wait, a 2nd pre-generated hybrid ready in Demo mode |
| Retexture result doesn't look like the skin photo (style reference only) | H | Med | The photo-skin triplanar is the "truth"; AI skin is the optional extra. Pick skin objects with strong patterns (watermelon, brick, leopard print) |
| Multi-view result is a poor match (busy background, shiny objects) | M | Med | Plain background, matte object, the 70% crop; test objects early (X1) |
| Hackathon wifi is slow or blocks the API | M | High | Phone hotspot; Demo mode with a bundled GLB; backup video |
| World Query range is too short for the "walk to the wall" build-up | M | Med | Start pulses at the first vertical hit; demo from about 4 m away |
| API key leaks through the scene file or git | **Happened** | Med | A real Meshy key is in `Scene.scene` on a public repo. Rotate it now. From now on the key lives only as a Snap Cloud secret |
| GLB too big: 24 MB loads on Specs, but slowly and only after retries | H | High | Shape-only first (no texture, remeshed), base colour only for the skin, measure every file. See 02 §File size |
| A merge breaks `Scene.scene` (no Lens Studio merge driver set up) | M | High | Features live in prefabs. Never hand-merge the scene. Smoke test after every merge (INTEGRATION.md) |
| Meshy deletes outputs after ≤ 3 days, and its URLs expire | H | Low | The Snap Cloud function copies every GLB into our `models` bucket as soon as it's done |
| BLE disconnects mid-demo | M | Low | Reconnect with backoff; firmware failsafe stop; audio fallback |
| Request too big (4 × base64) | L | Med | Drop `stillOutputPx` to 768; send 3 views |
| Specs overheats or drops frames during capture | L | Med | 1024 px stills, stop the camera session after capture, no streaming camera |

## Demo script (about 2.5 min)
1. **(0:00)** "Reality has shapes and it has surfaces. What if you could swap them?" Put on Specs; Start.
2. **(0:15)** Look at the **shape object** (e.g. a trainer) and pinch. Walk the 4 markers (auto-capture ticks).
3. **(0:50)** Look at the **skin object** (e.g. a watermelon). Frame it and pinch.
4. **(1:00)** "It's being forged in the cloud." The progress ring, a gentle breathing buzz on the wrist,
   and the photo-skin preview pops in as soon as the shape is back.
5. **(~1:40)** The wrist **buzzes three times**: ready. "Now I need a wall." Walk; the pulses get faster.
6. **(2:00)** Lock buzz at 2 m. Point and pinch: the **watermelon trainer** appears mounted on the wall.
   Toggle Photo skin ⇄ AI skin. Grab and scale it.
7. **(2:20)** "Shape of one thing, skin of another. We bent reality."

**If anything stalls:** long-pinch → Demo mode → a pre-generated hybrid arrives in 20 s and the wall-finding
still runs live. If the device fails: the backup video.

## Pre-demo checklist
- [ ] Specs charged, Lens pushed, Experimental APIs on
- [ ] AtomS3R charged, advertising, motor strapped on
- [ ] Hotspot on, Meshy credits topped up, Snap Cloud project active (not paused)
- [ ] Demo objects on a plain table, wall within about 5 m of the start spot with clear space
- [ ] Demo mode tested in the last hour
