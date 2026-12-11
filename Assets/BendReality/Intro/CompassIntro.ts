import WorldCameraFinder from "InteractionKit.lspkg/Providers/CameraProvider/WorldCameraFinderProvider"

const LOGO_REVEAL_S = 0.66
const SMOKE_DELAY_S = 0.34
const SMOKE_REVEAL_S = 0.58
const HOLD_S = 4
const EXIT_S = 0.56
const HOLD_END_S = SMOKE_DELAY_S + SMOKE_REVEAL_S + HOLD_S

const LOGO_DISTANCE_CM = 92
const SMOKE_SETBACK_CM = 14
const LOGO_SCALE = 0.86
const SMOKE_DIAMETER_CM = 72
const SMOKE_CENTER_Y_CM = -8
const SMOKE_GAIN = 2.35
const FACE_FORWARD = quat.fromEulerAngles(Math.PI / 2, 0, 0)

/** Owns the temporary meshes and material instances for one Start transition. */
export class CompassIntro {
  private root: SceneObject | null = null
  private logo: Transform | null = null
  private smoke: Transform | null = null
  private smokeMaterial: Material | null = null
  private glazeMaterial: Material | null = null
  private quad: RenderMesh | null = null
  private startedAt = 0

  begin(): void {
    this.stop()
    const camera = WorldCameraFinder.getInstance().getComponent().getSceneObject()
    const prefab = requireAsset("../Models/3D ceramic compass Logo.glb") as ObjectPrefab
    const glazeSource = requireAsset("./Intro Ceramic Glaze.mat") as Material
    const crackle = requireAsset("./Ceramic Crackle.png") as Texture
    const smokeSource = requireAsset("./Intro Smoke Backdrop.mat") as Material
    const smokeTile = requireAsset("../Models/Smoke 3 512px.png") as Texture

    this.root = global.scene.createSceneObject("BR_CompassIntro")
    this.root.enabled = false
    this.root.setParent(camera)

    const pivot = global.scene.createSceneObject("Floating Compass")
    pivot.setParent(this.root)
    this.logo = pivot.getTransform()
    const model = prefab.instantiate(pivot)
    model.getTransform().setLocalRotation(FACE_FORWARD)
    this.glazeMaterial = glazeSource.clone()
    const glazeSampler = this.glazeMaterial.mainPass.samplers.crackleTex
    glazeSampler.texture = crackle
    glazeSampler.wrapU = WrapMode.Repeat
    glazeSampler.wrapV = WrapMode.Repeat
    if (applyGlaze(model, this.glazeMaterial) === 0) throw new Error("The compass GLB has no renderable meshes.")

    const backdrop = global.scene.createSceneObject("Recessed Smoke")
    backdrop.setParent(this.root)
    this.smoke = backdrop.getTransform()
    this.smokeMaterial = smokeSource.clone()
    this.smokeMaterial.mainPass.samplers.smokeTex.texture = smokeTile

    const visual = backdrop.createComponent("Component.RenderMeshVisual")
    if (!this.quad) this.quad = makeQuad()
    visual.mesh = this.quad
    visual.mainMaterial = this.smokeMaterial
    visual.renderOrder = -1

    this.startedAt = getTime()
    this.update()
    this.root.enabled = true
  }

  /** Returns true once the exit has finished. */
  update(): boolean {
    if (!this.logo || !this.glazeMaterial || !this.smoke || !this.smokeMaterial) return true
    const age = getTime() - this.startedAt
    if (age >= HOLD_END_S + EXIT_S) return true

    const arrival = easeOut(age / LOGO_REVEAL_S)
    const departure = smooth((age - HOLD_END_S) / EXIT_S)
    const drift = age * 1.67
    const scale = LOGO_SCALE * (0.08 + 0.92 * arrival) * (1 - 0.94 * departure)
    const settle = Math.sin(age * 11.5) * Math.exp(-age * 6.2) * 2.1
    this.logo.setLocalPosition(new vec3(
      Math.sin(drift * 0.6) * 0.94,
      -4.2 + arrival * 5.9 + Math.sin(drift) * 1.46 + departure * 4.2,
      -LOGO_DISTANCE_CM - (1 - arrival) * 9 - departure * 8,
    ))
    this.logo.setLocalRotation(quat.fromEulerAngles(
      Math.sin(drift + 0.4) * 0.065 + (1 - arrival) * 0.23,
      Math.sin(drift * 0.73) * 0.14 - (1 - arrival) * 0.38 + departure * 0.35,
      Math.sin(drift * 0.63) * 0.039,
    ))
    const floatedScale = scale * (1 + settle * 0.042)
    this.logo.setLocalScale(new vec3(floatedScale, floatedScale, floatedScale))
    this.glazeMaterial.mainPass.introTime = age

    const smokeIn = smooth((age - SMOKE_DELAY_S) / SMOKE_REVEAL_S)
    const smokeOut = smooth((age - HOLD_END_S) / (EXIT_S * 0.82))
    const diameter = SMOKE_DIAMETER_CM * (0.87 + 0.13 * smokeIn + 0.04 * smokeOut)
    this.smoke.setLocalPosition(new vec3(
      0, SMOKE_CENTER_Y_CM - (1 - smokeIn) * 4, -LOGO_DISTANCE_CM - SMOKE_SETBACK_CM,
    ))
    this.smoke.setLocalScale(new vec3(diameter, diameter, 1))
    const smokePass = this.smokeMaterial.mainPass
    smokePass.introTime = age
    smokePass.riseProgress = smokeIn
    smokePass.visibility = SMOKE_GAIN * smokeIn * (1 - smokeOut)
    return false
  }

  stop(): void {
    if (this.root && !isNull(this.root)) this.root.destroy()
    this.root = null
    this.logo = null
    this.smoke = null
    this.smokeMaterial = null
    this.glazeMaterial = null
  }
}

function applyGlaze(object: SceneObject, material: Material): number {
  const visuals = object.getComponents("Component.RenderMeshVisual")
  for (const visual of visuals) visual.materials = visual.materials.map(() => material)

  let count = visuals.length
  for (let index = 0; index < object.getChildrenCount(); index++) {
    count += applyGlaze(object.getChild(index), material)
  }
  return count
}

function easeOut(value: number): number {
  return 1 - Math.pow(1 - Math.min(1, Math.max(0, value)), 3)
}

function smooth(value: number): number {
  const t = Math.min(1, Math.max(0, value))
  return t * t * (3 - 2 * t)
}

function makeQuad(): RenderMesh {
  const mesh = new MeshBuilder([
    {name: "position", components: 3},
    {name: "normal", components: 3},
    {name: "texture0", components: 2},
  ])
  mesh.topology = MeshTopology.Triangles
  mesh.indexType = MeshIndexType.UInt16
  mesh.appendVerticesInterleaved([
    -0.5, -0.5, 0, 0, 0, 1, 0, 0,
     0.5, -0.5, 0, 0, 0, 1, 1, 0,
     0.5,  0.5, 0, 0, 0, 1, 1, 1,
    -0.5,  0.5, 0, 0, 0, 1, 0, 1,
  ])
  mesh.appendIndices([0, 1, 2, 0, 2, 3])
  mesh.updateMesh()
  return mesh.getMesh()
}
