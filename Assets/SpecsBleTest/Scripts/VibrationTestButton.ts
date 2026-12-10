import WorldCameraFinder from "InteractionKit.lspkg/Providers/CameraProvider/WorldCameraFinderProvider";
import { Button } from "UIKit.lspkg/Scripts/Components/Button/Button";
import { addContentToElement } from "UIKit.lspkg/Scripts/Components/Content/ElementContentFactory";
import { GridItem } from "UIKit.lspkg/Scripts/Components/Layout2D/Grid/GridItem";
import { GridLayout } from "UIKit.lspkg/Scripts/Components/Layout2D/Grid/GridLayout";

export function createVibrationTestButtons(
    host: SceneObject,
    modes: readonly string[],
    onPress: (mode: string) => void,
): void {
    const camera = WorldCameraFinder.getInstance();
    const eye = camera.getWorldPosition();
    const forward = camera.getForwardPosition(1).sub(eye).normalize();
    // Keep the buttons above the guided scan controls in the initial view.
    const position = eye.add(forward.uniformScale(100)).add(vec3.up().uniformScale(10));
    const transform = host.getTransform();
    transform.setWorldPosition(position);
    transform.setWorldRotation(quat.lookAt(eye.sub(position).normalize(), vec3.up()));

    const grid = host.createComponent(GridLayout.getTypeName()) as GridLayout;
    grid.width = 38;
    grid.height = 14;
    grid.templateColumns = "1fr 1fr";
    grid.templateRows = "1fr 1fr";
    grid.gap = 2;

    const items = modes.map((mode) => {
        const label = mode.charAt(0).toUpperCase() + mode.slice(1);
        const buttonObject = global.scene.createSceneObject(label);
        buttonObject.setParent(host);
        const button = buttonObject.createComponent(Button.getTypeName()) as Button;
        button.setVariant({ theme: "System3", shape: "Rectangle", style: "Primary" });
        button.size = new vec3(18, 6, 1);
        button.renderOrder = 34;
        button.initialize();
        addContentToElement(buttonObject, { text: label });
        button.onTriggerUp.add(() => onPress(mode));
        return buttonObject.createComponent(GridItem.getTypeName()) as GridItem;
    });
    grid.addItems(items);
}
