<h1 align="center">
  <img src="README-ref/ceramic-compass-logo.png" alt="Ceramic Compass" width="560">
</h1>

<p align="center"><strong>Catch two textures. Splice them. Follow the ticks.</strong></p>

A Lens for Snap Specs, built in two days for a Specs hackathon on the theme *Bend Reality* (10–11 Dec 2026). You scan
a real object. While its 3D shape brews in the cloud, you draw loops in the air to catch two textures from the room and
splice them into one hybrid skin. Then a Geiger counter goes off. Turn till it screams, walk till it roars, and a rift
opens in the wall. Your object comes out wearing the hybrid, and reality bends around it.

## How it plays

```mermaid
flowchart LR
  scan["Scan a real object<br/>4 stills"] -->|"Brew it"| catch["Catch two textures<br/>draw a loop in the air"]
  scan -.->|"meanwhile, Meshy<br/>brews the shape"| skin
  catch -->|"SPLICE"| splice["Splice A × B<br/>one hybrid skin"]
  splice --> skin["The hybrid goes<br/>on the shape"]
  skin --> hunt["Geiger hunt<br/>follow the ticks"]
  hunt -->|"LOCK"| rift["A rift opens<br/>in the wall"]
  rift --> payoff["Your object comes out<br/>and reality bends"]
  payoff -->|"Again"| catch

  classDef ice fill:#8CD9FF,stroke:#0E0F12,color:#0E0F12
  classDef rift fill:#F190FF,stroke:#0E0F12,color:#0E0F12
  classDef lime fill:#D5FD51,stroke:#0E0F12,color:#0E0F12
  class scan,catch ice
  class splice,skin,rift,payoff rift
  class hunt lime
```

1. **Scan.** Frame the object in a guide cube and take four stills (front, left, back, right). Pinch **Brew it**.
2. **Catch.** The shape starts generating in the cloud, about 45–70 s. You don't wait: draw a glowing loop round any
   surface in the room to cut its texture out, then a second one.
3. **Splice.** One pinch splices the two catches into a seamless hybrid through one of Liam's alpha patterns. If the
   shape still isn't back, catch another pair while you wait.
4. **Hunt.** The Geiger counter picks a spot on a wall somewhere around you. It clicks faster as you face it and roars
   as you walk to it. An optional wrist buzzer beats faster too.
5. **Rift.** At the wall, a portal opens with a whoomp and a rumble on your wrist. Your object comes out wearing the
   hybrid. Grab it.
6. **Payoff.** Reality bends a different way each round: the skin spreads across the wall, copies of your object pour
   out and pile on the floor, or a stranger's face gets the object.
7. **Caught.** A card shows A + B = the hybrid. **Again** catches new textures for the same shape.

## How it works

```mermaid
flowchart LR
  wearer(("Wearer"))

  subgraph specs["Snap Specs"]
    lens["Ceramic Compass Lens<br/>TypeScript in Lens Studio"]
  end

  subgraph cloud["Snap Cloud (supabase/)"]
    fn["Edge function: meshy<br/>shape · status · skin · reskin"]
    db[("Postgres<br/>generations, rate caps")]
    st[("Storage<br/>captures · models")]
  end

  meshy["Meshy API<br/>multi-image-to-3d"]
  atom["AtomS3R + vibration unit<br/>on the wrist (AtomS3Hack/)"]

  wearer -->|"pinch, gaze, walk"| lens
  lens -->|"HTTPS: 4 photos, then status polls"| fn
  fn --> db
  fn -->|"photos in, GLB out"| st
  fn -->|"API key lives only here"| meshy
  meshy -->|"finished GLB"| fn
  st -->|"GLB via RemoteMediaModule"| lens
  lens -->|"Wi-Fi HTTP on a phone hotspot"| atom

  classDef ext fill:#E8E8E4,stroke:#0E0F12,color:#0E0F12
  classDef rift fill:#F190FF,stroke:#0E0F12,color:#0E0F12
  classDef lime fill:#D5FD51,stroke:#0E0F12,color:#0E0F12
  class fn,db,st,meshy ext
  class lens rift
  class atom lime
```

- **One state machine.** `AppController` is the only code that changes the stage (`Title → Intro → ScanShape → Catch →
  Splice → Brewing → Signal → Hunt → Portal → Emerge → Payoff → Caught`). Modules expose methods and fire events, and
  never call each other. Every timed stage has a watchdog, so a module that never answers can't stall the Lens.
- **Plug-in slots.** The portal and the payoff sit in duck-typed slots on `AppController`, so a teammate's effect plugs
  in without being imported. Our own fallbacks (`PortalLite`, `TilePayoff`) take over when a slot is empty.
- **The cloud does the waiting.** The Lens sends four photos to our Snap Cloud function, which holds the Meshy key,
  caps how many generations anyone can start, and copies each finished GLB into our own bucket. The Lens polls, then
  loads the GLB at runtime.
- **The skin is the wearer's own.** The two catches become seamless tiles. A Shader Graph material (`SkinLayers`)
  projects them onto the shape triplanar, each scrolling its own way, spliced by the same alpha pattern as the hybrid.
- **Finding the wall.** `WallSeeker` casts World Query rays from the head to find a real vertical surface. The Geiger
  clicks play on a low-latency audio pool, and the wrist buzzer's heartbeat speeds up as you face the target.
- **One look.** Every screen is built at runtime with UIKit from one theme, `BRTheme.ts`. It uses bright colours only,
  because the Specs display is additive and black shows as see-through.

More diagrams (the module map, the stage machine, the brew sequence and the skin pipeline):
[Assets/BendReality/Docs/DIAGRAMS.md](Assets/BendReality/Docs/DIAGRAMS.md).

## Team

| | Built |
|---|---|
| **Harry Foley** | Integration and the game loop, the guided scan, the Snap Cloud and Meshy pipeline |
| **Julia Halasy** | The texture catch: SkinGrab grew from her TextureGrab prototype |
| **Liam O'Neill** | The scrolling reprojected skin, the splice alpha patterns, the logo intro; co-built the scan; directed the film |
| **Roland Smeenk** | The AtomS3R wrist buzzer (firmware and Lens side), the portal reveal rumble, the cue sounds |
| **Sofya Rakitina** | The portal: its look and its screen-inversion shader |

Much of the code was written with [Claude Code](https://claude.com/claude-code).

## Repository

```
Assets/BendReality/
  Scripts/
    Core/         AppController (the stage machine), DirectorPanel, shared types, skin assembly
    Capture/      the guided object scan
    SkinCapture/  SkinGrab (the texture catch), SkinMixer and AlphaPatterns (the splice)
    Generation/   Snap Cloud and Meshy clients, GLB loading
    Skin/         seamless tiles and the layered scrolling skin
    Hunt/         Geiger counter, dosimeter, target, WallSeeker
    Portal/       SofyaPortal, PortalLite (fallback), Emerge
    Payoff/       PayoffDeck and its effects: SurfaceTakeover, SpillPayoff, FaceBomb, TilePayoff (fallback)
    Haptics/      direction cues and the portal reveal for the wrist buzzer
    UI/           BRTheme (the shared look) and FlowHUD (every on-screen card)
  Docs/           spec, architecture, integration guide, diagrams
supabase/         Snap Cloud backend: migrations and the `meshy` edge function
AtomS3Hack/       AtomS3R firmware (PlatformIO)
tools/meshy-bench Meshy and Snap Cloud benchmarks
```

## Running it

**You need:** Lens Studio 5.25 and Snap Specs. The repo uses Git LFS, so clone it with LFS installed; a ZIP download
won't contain the models, textures or audio.

1. Open `BaseTemplateWithExamples.esproj` in Lens Studio. Experimental APIs are already on, because the Lens uses the
   camera and the internet in one session.
2. **In Preview,** turn on `demoMode` on `BR_AppController`. Submitted photos then load a banked shape instead of
   generating one, so a run costs no Meshy credits. The Director panel (a 2 s long pinch on the wordmark or the step
   tag) jumps to any beat: Cached shape, Test textures, Force signal, Open rift here, Replay payoff, Next effect.
3. **On Specs,** push the Lens from Lens Studio. The hunt and the rift need real walls.

**Backend (only to host your own).** The Lens calls the Snap Cloud project named in
`Scripts/Generation/SnapCloudConfig.ts`. To run your own, use the Supabase CLI with your Snap Cloud profile:

```sh
supabase --profile snap link --project-ref <your-project-ref>
supabase --profile snap db push                                   # tables, buckets, rate caps
supabase --profile snap secrets set MESHY_API_KEY=<your-meshy-key>
supabase --profile snap functions deploy meshy
```

Then put your function URL and anon key in `SnapCloudConfig.ts`. The anon key is public by design. Never put the Meshy
key or the service-role key in the Lens: this repo is public.

**Wrist buzzer (optional).** Flash `AtomS3Hack/` to an M5Stack AtomS3R with a vibration unit, join it to the same
2.4 GHz hotspot as the Specs, and enter its IP on the `Atom Rumble` object. Steps are in
[AtomS3Hack/README.md](AtomS3Hack/README.md). The Lens works without it.

## Docs

- [Overview](Assets/BendReality/Docs/OVERVIEW.md): the loop and who built what
- [Spec](Assets/BendReality/Docs/SPEC.md): requirements and scope
- [Architecture](Assets/BendReality/Docs/ARCHITECTURE.md) and [diagrams](Assets/BendReality/Docs/DIAGRAMS.md)
- [Integration](Assets/BendReality/Docs/INTEGRATION.md): branches, merging, and the portal and payoff contracts

Built on Snap's *Base Template With Examples* for Specs (Interaction Kit, UI Kit).
