import {createChildSceneObjectWithParentLayer as child} from "UIKit.lspkg/Scripts/Utility/SceneUtilities"

type Ring = {center: vec3; radius: number; axis: vec3}

function surface(parent: SceneObject, name: string, material: Material, color: vec4, rings: Ring[]): void {
  const mesh = new MeshBuilder([{name: "position", components: 3}, {name: "normal", components: 3}])
  mesh.topology = MeshTopology.Triangles
  mesh.indexType = MeshIndexType.UInt16
  const sides = 28
  const vertices: number[] = []
  const indices: number[] = []
  for (const ring of rings) {
    const first = ring.axis.cross(new vec3(0, 0, 1)).normalize()
    const second = ring.axis.cross(first)
    for (let j = 0; j < sides; j++) {
      const angle = j * Math.PI * 2 / sides
      const normal = first.uniformScale(Math.cos(angle)).add(second.uniformScale(Math.sin(angle)))
      const point = ring.center.add(normal.uniformScale(ring.radius))
      vertices.push(point.x, point.y, point.z, normal.x, normal.y, normal.z)
    }
  }
  for (let k = 0; k < rings.length - 1; k++) {
    for (let j = 0; j < sides; j++) {
      const a = k * sides + j
      const b = k * sides + (j + 1) % sides
      indices.push(a, b, a + sides, b, b + sides, a + sides)
    }
  }
  mesh.appendVerticesInterleaved(vertices)
  mesh.appendIndices(indices)
  mesh.updateMesh()
  const visual = child(name, parent).createComponent("Component.RenderMeshVisual")
  const paint = material.clone()
  paint.mainPass.baseColor = color
  visual.mainMaterial = paint
  visual.mesh = mesh.getMesh()
}

/** Original stylized pipe, with a recessed bowl and a tapered, curved stem. */
export function makePipe(parent: SceneObject, material: Material): SceneObject {
  const pivot = child("Rotating pipe", parent)
  const bowl = (y: number, radius: number): Ring => ({center: new vec3(-3.5, y, 0), radius, axis: vec3.up()})
  surface(pivot, "Briar bowl", material, new vec4(0.56, 0.26, 0.12, 1),
    [bowl(-2, 0.02), bowl(-2, 1.4), bowl(-1.3, 2.15), bowl(0.2, 2.45), bowl(2, 2.65), bowl(2.5, 2.63)])
  surface(pivot, "Bowl rim", material, new vec4(0.88, 0.52, 0.27, 1),
    [bowl(2.48, 2.64), bowl(2.62, 2.56), bowl(2.62, 2.03), bowl(2.42, 1.93)])
  surface(pivot, "Bowl recess", material, new vec4(0.18, 0.085, 0.045, 1),
    [bowl(2.42, 1.94), bowl(1.2, 1.6), bowl(0.95, 0.02)])
  const stem = (x: number, y: number, radius: number): Ring =>
    ({center: new vec3(x, y, 0), radius, axis: new vec3(1, 0, 0)})
  surface(pivot, "Curved mouthpiece", material, new vec4(0.36, 0.31, 0.28, 1),
    [stem(-1.8, -1, 0.9), stem(0.2, -1.35, 0.74), stem(2.2, -1.3, 0.57),
      stem(4, -0.92, 0.45), stem(5.6, -0.25, 0.39), stem(6.3, 0.05, 0.34), stem(6.32, 0.05, 0.02)])
  return pivot
}
