import {createChildSceneObjectWithParentLayer as child} from "UIKit.lspkg/Scripts/Utility/SceneUtilities"

const HALF = 0.5
const LINE_HALF_WIDTH = 0.0035
const FAR_OPACITY = 0.2
const NEAR_OPACITY = 0.82

type Line = {start: vec3; end: vec3}
type EdgeGroup = {midpoint: vec3; pass: Pass}
type AnchoredView = {rotation: quat; size: number; side: number}
type Viewer = {position: vec3; forward: vec3; right: vec3}
const FACE_NORMALS = [vec3.forward(), new vec3(-1, 0, 0), new vec3(0, 0, -1), new vec3(1, 0, 0)]

/** One rotating wireframe with view-relative depth cues. */
export class GuidedScanViewfinder {
  readonly object: SceneObject
  private readonly edges: EdgeGroup[] = []
  private lastView?: vec3
  private lastSide?: number

  constructor(parent: SceneObject, material: Material, private readonly color: vec4) {
    this.object = child("Rotating scan viewfinder", parent)
    this.object.enabled = false

    const corners = [[-HALF, HALF], [HALF, HALF], [HALF, -HALF], [-HALF, -HALF]]
    for (let index = 0; index < corners.length; index++) {
      const [x, z] = corners[index]
      const [nextX, nextZ] = corners[(index + 1) % corners.length]
      this.drawEdges(
        [{start: new vec3(x, -HALF, z), end: new vec3(x, HALF, z)}],
        new vec3(x, 0, z), material)
      this.drawEdges(
        [-HALF, HALF].map((y) => ({start: new vec3(x, y, z), end: new vec3(nextX, y, nextZ)})),
        new vec3((x + nextX) / 2, 0, (z + nextZ) / 2), material)
    }
  }

  static sizeAtDistance(distance: number): number {
    return Math.max(8, Math.min(60, distance * 0.21))
  }

  show(center: vec3, viewer: Viewer, yaw: number, anchored?: AnchoredView): void {
    const offset = viewer.position.sub(center)
    const distance = offset.length
    if (distance < 15) {
      this.hide()
      return
    }
    const facing = offset.uniformScale(1 / distance)
    const rotation = anchored?.rotation
      ?? GuidedScanViewfinder.upright(viewer, facing).multiply(quat.angleAxis(yaw, vec3.up()))
    const transform = this.object.getTransform()
    transform.setWorldPosition(center)
    transform.setWorldRotation(rotation)
    transform.setWorldScale(vec3.one().uniformScale(anchored?.size ?? GuidedScanViewfinder.sizeAtDistance(distance)))
    this.object.enabled = true
    const localView = rotation.invert().multiplyVec3(facing)
    const side = anchored?.side
    if (side === this.lastSide && this.lastView && localView.dot(this.lastView) > 0.99995) return

    const target = side === undefined ? undefined : FACE_NORMALS[side]
    for (const edge of this.edges) {
      const depth = edge.midpoint.dot(localView)
      const near = Math.max(0, Math.min(1, 0.5 + depth))
      const opacity = FAR_OPACITY + (NEAR_OPACITY - FAR_OPACITY) * near * (0.65 + 0.35 * near)
      const highlighted = target && edge.midpoint.dot(target) > 0.4
      const alpha = !target ? opacity : highlighted ? Math.max(0.72, opacity) : opacity * 0.5
      edge.pass.baseColor = new vec4(this.color.x, this.color.y, this.color.z, alpha)
    }
    this.lastView = localView
    this.lastSide = side
  }

  hide(): void {
    this.object.enabled = false
  }

  /** Stands the cube up and turns it to face the wearer: it follows the head's turn, never its pitch or roll. */
  private static upright(viewer: Viewer, facing: vec3): quat {
    // The head's level right axis survives looking straight down, where the line of sight has no level part.
    let front = new vec3(viewer.right.x, 0, viewer.right.z).cross(vec3.up())
    if (front.length < 0.1) front = new vec3(facing.x, 0, facing.z)
    if (front.length < 0.001) front = vec3.forward()
    return quat.lookAt(front.normalize(), vec3.up())
  }

  private drawEdges(lines: Line[], midpoint: vec3, template: Material): void {
    const mesh = new MeshBuilder([{name: "position", components: 3}, {name: "normal", components: 3}])
    mesh.topology = MeshTopology.Triangles
    mesh.indexType = MeshIndexType.UInt16

    for (const {start, end} of lines) {
      const direction = end.sub(start).normalize()
      const reference = Math.abs(direction.dot(vec3.up())) > 0.9 ? new vec3(1, 0, 0) : vec3.up()
      const side = direction.cross(reference).normalize()
      const normal = direction.cross(side)
      const a = side.uniformScale(LINE_HALF_WIDTH)
      const b = normal.uniformScale(LINE_HALF_WIDTH)
      const corners = [a.add(b), b.sub(a), a.add(b).uniformScale(-1), a.sub(b)]
      for (let edge = 0; edge < corners.length; edge++) {
        const first = corners[edge]
        const next = corners[(edge + 1) % corners.length]
        const outward = first.add(next).normalize()
        const base = mesh.getVerticesCount()
        const vertices = [start.add(first), start.add(next), end.add(first), end.add(next)]
        mesh.appendVerticesInterleaved(vertices.flatMap((v) => [v.x, v.y, v.z, outward.x, outward.y, outward.z]))
        mesh.appendIndices([base, base + 1, base + 2, base + 1, base + 3, base + 2])
      }
    }

    mesh.updateMesh()
    const visual = child("Wireframe edges " + (this.edges.length + 1), this.object)
      .createComponent("Component.RenderMeshVisual")
    visual.mesh = mesh.getMesh()
    visual.setRenderOrder(24)
    const material = template.clone()
    const pass = material.mainPass
    pass.blendMode = BlendMode.Normal
    pass.depthWrite = false
    visual.mainMaterial = material
    this.edges.push({midpoint, pass})
  }
}
