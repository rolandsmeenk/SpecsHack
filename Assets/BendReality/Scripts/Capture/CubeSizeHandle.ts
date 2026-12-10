import {Interactable} from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable"
import {InteractableManipulation} from "InteractionKit.lspkg/Components/Interaction/InteractableManipulation/InteractableManipulation"
import {TargetingMode} from "InteractionKit.lspkg/Core/Interactor/Interactor"

export const MIN_CUBE_SIZE = 8
export const MAX_CUBE_SIZE = 300
/** The knob's radius per cm of viewing distance: about 1.5° across at any distance. */
const RADIUS_PER_CM = 0.013
/** The grab zone, in knob radii: easy to pinch from across the room. */
const GRAB_RADIUS = 2.5
const HOVER_SCALE = 1.35

/**
 * A pinch-and-drag knob on the walk cube's top corner. Dragging it along the corner's diagonal resizes the
 * cube from its base, so the cube (and the photo crop, which is the cube) fits the object. Lives at the
 * scene root: the scan panel it belongs to follows the head, the cube doesn't.
 */
export class CubeSizeHandle {
  private readonly object: SceneObject
  private corner = new vec3(0.5, 1, 0.5)
  private dragging = false
  private hovered = false

  constructor(layer: LayerSet, material: Material, color: vec4) {
    this.object = global.scene.createSceneObject("Cube size handle")
    this.object.layer = layer
    this.object.enabled = false

    const visual = this.object.createComponent("Component.RenderMeshVisual")
    visual.mesh = sphereMesh()
    const own = material.clone()
    own.mainPass.baseColor = color
    own.mainPass.twoSided = true
    visual.mainMaterial = own
    visual.setRenderOrder(26)

    const collider = this.object.createComponent("Physics.ColliderComponent")
    const shape = Shape.createSphereShape()
    shape.radius = GRAB_RADIUS
    collider.shape = shape
    collider.fitVisual = false
    collider.intangible = false

    const interactable = this.object.createComponent(Interactable.getTypeName()) as Interactable
    interactable.targetingMode = TargetingMode.All
    interactable.enableInstantDrag = true
    interactable.colliders = [collider]
    interactable.onHoverEnter.add(() => this.hovered = true)
    interactable.onHoverExit.add(() => this.hovered = false)

    const manipulation = this.object.createComponent(InteractableManipulation.getTypeName()) as InteractableManipulation
    manipulation.setCanRotate(false)
    manipulation.setCanScale(false)
    // Without this, far-field drags push the knob away with the hand's depth (up to 12×).
    manipulation.enableStretchZ = false
    manipulation.onManipulationStart.add(() => this.dragging = true)
    manipulation.onManipulationEnd.add(() => this.dragging = false)
  }

  /**
   * Shows the knob on the cube's top corner nearest the viewer (their right of the two facing them). While
   * it is dragged, returns the size it asks for and leaves the knob to the hand; otherwise undefined.
   */
  follow(base: vec3, rotation: quat, size: number, viewer: vec3): number | undefined {
    this.object.enabled = true
    const transform = this.object.getTransform()
    if (this.dragging) {
      const diagonal = rotation.multiplyVec3(this.corner)
      const wanted = transform.getWorldPosition().sub(base).dot(diagonal) / diagonal.lengthSquared
      return Math.max(MIN_CUBE_SIZE, Math.min(MAX_CUBE_SIZE, wanted))
    }
    this.corner = this.nearestCorner(base, rotation, viewer)
    const position = base.add(rotation.multiplyVec3(this.corner).uniformScale(size))
    const radius = Math.max(0.5, position.distance(viewer) * RADIUS_PER_CM) * (this.hovered ? HOVER_SCALE : 1)
    transform.setWorldPosition(position)
    transform.setWorldScale(vec3.one().uniformScale(radius))
    return undefined
  }

  hide(): void {
    this.object.enabled = false
    this.dragging = false
    this.hovered = false
  }

  destroy(): void {
    this.object.destroy()
  }

  /** Of the four top corners (unit cube, base at the origin), the one toward the viewer and their right. */
  private nearestCorner(base: vec3, rotation: quat, viewer: vec3): vec3 {
    const toViewer = new vec3(viewer.x - base.x, 0, viewer.z - base.z)
    if (toViewer.length < 0.01) return this.corner
    const facing = toViewer.normalize()
    const right = facing.uniformScale(-1).cross(vec3.up())
    const prefer = facing.add(right.uniformScale(0.5))
    let best = this.corner
    let bestScore = -Infinity
    for (const x of [-0.5, 0.5]) {
      for (const z of [-0.5, 0.5]) {
        const corner = new vec3(x, 1, z)
        const score = rotation.multiplyVec3(new vec3(x, 0, z)).dot(prefer)
        if (score > bestScore) {
          bestScore = score
          best = corner
        }
      }
    }
    return best
  }
}

function sphereMesh(): RenderMesh {
  const builder = new MeshBuilder([{name: "position", components: 3}, {name: "normal", components: 3}])
  builder.topology = MeshTopology.Triangles
  builder.indexType = MeshIndexType.UInt16
  const rings = 8
  const segments = 12
  for (let ring = 0; ring <= rings; ring++) {
    const theta = ring / rings * Math.PI
    for (let segment = 0; segment <= segments; segment++) {
      const phi = segment / segments * 2 * Math.PI
      const x = Math.sin(theta) * Math.cos(phi)
      const y = Math.cos(theta)
      const z = Math.sin(theta) * Math.sin(phi)
      builder.appendVerticesInterleaved([x, y, z, x, y, z])
    }
  }
  for (let ring = 0; ring < rings; ring++) {
    for (let segment = 0; segment < segments; segment++) {
      const a = ring * (segments + 1) + segment
      const b = a + segments + 1
      builder.appendIndices([a, a + 1, b, b, a + 1, b + 1])
    }
  }
  builder.updateMesh()
  return builder.getMesh()
}
