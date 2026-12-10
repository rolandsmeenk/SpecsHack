/**
 * TripoTestPanelUI — standalone UIKit panel for the generation test (no InteractionKitExamples dependency).
 * The logic script on the same object (MeshyUploadTest; TripoUploadTest is kept but disabled) sets the title and button label.
 *
 * Authored hosts (prefab Assets/BendReality/Prefabs/TripoTestPanel):
 *   TripoTestPanel  (this script + MeshyUploadTest)
 *   ├─ Body        Flex column (lifted +Z so it clears the Frame body)
 *   │  ├─ Title    Text
 *   │  ├─ Photos   Text
 *   │  ├─ Status   Text
 *   │  └─ RunButton  host for the UIKit Button
 *   └─ ModelSpot   where the downloaded GLB is placed (above the panel)
 * At runtime this script adds the Frame, Canvas, FlexLayout/FlexItems and the Buttons. The Run button and a second
 * "skin" button sit side by side on a runtime "Buttons" row (RunButton is moved into it), so the panel keeps its size.
 * Public surface: onRunPressed, onSkinPressed, setStatus, setPhotos, setBusy, setRunLabel, setSkinLabel, modelSpot.
 */
import {Button} from "UIKit.lspkg/Scripts/Components/Button/Button"
import {ElementContent} from "UIKit.lspkg/Scripts/Components/Content/ElementContent"
import {addContentToElement} from "UIKit.lspkg/Scripts/Components/Content/ElementContentFactory"
import {Frame} from "UIKit.lspkg/Scripts/Components/Frame/Frame"
import {FlexItem} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexItem"
import {FlexLayout} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexLayout"
import {FlexAlign, FlexDirection, FlexJustify} from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexTypes"
import {CanvasController} from "UIKit.lspkg/Scripts/Utility/CanvasController"
import WorldCameraFinderProvider from "InteractionKit.lspkg/Providers/CameraProvider/WorldCameraFinderProvider"
import Event, {PublicApi} from "InteractionKit.lspkg/Utils/Event"

const BUTTON_WIDTH = 15
const BUTTON_HEIGHT = 4.5
const BUTTON_GAP = 1.5

@component
export class TripoTestPanelUI extends BaseScriptComponent {
  @input
  @hint("Flex column host holding the rows")
  body: SceneObject

  @input
  titleText: Text

  @input
  photosText: Text

  @input
  statusText: Text

  @input
  @hint("Empty host the Run button is created on")
  runButtonHost: SceneObject

  @input
  @hint("Parent for the downloaded model")
  modelSpot: SceneObject

  @input
  @hint("Panel content width (cm)")
  panelWidthCm: number = 34

  @input
  @hint("Panel content height (cm)")
  panelHeightCm: number = 24

  @input
  @hint("Distance in front of the user at start (cm)")
  distanceCm: number = 65

  @input
  @hint("Height relative to eye level at start (cm)")
  heightOffsetCm: number = -8

  @input
  @hint("Sideways offset at start (cm, + = right) so it clears the guided-scan panel")
  sideOffsetCm: number = 42

  private readonly runPressedEvent = new Event<void>()
  private readonly skinPressedEvent = new Event<void>()
  private button: Button | null = null
  private skinButton: Button | null = null
  private built = false
  private cachedStatus = ""
  private cachedPhotos = ""
  private cachedBusy = false
  private runLabel = "Run test"
  private runContent: ElementContent | null = null
  private skinLabel = "Skin only"
  private skinContent: ElementContent | null = null

  /** Fires when the Run button is released. */
  public get onRunPressed(): PublicApi<void> {
    return this.runPressedEvent.publicApi()
  }

  /** Fires when the second (skin) button is released. */
  public get onSkinPressed(): PublicApi<void> {
    return this.skinPressedEvent.publicApi()
  }

  public setStatus(text: string): void {
    this.cachedStatus = text
    if (this.statusText) this.statusText.text = text
  }

  public setPhotos(text: string): void {
    this.cachedPhotos = text
    if (this.photosText) this.photosText.text = text
  }

  /** Greys out both buttons while a test is running. */
  public setBusy(busy: boolean): void {
    this.cachedBusy = busy
    if (this.button) this.button.inactive = busy
    if (this.skinButton) this.skinButton.inactive = busy
  }

  public get modelParent(): SceneObject {
    return this.modelSpot
  }

  public setTitle(text: string): void {
    if (this.titleText) this.titleText.text = text
  }

  /** Run button label. Call before or after the build. */
  public setRunLabel(text: string): void {
    this.runLabel = text
    if (this.runContent) this.runContent.text = text
  }

  /** Second button label. Call before or after the build. */
  public setSkinLabel(text: string): void {
    this.skinLabel = text
    if (this.skinContent) this.skinContent.text = text
  }

  onAwake(): void {
    this.createEvent("OnStartEvent").bind(() => this.build())
  }

  private build(): void {
    if (this.built) return
    if (!this.body || !this.titleText || !this.photosText || !this.statusText || !this.runButtonHost || !this.modelSpot) {
      print("[TripoTestPanelUI] Missing an authored host input; check the TripoTestPanel prefab wiring")
      return
    }
    this.built = true
    const width = this.panelWidthCm > 0 ? this.panelWidthCm : 34
    const height = this.panelHeightCm > 0 ? this.panelHeightCm : 24

    this.placeInFrontOfUser()
    new CanvasController(this.sceneObject).ensure(new vec2(width, height))

    // Rows: a centred Flex column. Text sizes are font sizes, not cm.
    const textWidth = width - 4
    this.styleText(this.titleText, 64, textWidth, 4)
    this.styleText(this.photosText, 44, textWidth, 3)
    this.styleText(this.statusText, 48, textWidth, 6)

    const column = this.body.createComponent(FlexLayout.getTypeName()) as FlexLayout
    column.direction = FlexDirection.Column
    column.width = width - 2
    column.height = height - 2
    column.justifyContent = FlexJustify.Center
    column.alignItems = FlexAlign.Center
    column.rowGap = 1.2

    this.addItem(this.titleText.getSceneObject(), textWidth, 4)
    this.addItem(this.photosText.getSceneObject(), textWidth, 3)
    this.addItem(this.statusText.getSceneObject(), textWidth, 6)

    // Buttons row (last in the column): Run on the left, Skin on the right, placed by hand inside the row.
    const row = global.scene.createSceneObject("Buttons")
    row.setParent(this.body)
    this.runButtonHost.setParent(row)
    const skinHost = global.scene.createSceneObject("SkinButton")
    skinHost.setParent(row)
    const half = (BUTTON_WIDTH + BUTTON_GAP) / 2
    this.runButtonHost.getTransform().setLocalPosition(new vec3(-half, 0, 0))
    skinHost.getTransform().setLocalPosition(new vec3(half, 0, 0))
    this.addItem(row, BUTTON_WIDTH * 2 + BUTTON_GAP, BUTTON_HEIGHT)

    const run = this.createButton(this.runButtonHost, "Primary", this.runLabel, this.runPressedEvent)
    this.button = run.button
    this.runContent = run.content
    const skin = this.createButton(skinHost, "Secondary", this.skinLabel, this.skinPressedEvent)
    this.skinButton = skin.button
    this.skinContent = skin.content
    column.refreshChildren()

    // Frame last: it moves the authored children (Body, ModelSpot) under its content.
    const frame = this.sceneObject.createComponent(Frame.getTypeName()) as Frame
    frame.autoScaleContent = false
    frame.innerSize = new vec2(width, height)

    // Re-apply values set before the build (the logic script may call setters first).
    this.setStatus(this.cachedStatus)
    this.setPhotos(this.cachedPhotos)
    this.setBusy(this.cachedBusy)
  }

  /** UIKit lifecycle: configure → initialize → content → events. */
  private createButton(
    host: SceneObject,
    style: "Primary" | "Secondary",
    label: string,
    pressed: Event<void>
  ): {button: Button; content: ElementContent} {
    const button = host.createComponent(Button.getTypeName()) as Button
    button.setVariant({theme: "System3", shape: "Rectangle", style})
    button.size = new vec3(BUTTON_WIDTH, BUTTON_HEIGHT, 1)
    button.initialize()
    const content = addContentToElement(host, {text: label})
    button.onTriggerUp.add(() => pressed.invoke())
    return {button, content}
  }

  private styleText(text: Text, size: number, width: number, height: number): void {
    text.size = size
    text.textFill.color = new vec4(1, 1, 1, 1)
    text.horizontalAlignment = HorizontalAlignment.Center
    text.verticalAlignment = VerticalAlignment.Center
    text.horizontalOverflow = HorizontalOverflow.Wrap
    text.verticalOverflow = VerticalOverflow.Shrink
    text.layoutRect = Rect.create(-width / 2, width / 2, -height / 2, height / 2)
    text.depthTest = true
  }

  private addItem(object: SceneObject, width: number, height: number): void {
    const item = object.createComponent(FlexItem.getTypeName()) as FlexItem
    item.overrideWidth = width
    item.overrideHeight = height
    item.flexShrink = 0
  }

  private placeInFrontOfUser(): void {
    const camera = WorldCameraFinderProvider.getInstance()
    const position = camera.getWorldPosition()
    let forward = camera.getForwardPositionParallelToGround(1).sub(position)
    forward = forward.length > 0.0001 ? forward.normalize() : new vec3(0, 0, -1)
    const right = forward.cross(vec3.up()).normalize()
    const panelPosition = position
      .add(forward.uniformScale(this.distanceCm))
      .add(right.uniformScale(this.sideOffsetCm))
      .add(new vec3(0, this.heightOffsetCm, 0))
    // Face the user from wherever the panel ends up.
    let toUser = position.sub(panelPosition)
    toUser = new vec3(toUser.x, 0, toUser.z)
    toUser = toUser.length > 0.0001 ? toUser.normalize() : forward.uniformScale(-1)
    const transform = this.getTransform()
    transform.setWorldPosition(panelPosition)
    transform.setWorldRotation(quat.lookAt(toUser, vec3.up()))
  }
}
