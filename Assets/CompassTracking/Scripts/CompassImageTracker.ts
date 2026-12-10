/**
 * Tracks the 7cm compass dial via Marker (image) tracking and exposes
 * found/lost events. Put future content (e.g. the AR arrow) under the
 * tracked content object so it only shows while the compass is tracked.
 */
@component
export class CompassImageTracker extends BaseScriptComponent {
  @input
  @hint("MarkerTrackingComponent on the same object, set to the compass ImageMarker")
  markerTracking: MarkerTrackingComponent;

  @input
  @hint("Optional: object that is enabled only while the compass is tracked")
  trackedContent: SceneObject;

  @input
  debugLogs: boolean = true;

  readonly onFound = new Event<void>();
  readonly onLost = new Event<void>();

  private tracking = false;

  onAwake() {
    this.createEvent("OnStartEvent").bind(() => this.init());
  }

  private init() {
    if (!this.markerTracking) {
      print("[CompassImageTracker] markerTracking input missing");
      return;
    }
    this.setTracked(false);
    this.markerTracking.onMarkerFound = () => {
      this.setTracked(true);
      this.onFound.invoke();
    };
    this.markerTracking.onMarkerLost = () => {
      this.setTracked(false);
      this.onLost.invoke();
    };
  }

  private setTracked(v: boolean) {
    this.tracking = v;
    if (this.trackedContent) this.trackedContent.enabled = v;
    if (this.debugLogs) print("[CompassImageTracker] tracking=" + v);
  }

  isTracking(): boolean {
    return this.tracking;
  }

  /** World position of the compass centre (valid while tracking). */
  getWorldPosition(): vec3 {
    return this.getSceneObject().getTransform().getWorldPosition();
  }
}
