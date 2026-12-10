import { Interactable } from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable";
import { InteractableManipulation } from "InteractionKit.lspkg/Components/Interaction/InteractableManipulation/InteractableManipulation";

export type PreviewSphereAssets = { mesh: RenderMesh; material: Material };
export type PreviewTargetSphere = {
    object: SceneObject;
    radius: number;
    isBeingDragged: () => boolean;
    showGazeProgress: (progress: number) => void;
};

export function createDirectionPreviewSphere(
    host: SceneObject,
    camera: Camera,
    headYaw: number,
    assets: PreviewSphereAssets,
): PreviewTargetSphere {
    const radius = 11;
    const startYaw = (headYaw + 18) * Math.PI / 180;
    const eye = camera.getTransform().getWorldPosition();
    const offset = new vec3(125 * Math.sin(startYaw), 18, -125 * Math.cos(startYaw));
    const target = global.scene.createSceneObject("Heartbeat Target Sphere");
    target.setParent(host);
    target.layer = camera.renderLayer;
    target.getTransform().setWorldPosition(eye.add(offset));
    try {
        const visualObject = global.scene.createSceneObject("Sphere Visual");
        visualObject.setParent(target);
        visualObject.layer = camera.renderLayer;
        const visual = visualObject.createComponent("Component.RenderMeshVisual");
        visual.mesh = assets.mesh;
        const material = assets.material.clone();
        const color = new vec4(0.94, 0.51, 0.08, 1);
        material.mainPass.baseColor = color;
        material.mainPass.secondColor = new vec4(1, 0.81, 0.36, 1);
        visual.mainMaterial = material;
        const diameter = visual.localAabbMax().x - visual.localAabbMin().x;
        visualObject.getTransform().setLocalScale(vec3.one().uniformScale(2 * radius / diameter));

        const collider = target.createComponent("Component.ColliderComponent");
        const shape = Shape.createSphereShape();
        shape.radius = radius;
        collider.shape = shape;
        const interactable = target.createComponent(Interactable.getTypeName()) as Interactable;
        const manipulation = target.createComponent(InteractableManipulation.getTypeName()) as InteractableManipulation;
        manipulation.setCanRotate(false);
        manipulation.setCanScale(false);
        manipulation.enableStretchZ = false;
        interactable.onHoverEnter.add(() => { material.mainPass.baseColor = new vec4(1, 0.72, 0.22, 1); });
        interactable.onHoverExit.add(() => { material.mainPass.baseColor = color; });
        return {
            object: target,
            radius,
            isBeingDragged: () => manipulation.isManipulating(),
            showGazeProgress: (progress) => {
                material.mainPass.secondColor = new vec4(1, 0.81 + 0.19 * progress, 0.36 + 0.54 * progress, 1);
            },
        };
    } catch (error) {
        target.destroy();
        throw error;
    }
}
