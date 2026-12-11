# Ceramic Compass: system diagrams

Mermaid diagrams of the Lens as built on `staging` on 11 Dec, plus Liam's logo intro and Roland's cue sounds from the
`harry/integrate-intro-sound` merge. GitHub renders them; so does VS Code's Markdown preview with a Mermaid extension.
The prose behind them is in [ARCHITECTURE.md](ARCHITECTURE.md) and [INTEGRATION.md](INTEGRATION.md).

Colours follow BRTheme's three registers: **Capture Ice** for READ (scan, catch), **Rift Magenta** for BEND (splice,
rift, payoff), **Signal Lime** for YOU (the hunt). **Signal Amber** is the alarm: the signal and errors.

1. [System context](#1-system-context): the Lens, Snap Cloud, Meshy and the wrist buzzer
2. [Inside the Lens](#2-inside-the-lens): modules and who calls whom
3. [The player's flow](#3-the-players-flow): what the wearer does, start to finish
4. [The stage machine](#4-the-stage-machine-appstage): `AppStage`, the timers and the error paths
5. [Brewing the shape](#5-brewing-the-shape): four photos to a GLB through Snap Cloud
6. [From two catches to one skin](#6-from-two-catches-to-one-skin): how the textures reach the object

## 1. System context

The Lens never talks to Meshy directly. Our Snap Cloud function holds the API key, caps how many generations anyone
can start, and copies each finished GLB into our own bucket. The AtomS3R is optional: the hunt still sounds without it.

```mermaid
flowchart LR
  wearer(("Wearer"))

  subgraph specs["Snap Specs"]
    lens["Ceramic Compass Lens<br/>TypeScript in Lens Studio"]
  end

  subgraph cloud["Snap Cloud (supabase/)"]
    fn["Edge function: meshy<br/>shape · status · skin · reskin"]
    db[("Postgres<br/>generations table<br/>reserve_generation caps")]
    st[("Storage<br/>captures · models")]
  end

  meshy["Meshy API<br/>multi-image-to-3d"]
  atom["AtomS3R + vibration unit<br/>buzzes the wearer's wrist<br/>(AtomS3Hack/)"]

  wearer -->|"pinch, gaze, walk"| lens
  lens -->|"HTTPS: 4 photos, then status polls"| fn
  fn --> db
  fn -->|"photos in, GLB out"| st
  fn -->|"API key lives only here"| meshy
  meshy -->|"finished GLB"| fn
  st -->|"GLB via RemoteMediaModule"| lens
  lens -->|"Wi-Fi HTTP on a phone hotspot<br/>/specs-heartbeat · /specs-rumble"| atom

  classDef ext fill:#E8E8E4,stroke:#0E0F12,color:#0E0F12
  classDef rift fill:#F190FF,stroke:#0E0F12,color:#0E0F12
  classDef lime fill:#D5FD51,stroke:#0E0F12,color:#0E0F12
  class fn,db,st,meshy ext
  class lens rift
  class atom lime
  style specs fill:#FDF0FF,stroke:#F190FF
  style cloud fill:#FAFAF8,stroke:#A3A39E
```

## 2. Inside the Lens

AppController is the hub: it is the only code that changes `AppStage`, and modules never call each other. The portal
and the payoff sit in duck-typed slots, so a teammate's code plugs in without being imported, and our own fallback
(PortalLite, TilePayoff) takes over when a slot is empty.

```mermaid
flowchart TB
  app{{"AppController<br/>the only writer of AppStage"}}
  hud["FlowHUD · DirectorPanel · PlaceholderSound<br/>every screen built from BRTheme"]
  types[/"BendRealityTypes: the shared contract<br/>AppStage · WallHit · Asset · PortalModule · PayoffModule"/]

  subgraph read["READ: scan and catch"]
    scan["GuidedObjectScan<br/>RightCameraAim · CubeSizeHandle · ImageEncoder"]
    grab["SkinGrab<br/>draw a loop, catch A and B"]
  end

  subgraph gen["Generation"]
    mut["MeshyUploadTest<br/>generate · poll · load the GLB · banked shape"]
    scp["SnapCloudProvider"]
  end

  subgraph skin["Skin"]
    mix["SkinMixer + AlphaPatterns<br/>A × B → the hybrid"]
    asm["SkinAssembly<br/>SeamlessTile · SkinLayers material"]
  end

  subgraph hunt["YOU: the hunt"]
    geiger["GeigerCounter<br/>DosimeterUI · HuntMath"]
    target["GeigerTarget<br/>where the rift will be"]
    seek["WallSeeker<br/>World Query rays"]
    rumble["AtomRumbleController<br/>DirectionCueFinder · WifiHeartbeat"]
  end

  subgraph bend["BEND: rift and payoff"]
    portal["portalSlot<br/>SofyaPortal, else PortalLite"]
    reveal["PortalRevealEffects<br/>rift sound + portal rumble"]
    emerge["Emerge"]
    deck["payoffSlot: PayoffDeck<br/>SurfaceTakeover · SpillPayoff · FaceBomb<br/>else TilePayoff"]
  end

  types -.- app
  app -->|"onStageChanged"| hud
  scan -->|"submitCapturedViews(4 photos)"| app
  app -->|"generateShape"| mut
  mut --> scp
  mut -->|"onShapeLoaded"| app
  app -->|"begin · end"| grab
  grab -->|"onPairReady(A, B)"| app
  app -->|"combineSkins"| mix
  app -->|"assembleSkin"| asm
  app -->|"startSignal"| geiger
  geiger --> target
  geiger --> seek
  geiger -->|"onArrived(WallHit)"| app
  app -->|"beginObjectSearch"| rumble
  app -->|"open(hit, asset)"| portal
  app -->|"playFeedbackAt"| reveal
  reveal --> rumble
  app -->|"play(model, anchor)"| emerge
  app -->|"play(asset, hit, anchor)"| deck

  classDef hub fill:#0E0F12,stroke:#D5FD51,color:#F2F2EF,stroke-width:2px
  classDef ice fill:#8CD9FF,stroke:#0E0F12,color:#0E0F12
  classDef rift fill:#F190FF,stroke:#0E0F12,color:#0E0F12
  classDef lime fill:#D5FD51,stroke:#0E0F12,color:#0E0F12
  classDef plain fill:#F2F2EF,stroke:#0E0F12,color:#0E0F12
  class app hub
  class scan,grab ice
  class mix,portal,reveal,emerge,deck rift
  class geiger,target,seek,rumble lime
  class hud,types,mut,scp,asm plain
  style read fill:#EEF9FF,stroke:#8CD9FF
  style hunt fill:#F8FFE3,stroke:#D5FD51
  style bend fill:#FDF0FF,stroke:#F190FF
  style gen fill:#FAFAF8,stroke:#A3A39E
  style skin fill:#FAFAF8,stroke:#A3A39E
```

## 3. The player's flow

What the wearer does. The shape brews in Snap Cloud while they catch textures, so the wait is the game.

```mermaid
flowchart TD
  open(["Open Ceramic Compass on Specs"]) --> title["Title card<br/>Catch two textures. Splice them. Follow the ticks."]
  title -->|"pinch Start"| intro["Intro<br/>the ceramic compass logo"]
  intro --> scan["Scan a real object<br/>turn or walk round it, 4 stills, review"]
  scan -->|"pinch Brew it"| catch["Catch<br/>draw a loop in the air round a texture"]
  scan -.->|"at the same moment"| brew[["The shape brews in Snap Cloud<br/>about 45–70 s"]]
  catch --> two{"Two textures<br/>caught?"}
  two -->|"not yet"| catch
  two -->|"pinch SPLICE"| splice["Splice A × B<br/>into one hybrid skin"]
  splice --> back{"Is the shape<br/>back yet?"}
  back -->|"no"| brewing["Brewing<br/>catch another pair while you wait"]
  brewing --> back
  brew -.->|"GLB loaded"| back
  back -->|"yes"| join["The hybrid skin goes on the hidden shape"]
  join --> signal["SIGNAL<br/>the Geiger counter goes off"]
  signal --> hunt["Hunt<br/>turn till it screams, walk till it roars<br/>the wrist buzz speeds up as you close in"]
  hunt --> near{"At the wall<br/>and on target?"}
  near -->|"not yet"| hunt
  near -->|"LOCK, or Open here"| rift["A rift opens in the wall<br/>whoomp + wrist rumble"]
  rift --> out["Your object comes out<br/>wearing the hybrid"]
  out -->|"grab it, or wait 3 s"| payoff["Payoff: reality bends<br/>the wall takes the skin, copies spill out,<br/>or a face gets the object"]
  payoff --> caught["Caught card<br/>A + B = hybrid"]
  caught -->|"Again: same shape, new textures"| catch
  caught -->|"long-press Again: rescan"| scan
  caught -->|"Done"| title

  classDef ice fill:#8CD9FF,stroke:#0E0F12,color:#0E0F12
  classDef rift fill:#F190FF,stroke:#0E0F12,color:#0E0F12
  classDef lime fill:#D5FD51,stroke:#0E0F12,color:#0E0F12
  classDef amber fill:#FFB23F,stroke:#0E0F12,color:#0E0F12
  classDef plain fill:#F2F2EF,stroke:#0E0F12,color:#0E0F12
  class scan,catch,two,brewing ice
  class splice,join,rift,out,payoff,caught rift
  class hunt,near lime
  class signal amber
  class open,title,intro,brew,back plain
```

## 4. The stage machine (`AppStage`)

The developer's view of the same loop. Every stage change goes through `AppController.setStage`, which logs one
`[BR] <stage> …` line. Each timed stage has a watchdog, so a module that never answers can't stall the film.

```mermaid
stateDiagram-v2
  [*] --> Title: lens start
  Title --> Intro: Start
  Intro --> ScanShape: logo done
  ScanShape --> Catch: Brew it, generation starts unawaited
  Catch --> Splice: SPLICE pinch
  Splice --> Signal: shape already loaded
  Splice --> Brewing: shape still brewing
  Brewing --> Signal: shape loaded, join
  Signal --> Hunt: 1.5 s
  Hunt --> Portal: onArrived(WallHit)
  Portal --> Emerge: done(anchor), or plain anchor
  Portal --> Payoff: the portal brings it out itself
  Emerge --> Payoff: grab, or 3 s
  Payoff --> Caught: done(), or the 6 s watchdog
  Caught --> Catch: Again
  Caught --> ScanShape: long-press Again
  Caught --> Title: Done
  Splice --> Error: no hybrid, or the shape failed
  Brewing --> Error: no shape after 90 s
  Error --> Catch: Retry the catch
  Error --> Brewing: Retry the brew, or Use a spare

  classDef ice fill:#8CD9FF,stroke:#0E0F12,color:#0E0F12
  classDef rift fill:#F190FF,stroke:#0E0F12,color:#0E0F12
  classDef lime fill:#D5FD51,stroke:#0E0F12,color:#0E0F12
  classDef amber fill:#FFB23F,stroke:#0E0F12,color:#0E0F12
  class ScanShape, Catch, Brewing ice
  class Splice, Portal, Emerge, Payoff, Caught rift
  class Hunt lime
  class Signal, Error amber
```

- **What each stage turns on:** the scan only in `ScanShape`; SkinGrab in `Catch` and `Brewing`; the Geiger from
  `Signal` until `Portal`. One camera session at a time: the scan stops its camera before SkinGrab starts one.
- **The Director panel** calls the same entry points as the real flow: Cached shape, Test textures, Force signal, Open
  rift here, Replay payoff, Next effect, Reset. There are no special-case paths.
- **No credits in rehearsal:** demo mode and Preview's sample photos load the banked shape instead of generating one.

## 5. Brewing the shape

Brew it hands four photos to AppController, which starts generation without waiting for it and moves straight on to
the catch. Polling runs on MeshyUploadTest's own timers until the GLB is in our bucket.

```mermaid
sequenceDiagram
  autonumber
  actor W as Wearer
  participant Scan as GuidedObjectScan
  participant App as AppController
  participant Gen as MeshyUploadTest + SnapCloudProvider
  participant Fn as Snap Cloud: meshy
  participant M as Meshy API
  participant St as Storage: models

  W->>Scan: pinch Brew it
  Scan->>App: submitCapturedViews(front, left, back, right)
  App->>Gen: generateShape(views)
  App-->>W: Catch starts at once
  Note over App,Gen: Demo mode or Preview sample photos:<br/>the banked shape loads instead, no credits
  Gen->>Fn: POST action shape, 4 JPEG data URIs
  Fn->>Fn: reserve a generation (hourly and daily caps)<br/>and store the photos
  Fn->>M: start multi-image-to-3d, shape only
  Fn-->>Gen: generationId
  loop every 3–6 s until the GLB is in our bucket
    Gen->>Fn: POST action status
    Fn->>M: check the task once
    alt still brewing
      Fn-->>Gen: progress
    else finished
      Fn->>St: copy the GLB into the models bucket
      Fn-->>Gen: the GLB's public URL
    end
  end
  Gen->>St: loadResourceAsGltfAsset(URL)
  St-->>Gen: GLB
  Gen->>App: onShapeLoaded(model, generationId)
  App->>App: join, once the hybrid exists too:<br/>skin the hidden shape, build the Asset
  App-->>W: SIGNAL
```

## 6. From two catches to one skin

Two textures caught from the room become one skin on the object. The same pair travels on in the `Asset`, so the rift,
the payoff effects and the Caught card all show the wearer's own textures.

```mermaid
flowchart LR
  still["Specs camera still"] --> loop["SkinGrab<br/>the drawn loop, cropped square"]
  loop --> catchA["Catch A"]
  loop --> catchB["Catch B"]
  pat[("Liam's AlphaPatterns<br/>512² greyscale masks")]

  catchA & catchB --> mixer["SkinMixer<br/>spliced through one pattern"]
  pat --> mixer
  mixer --> hybrid["The hybrid<br/>512², seamless"]

  catchA --> tileA["SeamlessTile A"]
  catchB --> tileB["SeamlessTile B<br/>the pattern packed in its alpha"]
  pat --> tileB
  tileA & tileB --> layers["SkinLayers material<br/>A and B each scroll their own way"]
  hybrid -.->|"layered skin off"| tri["TriplanarSkinPreview<br/>the static hybrid"]

  layers --> model["The Meshy shape, skinned"]
  tri -.-> model
  model --> asset{{"Asset<br/>model · skin · skinA · skinB · material · name"}}
  hybrid --> asset
  asset --> riftUse["Rift"]
  asset --> payoffUse["Payoff effects"]
  asset --> cardUse["Caught card"]

  classDef ice fill:#8CD9FF,stroke:#0E0F12,color:#0E0F12
  classDef rift fill:#F190FF,stroke:#0E0F12,color:#0E0F12
  classDef plain fill:#F2F2EF,stroke:#0E0F12,color:#0E0F12
  class still,loop,catchA,catchB ice
  class mixer,hybrid,layers,model,asset,riftUse,payoffUse,cardUse rift
  class pat,tileA,tileB,tri plain
```
