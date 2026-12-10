# 05 Vertical wall detection + wall placement

Folder: `Assets/BendReality/Scripts/Wall/` · Spec: F6

## Current test implementation

`WallPortalController.ts` uses a filtered `WorldQueryModule` and samples five rays in a small fan around
the wearer's gaze, up to 600 cm. It rejects surfaces whose normalized normal has `abs(y) >= 0.25`.
`BR_WallGuidance` follows the camera and tells the wearer to find a wall, move within **300 cm**, hold
gaze steady while the hit stabilizes, then pinch to resize or twist to rotate.

Four consecutive vertical hits are averaged before locking. The model hides beyond **330 cm** or after
1.5 s without a vertical hit. The imported model measured about 10 cm wide, so its scene scale and local
offset were adjusted to make it about **89 cm wide** and center its bounds in the portal. The grab
collider was enlarged to match. The portal is a flat, organic silhouette inspired by the Nest reference,
without extra linework. Once four stable wall hits confirm a placement, the controller copies the current
Device Camera Texture frame and assigns that frozen image to the portal shader. The shader inverts this
single image in screen space and fades back toward its original colors across a 7 cm edge band. The
portal uses normal alpha blending: the center is more opaque, with a softly varying watery distortion,
and the edges become increasingly transparent so the live scene shows through. Its sampled image and
organic edge ripple gently over time, with a pale mint highlight around the edge. The portal plane sits
on the wall behind the model. The world Y position is doubled as the current
approximation of twice the wall hit's height above the tracking origin. The model root and portal are
wired on `BR_WallPortal`. `BR_WallAnchorRoot` is placed once at the averaged wall hit and holds the
portal; the interactable `BR_ModelGrabRoot` is its child, with its pivot at the model center. Pinching
and twisting the model changes only that child transform, leaving the anchor and portal fixed.
When a wall is confirmed, the portal opening grows from its center over about 0.9 seconds with a small,
settling horizontal and vertical ripple. A pale mint glow brightens the inside edge of the captured-image
inversion; the portal remains fixed after the reveal completes.

The model's InteractionKit `Interactable` is active only while the model root is enabled.
`InteractableManipulation` allows scale from 0.5× to 3× and rotation around all axes; translation is
disabled so the model stays anchored in the portal while it can be turned in the hand.

## Device requirement

World Query is Specs-only and returns no surface hits in Lens Studio Preview. The editor displays a
fixed 2.5 m camera-relative pose for the test model and portal; it does not simulate wall detection or
change the 3 m device interaction threshold. Verify live inversion and the real scan on Specs.

## Next steps

- [ ] Add the flow UI and haptic proximity feedback when the full FindWall stage is connected.
- [ ] On device: confirm floors and tables are rejected and the 3 m / 3.3 m hysteresis feels stable.
- [ ] Confirm pinching scales and rotates the model while the portal remains fixed.
- [ ] Confirm the frozen camera image, inversion, and edge fade on Specs.
