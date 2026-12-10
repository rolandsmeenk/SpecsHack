import {createChildSceneObjectWithParentLayer as child} from "UIKit.lspkg/Scripts/Utility/SceneUtilities"

const HALF = 0.5
const LINE_HALF_WIDTH = 0.004
const OPACITY = [0.86, 0.67, 0.53, 0.41, 0.30, 0.22, 0.15]
const DEPTH_STEPS = OPACITY.length - 2

type Line = {start: vec3; end: vec3}

/** One wireframe, with depth bands batched into a handful of transparent meshes. */
export class GuidedScanViewfinder {
  readonly object: SceneObject

  constructor(parent: SceneObject, material: Material, color: vec4) {
    this.object = child("Depth-fading scan viewfinder", parent)
    this.object.enabled = false

    for (let band = 0; band < OPACITY.length; band++) {
      const near = HALF - band / DEPTH_STEPS
      const lines = band === 0
        ? this.face(HALF)
        : band === OPACITY.length - 1
          ? this.face(-HALF)
          : this.recedingEdges(near + 1 / DEPTH_STEPS, near)
      this.drawBand(band, lines, material, color)
    }
  }

  show(center: vec3, viewer: vec3, turnArc: number): void {
    const offset = viewer.sub(center)
    const distance = offset.length
    if (distance < 15) {
      this.hide()
      return
    }
    const facing = offset.uniformScale(1 / distance)
    const up = Math.abs(facing.dot(vec3.up())) > 0.95 ? new vec3(0, 0, 1) : vec3.up()
    // The cube banks into each quarter-turn while keeping its near edges readable.
    const tilt = quat.fromEulerAngles(-0.08 - 0.12 * Math.abs(turnArc), 0.13 + 0.35 * turnArc, 0)
    const transform = this.object.getTransform()
    transform.setWorldPosition(center)
    transform.setWorldRotation(quat.lookAt(facing, up).multiply(tilt))
    transform.setWorldScale(vec3.one().uniformScale(Math.max(8, Math.min(60, distance * 0.24))))
    this.object.enabled = true
  }

  hide(): void {
    this.object.enabled = false
  }

  private face(z: number): Line[] {
    const lowerLeft = new vec3(-HALF, -HALF, z)
    const lowerRight = new vec3(HALF, -HALF, z)
    const upperRight = new vec3(HALF, HALF, z)
    const upperLeft = new vec3(-HALF, HALF, z)
    return [
      {start: lowerLeft, end: lowerRight},
      {start: lowerRight, end: upperRight},
      {start: upperRight, end: upperLeft},
      {start: upperLeft, end: lowerLeft},
    ]
  }

  private recedingEdges(near: number, far: number): Line[] {
    const corners = [[-HALF, -HALF], [HALF, -HALF], [HALF, HALF], [-HALF, HALF]]
    return corners.map(([x, y]) => ({
      start: new vec3(x, y, near),
      end: new vec3(x, y, far),
    }))
  }

  private drawBand(band: number, lines: Line[], template: Material, color: vec4): void {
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
    const visual = child("Viewfinder depth band " + (band + 1), this.object)
      .createComponent("Component.RenderMeshVisual")
    visual.mesh = mesh.getMesh()
    visual.setRenderOrder(24 - band)
    const material = template.clone()
    const pass = material.mainPass
    pass.baseColor = new vec4(color.x, color.y, color.z, OPACITY[band])
    pass.blendMode = BlendMode.Normal
    pass.depthWrite = false
    visual.mainMaterial = material
  }
}
