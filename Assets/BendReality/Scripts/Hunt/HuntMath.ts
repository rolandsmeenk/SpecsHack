import {WallHit} from "../Core/BendRealityTypes"

/**
 * Small geometry helpers shared by the Hunt scripts (GeigerCounter, GeigerTarget, WallSeeker).
 * World space, centimetres. Yaw angles are in degrees; positive means "to the wearer's left".
 */

export const DEG = Math.PI / 180

export function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value))
}

/** The vector with its height removed (y = 0). Not normalised. */
export function flat(vector: vec3): vec3 {
  return new vec3(vector.x, 0, vector.z)
}

/** Flattened unit direction, or undefined when the vector is (almost) vertical. */
export function flatDirection(vector: vec3): vec3 | undefined {
  const horizontal = flat(vector)
  return horizontal.length < 1e-4 ? undefined : horizontal.normalize()
}

/** Horizontal (ground-plane) distance between two points. */
export function horizontalDistance(a: vec3, b: vec3): number {
  return flat(b.sub(a)).length
}

/**
 * Signed yaw from the flattened gaze `g` to the flattened bearing `b`, in degrees (−180..180).
 * e = atan2((g × b)·up, g·b): positive when the target is to the left.
 */
export function signedYawDeg(g: vec3, b: vec3): number {
  return Math.atan2(g.cross(b).dot(vec3.up()), g.dot(b)) / DEG
}

/** Turns a horizontal direction about world up; positive degrees turn it to the left. */
export function yawRotate(direction: vec3, degrees: number): vec3 {
  return quat.angleAxis(degrees * DEG, vec3.up()).multiplyVec3(direction)
}

/** Points a surface normal back toward `viewer` (World Query normals can come back either way). */
export function faceToward(normal: vec3, point: vec3, viewer: vec3): vec3 {
  const n = normal.length > 1e-4 ? normal.normalize() : vec3.zero()
  return n.dot(viewer.sub(point)) < 0 ? n.uniformScale(-1) : n
}

/** The wearer's gaze, flattened onto the ground plane, from the world camera (getForwardPosition, not IK forward()). */
export type Gaze = {head: vec3; forward: vec3; flatForward: vec3}

/**
 * The wall rule shared by WallSeeker and GeigerTarget: vertical (|n.y| < maxNormalY) and, when `flatGaze`
 * is given, user-facing (n·g < −facing).
 */
export function isUprightWall(normal: vec3, maxNormalY: number, flatGaze?: vec3, facing: number = 0.5): boolean {
  if (Math.abs(normal.y) >= maxNormalY) return false
  return flatGaze ? normal.dot(flatGaze) < -facing : true
}

/** A WallHit at `position`, its normal turned toward the head. */
export function makeWallHit(position: vec3, normal: vec3, head: vec3): WallHit {
  return {position, normal: faceToward(normal, position, head), distanceCm: position.sub(head).length}
}

/**
 * Where a ray meets a pretend wall (Preview has no World Query depth). The wall is the plane through `point`
 * with `normal` (facing the viewer), 6 m wide and 4 m tall. Returns undefined on a miss.
 */
export function rayFakeWall(origin: vec3, direction: vec3, length: number, point: vec3, normal: vec3): vec3 | undefined {
  const denominator = direction.dot(normal)
  if (denominator > -0.05) return undefined
  const t = point.sub(origin).dot(normal) / denominator
  if (t <= 0 || t > length) return undefined
  const hit = origin.add(direction.uniformScale(t))
  const across = normal.cross(vec3.up())
  const offset = hit.sub(point)
  if (across.length > 1e-4 && Math.abs(offset.dot(across.normalize())) > 300) return undefined
  if (Math.abs(offset.y) > 200) return undefined
  return hit
}
