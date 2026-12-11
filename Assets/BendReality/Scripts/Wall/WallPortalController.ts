import WorldCameraFinder from 'InteractionKit.lspkg/Providers/CameraProvider/WorldCameraFinderProvider'

/**
 * Finds a vertical real-world surface in front of the wearer and reveals the
 * test model when it is within the interaction range. The model stays at the
 * first valid wall pose once revealed so hand manipulation is not overwritten
 * by subsequent gaze samples.
 */
@component
export class WallPortalController extends BaseScriptComponent {
  private readonly editorPreviewDistanceCm = 250

  @input
  @hint('Main world-tracked camera')
  camera!: Camera

  @input
  @hint('Scene root for the test model')
  modelRoot!: SceneObject

  @input
  @hint('Fixed wall pose that holds the portal and model pivot')
  wallAnchorRoot!: SceneObject

  @input
  @hint('Flat maze-shaped portal frame')
  portalFrame!: SceneObject

  @input
  @hint('Shader material that inverts the captured camera image inside the portal')
  portalInversionMaterial!: Material

  @input
  @hint('Live camera texture copied once when the wall pose is confirmed')
  cameraTexture!: Texture

  @input
  @hint('On-camera instructions for wall finding and manipulation')
  guidanceLabel!: Text

  @input
  @hint('Maximum distance used for wall scanning, in centimetres')
  maxRayCm: number = 600

  @input
  @hint('Distance at which the model becomes available to pinch, in centimetres')
  interactionDistanceCm: number = 300

  @input
  @hint('A surface is treated as vertical when the absolute Y of its normal is below this value')
  verticalNormalMaxY: number = 0.25

  @input
  @hint('Small offset from the wall, in centimetres')
  wallGapCm: number = 3

  @input
  @hint('Half depth of the normalized test model, in centimetres')
  modelHalfDepthCm: number = 26.5

  @input
  @hint('Distance hysteresis prevents the model flickering at the interaction boundary')
  unlockDistanceCm: number = 330

  private hitSession: any = null
  private elapsed = 0
  private batchPending = 0
  private batchHits: { result: WorldQueryHitTestResult; rayIndex: number }[] = []
  private lastValidHitTime = 0
  private scanClock = 0
  private lastScanLogTime = -2
  private editorPreview = false
  private editorCapturePending = false
  private consistentHits: WorldQueryHitTestResult[] = []
  private portalRuntimeMaterial: Material | null = null
  private frozenPortalTexture: Texture | null = null
  private portalVisualObject: SceneObject | null = null
  private portalRevealActive = false
  private portalRevealElapsed = 0
  private readonly portalRevealDuration = 0.9

  onAwake(): void {
    if (!global.deviceInfoSystem.isEditor()) {
      const worldQuery = require('LensStudio:WorldQueryModule')
      const options = HitTestSessionOptions.create()
      options.filter = true
      this.hitSession = worldQuery.createHitTestSessionWithOptions(options)
    }

    this.createEvent('OnStartEvent').bind(() => this.onStart())
    this.createEvent('UpdateEvent').bind(() => this.onUpdate())
  }

  private onStart(): void {
    if (!this.modelRoot || !this.wallAnchorRoot) {
      console.error('[WallPortal] Assign modelRoot and wallAnchorRoot in the Inspector')
      return
    }

    if (global.deviceInfoSystem.isEditor()) {
      this.buildPortalMask()
      this.setGuidance('Preparing portal image…')
      this.showEditorPreviewPose()
      return
    }

    if (!this.camera || !this.cameraTexture || !this.hitSession) {
      console.error('[WallPortal] Assign camera, cameraTexture, modelRoot, and wallAnchorRoot in the Inspector')
      return
    }

    this.modelRoot.enabled = true
    this.wallAnchorRoot.enabled = false
    this.buildPortalMask()
    this.setGuidance('Find a wall\nLook slowly across a flat wall')
    this.hitSession.start()
    console.log('[WallPortal] World Query started. Max ray=' + this.maxRayCm + ' cm; interaction range=' + this.interactionDistanceCm + ' cm.')
  }

  private onUpdate(): void {
    this.elapsed += getDeltaTime()
    this.scanClock += getDeltaTime()
    this.updatePortalReveal(getDeltaTime())

    if (this.editorPreview) {
      // Wait until the preview camera has supplied complete frames before freezing one.
      if (this.editorCapturePending && this.elapsed >= 0.35) {
        this.editorCapturePending = false
        const frozen = this.freezePortalImage()
        this.setGuidance(frozen
          ? 'Wall portal preview\nOn Specs: look at a wall and move within 3 m'
          : 'Camera image unavailable\nPortal preview could not freeze the view')
        if (frozen) this.startPortalReveal()
      }
      return
    }

    if (!this.camera || !this.modelRoot || !this.hitSession || this.batchPending > 0) {
      return
    }

    // Sample a small fan around gaze so a narrow center-ray miss does not hide a wall.
    if (this.scanClock < 0.22) return
    this.scanClock = 0

    const cameraTransform = this.camera.getSceneObject().getTransform()
    const origin = cameraTransform.getWorldPosition()
    // The camera looks along local -Z; Lens Transform.back is its gaze vector.
    const direction = cameraTransform.back
    const right = cameraTransform.right
    const up = cameraTransform.up
    const directions = [
      direction,
      direction.add(right.uniformScale(0.12)).normalize(),
      direction.add(right.uniformScale(-0.12)).normalize(),
      direction.add(up.uniformScale(0.08)).normalize(),
      direction.add(up.uniformScale(-0.08)).normalize()
    ]
    this.batchPending = directions.length
    this.batchHits = []
    directions.forEach((rayDirection, rayIndex) => {
      const end = origin.add(rayDirection.uniformScale(this.maxRayCm))
      this.hitSession.hitTest(origin, end, (result: WorldQueryHitTestResult | null) => {
        if (result) this.batchHits.push({result, rayIndex})
        this.batchPending--
        if (this.batchPending === 0) this.finishScanBatch(origin)
      })
    })
  }

  private finishScanBatch(origin: vec3): void {
    // Prefer the center ray, then nearby rays in a predictable order.
    this.batchHits.sort((a, b) => a.rayIndex - b.rayIndex)
    const verticalHit = this.batchHits.find(({result}) => Math.abs(result.normal.normalize().y) < this.verticalNormalMaxY)
    if (!verticalHit) {
      this.consistentHits = []
      this.setGuidance(this.batchHits.length > 0
        ? 'Aim at a vertical wall\nKeep the floor and ceiling out of view'
        : 'Find a wall\nLook slowly across a flat wall')
      this.logScanState(this.batchHits.length > 0 ? 'Only non-vertical surfaces found' : 'World Query returned no hit')
      this.hideAfterLostHit()
      return
    }

    const result = verticalHit.result
    const distanceCm = result.position.sub(origin).length
    this.lastValidHitTime = this.elapsed
    this.logScanState('Vertical wall at ' + Math.round(distanceCm) + ' cm')
    const unlockDistance = Math.max(this.interactionDistanceCm, this.unlockDistanceCm)

    if (this.wallAnchorRoot.enabled) {
      if (distanceCm > unlockDistance) {
        this.wallAnchorRoot.enabled = false
        this.consistentHits = []
        this.setGuidance('Wall too far away\nMove closer than 3 m')
      } else {
        this.setGuidance('Wall ready\nPinch to resize · twist to turn')
      }
      return
    }

    if (distanceCm > this.interactionDistanceCm) {
      this.consistentHits = []
      this.setGuidance('Wall found\nMove closer than 3 m')
      return
    }

    this.consistentHits.push(result)
    if (this.consistentHits.length > 4) this.consistentHits.shift()
    if (this.consistentHits.length < 4) {
      this.setGuidance('Wall in range\nHold your gaze steady')
      return
    }

    const averagedPosition = this.consistentHits.reduce((sum, hit) => sum.add(hit.position), vec3.zero()).uniformScale(1 / this.consistentHits.length)
    const averagedNormal = this.consistentHits.reduce((sum, hit) => sum.add(hit.normal.normalize()), vec3.zero()).normalize()
    const facing = quat.lookAt(averagedNormal, vec3.up())
    const wallOffset = this.wallGapCm + this.modelHalfDepthCm
    const placement = averagedPosition.add(averagedNormal.uniformScale(wallOffset))
    placement.y *= 2
    if (!this.freezePortalImage()) {
      this.consistentHits = []
      this.setGuidance('Could not capture the wall view\nLook at the wall and try again')
      return
    }
    this.wallAnchorRoot.getTransform().setWorldPosition(placement)
    this.wallAnchorRoot.getTransform().setWorldRotation(facing)
    this.wallAnchorRoot.enabled = true
    this.modelRoot.enabled = true
    this.startPortalReveal()
    this.setGuidance('Wall ready\nPinch to resize · twist to turn')
  }

  private setGuidance(message: string): void {
    if (this.guidanceLabel) this.guidanceLabel.text = message
  }

  private logScanState(message: string): void {
    if (this.elapsed - this.lastScanLogTime < 2) return
    this.lastScanLogTime = this.elapsed
    console.log('[WallPortal] ' + message)
  }

  private showEditorPreviewPose(): void {
    const worldCamera = WorldCameraFinder.getInstance()
    const origin = worldCamera.getWorldPosition()
    const forward = worldCamera.getForwardPosition(1).sub(origin).normalize()
    const normal = forward.uniformScale(-1)
    const hitPosition = origin.add(forward.uniformScale(this.editorPreviewDistanceCm))
    const wallOffset = this.wallGapCm + this.modelHalfDepthCm

    const placement = hitPosition.add(normal.uniformScale(wallOffset))
    placement.y *= 2
    this.wallAnchorRoot.getTransform().setWorldPosition(placement)
    this.wallAnchorRoot.getTransform().setWorldRotation(quat.lookAt(normal, vec3.up()))
    this.modelRoot.enabled = true
    this.wallAnchorRoot.enabled = true
    this.editorCapturePending = true
    this.editorPreview = true
    console.log('[WallPortal] Editor preview pose shown at 2.5 m; Specs uses live World Query and the 3 m interaction threshold.')
  }

  /** Builds the flat organic inversion opening and soft edge fade. */
  private buildPortalMask(): void {
    if (!this.portalFrame) return
    const oldVisual = this.portalFrame.getComponent('Component.RenderMeshVisual') as RenderMeshVisual
    if (!oldVisual || !this.portalInversionMaterial) {
      console.error('[WallPortal] Assign portalInversionMaterial')
      return
    }
    oldVisual.enabled = false
    const segments = 96
    this.createPortalVisual('Portal Inverted Opening', this.makePortalFill(segments, 1.025), this.portalInversionMaterial, 0, -10)
  }

  private portalRadius(angle: number): number {
    return 52 + 6 * Math.sin(angle * 3 + 0.35) + 3.4 * Math.sin(angle * 5 - 1.1) + 1.5 * Math.sin(angle * 9 + 0.6)
  }

  private makePortalFill(segments: number, scale: number): RenderMesh {
    const mesh = new MeshBuilder([{name: 'position', components: 3}, {name: 'normal', components: 3}])
    mesh.topology = MeshTopology.Triangles
    mesh.indexType = MeshIndexType.UInt16
    const vertices: number[] = [0, 0, 0, 0, 0, 1]
    const indices: number[] = []
    for (let i = 0; i < segments; i++) {
      const angle = i * Math.PI * 2 / segments
      const radius = this.portalRadius(angle) * scale
      vertices.push(Math.cos(angle) * radius, Math.sin(angle) * radius, 0, 0, 0, 1)
      indices.push(0, i + 1, ((i + 1) % segments) + 1)
    }
    mesh.appendVerticesInterleaved(vertices)
    mesh.appendIndices(indices)
    mesh.updateMesh()
    return mesh.getMesh()
  }

  private createPortalVisual(name: string, mesh: RenderMesh, sourceMaterial: Material, z: number, order: number): void {
    const object = global.scene.createSceneObject(name)
    object.layer = this.portalFrame.layer
    object.setParent(this.portalFrame)
    object.getTransform().setLocalPosition(new vec3(0, 0, z))
    object.getTransform().setLocalRotation(quat.quatIdentity())
    object.getTransform().setLocalScale(vec3.one())
    const visual = object.createComponent('Component.RenderMeshVisual') as RenderMeshVisual
    visual.mesh = mesh
    const runtimeMaterial = sourceMaterial.clone()
    visual.clearMaterials()
    visual.addMaterial(runtimeMaterial)
    if (name === 'Portal Inverted Opening') {
      this.portalRuntimeMaterial = runtimeMaterial
      this.portalVisualObject = object
      object.getTransform().setLocalScale(new vec3(0.015, 0.015, 0.015))
    }
    visual.renderOrder = order
  }

  /** Expands from the portal center with a small, quickly settling liquid wobble. */
  private startPortalReveal(): void {
    if (!this.portalVisualObject) return
    this.portalRevealElapsed = 0
    this.portalRevealActive = true
    this.portalVisualObject.getTransform().setLocalScale(new vec3(0.015, 0.015, 0.015))
  }

  private updatePortalReveal(deltaTime: number): void {
    if (!this.portalRevealActive || !this.portalVisualObject) return
    this.portalRevealElapsed += deltaTime
    const t = Math.min(this.portalRevealElapsed / this.portalRevealDuration, 1)
    const ease = t * t * (3 - 2 * t)
    const ripple = Math.sin(t * Math.PI * 4) * (1 - t) * 0.075
    const scaleX = Math.max(0.015, ease + ripple)
    const scaleY = Math.max(0.015, ease + Math.sin(t * Math.PI * 4 - 0.55) * (1 - t) * 0.095)
    this.portalVisualObject.getTransform().setLocalScale(new vec3(scaleX, scaleY, 1))
    if (t >= 1) this.portalRevealActive = false
  }

  /** Copies the current camera image so the portal stops changing after lock. */
  private freezePortalImage(): boolean {
    if (!this.cameraTexture || !this.portalRuntimeMaterial) return false
    try {
      this.frozenPortalTexture = this.cameraTexture.copyFrame()
      if (this.portalRuntimeMaterial.getPassCount() < 1) {
        console.error('[WallPortal] Portal material has no render pass; check that Portal Screen Inversion compiled')
        return false
      }
      const portalPass = this.portalRuntimeMaterial.getPass(0)
      if (!portalPass) {
        console.error('[WallPortal] Could not access the portal material pass')
        return false
      }
      portalPass.baseTex = this.frozenPortalTexture
      return true
    } catch (error) {
      console.error('[WallPortal] Could not freeze the portal image: ' + error)
      return false
    }
  }

  private hideAfterLostHit(): void {
    // Keep a briefly occluded wall pose stable; hide after 1.5 seconds with no
    // vertical hit so the model never stays at a stale location indefinitely.
    if (this.elapsed - this.lastValidHitTime > 1.5) {
      this.wallAnchorRoot.enabled = false
      this.consistentHits = []
    }
  }

  onDestroy(): void {
    if (this.hitSession) this.hitSession.stop()
  }
}

