# Bend Reality: bird's-eye view

**Catch two textures. Splice them. Follow the ticks.** On Specs you scan a real object, and while Meshy brews its 3D
shape in Snap Cloud you draw glowing loops in the air to cut two textures out of the room. One pinch splices them into
a hybrid skin. When the shape is back, a Geiger counter goes off: turn till it screams, walk till it roars, and a rift
opens in the wall. Your object comes out of it wearing the hybrid, and the skin spreads across the wall. We film it on
Fri 11 Dec from 11:00. Full spec: [SPEC.md](SPEC.md).

## The loop and who owns each part

```
 ┌──────────────────────┐  Brew it: 4 photos  ┌─────────────────────────────┐
 │ 1 SCAN a shape       │ ──────────────────► │ BREW              (Harry)   │
 │   Harry + Liam       │                     │ Snap Cloud ─► Meshy         │
 │   (frozen, works)    │                     │ shape only, ~45–70 s,       │
 └──────────┬───────────┘                     │ runs while you catch        │
            ▼                                 └──────────────┬──────────────┘
 ┌──────────────────────┐                                    │
 │ 2 CATCH A, CATCH B   │                                    │
 │   SkinGrab           │                                    │
 │   Julia + Claude     │                                    │
 └──────────┬───────────┘                                    │
            ▼                                                │
 ┌──────────────────────┐                                    │
 │ 3 SPLICE A × B       │                                    │ shape loaded
 │   SkinMixer (Claude) │                                    │
 │   keeps A and B      │                                    │
 └──────────┬───────────┘                                    │
            ▼                                                ▼
 ┌─────────────────────────────────────────────────────────────────────────────┐
 │ ASSET READY AppController (Harry + Claude): hybrid skin on the hidden shape │
 └──────────────────────────────────────┬──────────────────────────────────────┘
                                        ▼
 ┌─────────────────────────────────────────────────────┐
 │ 4 SIGNAL + HUNT     Geiger counter (Claude)         │ ┄┄► AtomS3R wrist buzz
 │   turn till it screams, walk, LOCK → WallHit        │     (Roland, optional,
 └──────────────────────────┬──────────────────────────┘      go/no-go 10:15)
                            ▼
 ┌─────────────────────────────────────────────────────┐
 │ 5 RIFT + EMERGE     Sofya's portal, or PortalLite   │
 │   PortalModule.open(hit, asset, done)               │
 └──────────────────────────┬──────────────────────────┘
                            ▼
 ┌─────────────────────────────────────────────────────┐
 │ 6 PAYOFF            TilePayoff (Claude)             │
 │   PayoffModule.play(asset, hit, anchor, done)       │
 └──────────────────────────┬──────────────────────────┘
                            ▼
 ┌─────────────────────────────────────────────────────┐
 │ 7 CAUGHT            A + B = hybrid                  │ ── Again ──► back to 2 CATCH
 └─────────────────────────────────────────────────────┘    (same shape, no new brew)
```

Every arrow goes through **AppController** (`Scripts/Core/`), the only writer of `AppStage`. Sofya's portal plugs in
through `PortalModule` ([SPEC §4](SPEC.md#the-contract)); our `PortalLite` holds the slot until hers passes Gate 1, and
`TilePayoff` fills the payoff slot. Liam's effect is a skin: AppController puts his layered A + B skin on the object at
the asset-ready join. Every stage's UI comes from `Scripts/UI/BRTheme.ts`, so the whole Lens reads as one product.
Harry cares a lot about that: one cohesive UI, not five demos.

## Who owns which beat tomorrow

| Beat (shots) | Owner tomorrow | Code | Branch / source | If it isn't ready |
|---|---|---|---|---|
| Scan (S3) | Harry (Liam's scan, frozen) | `Scripts/Capture/` | `staging` | Director Cached shape |
| Brew | Harry | `Scripts/Generation/`, `/supabase/` | `staging` | Cached shape, bundled GLB |
| Catch (S4–S5) | Julia (device tuning at 09:10) + Claude | `Scripts/SkinCapture/SkinGrab.ts` | `harry/game-loop`, then `julia/skin-grab-tune` at 09:45 | Test textures, `grabCentre`, Julia's prototype project |
| Splice (S6) | Claude; Julia pins the film seed | `Scripts/SkinCapture/SkinMixer.ts`, FlowHUD | `harry/game-loop` | Test textures (the splice code is real either way) |
| Signal + hunt (S8–S9) | Claude builds; Harry tunes on location, Julia + Sofya run walk tests 2–3 | `Scripts/Hunt/` | `harry/game-loop` | Open it here; Director Open rift here |
| Wrist buzz (S14) | Roland | `AtomS3Hack/`, `HapticMirror` | `roland/rumble`: not merged; hardware files only after a 10:15 GO | cut from the film |
| Rift + emerge (S1, S10, S11) | Sofya | `Scripts/Portal/`, `Prefabs/Portal.prefab` | `sofya/portal` (no commits yet) | `PortalLite` + `Emerge` (Claude) |
| Liam's skin (S11) | Liam explains, Claude builds (T11) | `Scripts/Skin/`, the layered skin material | Liam's [handoff MD](Object%20Reprojection%20and%20Seamless%20Tile%20Handoff.md) (arrived 22:55) | The static hybrid skin |
| Payoff (S12) | Claude | `Scripts/Hunt/TilePayoff.ts` | `harry/game-loop` | The T7 stub skips the payoff |
| Title, Caught, Error, Director (S2, S13) | Harry + Claude | `Scripts/Core/AppController.ts`, `Scripts/UI/` | `harry/game-loop` | – |
| The look, every beat | Harry + Claude | `Scripts/UI/BRTheme.ts` | `harry/game-loop` | – |
| `Scene.scene`, merges, gates | Harry | `Assets/Scene.scene` | `staging` (→ `main` after the rehearsals) | roll back to `harry/day1-end` or tag `film-1100` |

On the shoot: see [DAY2_PLAN, Roles on set](DAY2_PLAN.md#roles-on-set).

## Where we are (10 Dec, 23:05)
- ✅ **The loop is locked.** Defaults taken (Harry can overrule): SPLICE is a deliberate pinch; on-screen nouns are
  splice / hybrid / rift; colour-word texture names are a Should; the hero object is a matte trainer or toy dinosaur;
  Space Grotesk + Space Mono go in tonight; the AiPreviewAgent Handler comes out of `Scene.scene` before committing;
  `harry/game-loop` merges tonight after a Preview click-through; PR #6 gets a comment and goes to draft.
- ✅ **Contract** in `Scripts/Core/BendRealityTypes.ts` compiles: the new `AppStage` values, `WallHit`, `Asset`,
  `PortalModule`, `PayoffModule`.
- ✅ **`BRTheme.ts`**: the shared look (colours, sizes, motion, every on-screen line, layout helpers).
- ✅ **`SkinMixer.ts`**: two textures → one seamless 512² hybrid.
- 🟨 **SkinGrab port** (Claude): pause, flash, click, so the arm is out of the photo; auto-save; 2 slots; tap a tile to
  re-catch; SPLICE keeps A and B; UI rebuilt from `BRTheme`; a minimal prefab built through the Lens Studio MCP. Julia is
  co-author; PR #6 is ported, not merged.
- 🟨 **Geiger counter** (Claude, started 22:45): clicks and a dosimeter, all in the Lens. The SFX are in `Audio/Geiger/`;
  `GeigerCounter`, `DosimeterUI`, `GeigerTarget` and `WallSeeker` are written.
- 🟨 **Liam's skin** (Claude, since 23:00): his MD's local seamless tile (`Scripts/Skin/TilePixels.ts`) and a layered
  A + B material.
- ⬜ AppController, FlowHUD, Director panel, the `MeshyUploadTest` hooks, `PortalLite`, `Emerge`, `TilePayoff`.
- ✅ From day 1: the guided scan works on Specs (centring good, turn mode framed well); Snap Cloud → Meshy → shape and
  the triplanar skin work in Preview.
- ⬜ **Never run on Specs:** Snap Cloud → GLB → skin. First device run tonight if the Specs are at hand, else 09:10.
  Gate 0 is 09:30.
- **Git:** `staging` = `origin/staging` = `72e59e1`. Tonight's work is in the working tree, uncommitted. It lands in
  three PRs tonight: hygiene → contract + theme → game loop ([Merge order](DAY2_PLAN.md#merge-order)).
- **Sofya:** `sofya/portal` still has no commits. A Slack message is drafted for her on how to commit and push tonight.
  `PortalLite` is the fallback; hers is preferred if it passes Gate 1 (09:50).
- **Liam:** his MD arrived at 22:55 ([handoff MD](Object%20Reprojection%20and%20Seamless%20Tile%20Handoff.md)): a scrolling object-space skin, not a payoff; it ran in
  Preview only. Still to ask: is it the one effect he'd film, did it ever run on Specs? **Open for Harry:** keep its
  optional AI edit (Remote Service Gateway, an OpenAI token) out of the film ([INTEGRATION §10](INTEGRATION.md#liams-skin-built-from-his-md))?
- **Roland:** `roland/rumble` is not merged (its `brick.png.meta` would break the skin material). The Atom is an
  optional Wi-Fi mirror of the Geiger; go/no-go at 10:15.
- **Times:** hard stop 02:00 tonight. Stand-up 09:00 Fri, freeze 10:15, filming 11:00.

## Read next
- [DAY2_PLAN.md](DAY2_PLAN.md): tonight to 02:00, the morning, the gates and the shot list. **Read this at 09:00.**
- [TASKS.md](TASKS.md): the board.
- [SPEC.md](SPEC.md): the loop, the requirements and the film checklist.
- [INTEGRATION.md](INTEGRATION.md): branches, merging, and the rules for plugging in the portal and the payoff.
- [ARCHITECTURE.md](ARCHITECTURE.md): modules, the state machine and the scene layout.
- [components/06_UI_UX.md](components/06_UI_UX.md): the look: palette, type, motion, copy.
- [RISKS_AND_DEMO.md](RISKS_AND_DEMO.md): risks and fallbacks.
