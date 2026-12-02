import * as THREE from 'three';
import { getTerrainHeight } from '../types/contracts';

const TITLE_DIST = 5.7;
const TITLE_EYE_Y = 1.78;
const TITLE_FOCUS_Y = 1.25;
const PORTRAIT_DISTANCE = 0.82;

// The enemy pool supplies the articulated boss root for each gameplay camera.
// Keeping the link camera-local also isolates the shared renderer's hero showcase.
const bossAnchors = new WeakMap<THREE.Camera, THREE.Vector3>();
export function setBossFramingAnchor(camera: THREE.Camera, anchor?: THREE.Vector3): void {
  if (anchor) bossAnchors.set(camera, anchor);
  else bossAnchors.delete(camera);
}

/**
 * Heroic 3/4 Action-Adventure Camera Rig for WILDSONG.
 * Follows Aelion smoothly over rolling terrain with subtle directional look-ahead,
 * trauma-squared micro screenshake, dash FOV punch, and dynamic boss framing zoom!
 */
export class HeroCameraRig {
  private readonly targetPos = new THREE.Vector3();
  private readonly smoothFocus = new THREE.Vector3();
  private readonly lookAhead = new THREE.Vector3();
  // Closer, slightly lower 3/4 heroic survivors offset (~90-100px hero height at 720p)
  private readonly baseOffset = new THREE.Vector3(0, 8.9, 10.9);
  private readonly desiredCameraPos = new THREE.Vector3();
  private readonly coarsePointerQuery: MediaQueryList | null;

  private currentFov = 42;
  private currentZoom = 1.0;
  private trauma = 0;

  constructor(private readonly camera: THREE.PerspectiveCamera) {
    this.coarsePointerQuery = typeof window !== 'undefined' ? window.matchMedia?.('(pointer: coarse)') ?? null : null;
    this.camera.fov = 42;
    this.camera.near = 0.2;
    this.camera.far = 260;
    this.camera.updateProjectionMatrix();
  }

  snapTo(x: number, z: number, isTitle = false): void {
    this.trauma = 0;
    const y = getTerrainHeight(x, z);
    this.lookAhead.set(0, 0, 0);
    if (isTitle) {
      const orbitAngle = 0.34;
      const dist = TITLE_DIST;
      this.smoothFocus.set(x - 0.12, y + TITLE_FOCUS_Y, z);
      this.camera.position.set(
        x + Math.sin(orbitAngle) * dist,
        y + TITLE_EYE_Y,
        z + Math.cos(orbitAngle) * dist,
      );
      this.currentFov = 38;
      this.camera.fov = 38;
      this.camera.updateProjectionMatrix();
      this.camera.lookAt(this.smoothFocus);
      return;
    }
    this.smoothFocus.set(x, y + 1.15, z);
    this.currentZoom = this.framingDistance();
    this.currentFov = 42;
    this.camera.fov = 42;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(this.baseOffset).multiplyScalar(this.currentZoom).add(this.smoothFocus);
    this.camera.lookAt(this.smoothFocus);
  }

  update(
    dt: number,
    elapsed: number,
    playerX: number,
    playerZ: number,
    vx: number,
    vz: number,
    isDashing: boolean,
    isTitle: boolean,
    hasBoss: boolean,
    traumaInput: number,
    reducedMotion = false,
    enemyCount = 0,
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    const groundY = getTerrainHeight(playerX, playerZ);

    if (isTitle) {
      // Iconic BotW sweeping hero framing: positions Aelion gracefully in the open clearing
      // between the upper title crest and the lower Begin Journey CTA!
      const orbitAngle = reducedMotion ? 0.34 : 0.34 + Math.sin(elapsed * 0.28) * 0.32;
      const dist = TITLE_DIST;
      const focusX = playerX - 0.12;
      const focusY = groundY + TITLE_FOCUS_Y;
      const focusZ = playerZ;
      this.smoothFocus.lerp(this.targetPos.set(focusX, focusY, focusZ), 1 - Math.exp(-5 * safeDt));
      this.desiredCameraPos.set(
        playerX + Math.sin(orbitAngle) * dist,
        groundY + TITLE_EYE_Y,
        playerZ + Math.cos(orbitAngle) * dist,
      );
      this.camera.position.lerp(this.desiredCameraPos, 1 - Math.exp(-4.5 * safeDt));
      this.camera.lookAt(this.smoothFocus);
      const targetFov = 38;
      if (Math.abs(this.currentFov - targetFov) > 0.05) {
        this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-6 * safeDt));
        this.camera.fov = this.currentFov;
        this.camera.updateProjectionMatrix();
      }
      return;
    }

    // Smooth look-ahead into player's travel direction (lets player see incoming threats earlier!)
    const targetLookX = THREE.MathUtils.clamp(vx * 0.28, -2.3, 2.3);
    const targetLookZ = THREE.MathUtils.clamp(vz * 0.28, -2.3, 2.3);
    const lookAlpha = 1 - Math.exp(-4.5 * safeDt);
    this.lookAhead.x += (targetLookX - this.lookAhead.x) * lookAlpha;
    this.lookAhead.z += (targetLookZ - this.lookAhead.z) * lookAlpha;

    // Reserve room below the boss HUD for the Stalker turret and the Warden visor.
    const portrait = this.camera.aspect < 1;
    const bossHeadroom = hasBoss ? 1.75 : 0;
    const boss = hasBoss && portrait ? bossAnchors.get(this.camera) : undefined;
    // Portrait has little lateral room. Track the midpoint along X, with a cap
    // so distant spawns never pull the hero outside the playable view.
    const biasX = boss ? THREE.MathUtils.clamp((boss.x - playerX) * 0.46, -3.1, 3.1) : 0;
    this.targetPos.set(playerX + this.lookAhead.x * (boss ? 0.35 : 1) + biasX,
      groundY + 1 + bossHeadroom, playerZ + this.lookAhead.z - 1.28 * bossHeadroom);
    this.smoothFocus.lerp(this.targetPos, 1 - Math.exp(-9.5 * safeDt));

    // Subtle zoom-out as enemy count rises + boss framing + portrait breathing room
    const swarmZoom = THREE.MathUtils.clamp((enemyCount - 12) / 85, 0, 1) * 0.14;
    const bossZoom = hasBoss ? (portrait ? 0.33 : 0.16) : 0;
    const desiredZoom = this.framingDistance() + swarmZoom + bossZoom;
    this.currentZoom += (desiredZoom - this.currentZoom) * (1 - Math.exp(-2.6 * safeDt));

    // Subtle heroic FOV punch during Wind-Dash!
    const desiredFov = isDashing ? 45.5 : 42.0;
    if (Math.abs(this.currentFov - desiredFov) > 0.02) {
      this.currentFov += (desiredFov - this.currentFov) * (1 - Math.exp(-10 * safeDt));
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    this.desiredCameraPos.copy(this.baseOffset).multiplyScalar(this.currentZoom).add(this.smoothFocus);
    this.camera.position.lerp(this.desiredCameraPos, 1 - Math.exp(-10 * safeDt));
    this.camera.lookAt(this.smoothFocus);

    // Apply shake after follow smoothing so it neither lags nor accumulates.
    this.trauma = reducedMotion ? 0 : THREE.MathUtils.clamp(Math.max(traumaInput, this.trauma - 4.6 * safeDt), 0, 1);
    if (this.trauma > 0) {
      const radiansPerPixel = 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) / Math.max(1, window.innerHeight);
      const angle = 6 * radiansPerPixel * this.trauma ** 2;
      this.camera.rotateY(angle * 0.8 * Math.sin(elapsed * 63));
      this.camera.rotateX(angle * 0.6 * Math.cos(elapsed * 79));
    }
  }

  private framingDistance(): number {
    // Portrait phones: pull in so Aelion reads ~118-128px tall at 390x844 while the swarm still shows.
    if (this.camera.aspect < 0.78) return PORTRAIT_DISTANCE;
    // Keep the hero legible on a short, wide phone while retaining the swarm pull-back.
    if (
      this.camera.aspect > 1.95 &&
      window.innerHeight <= 600 &&
      this.coarsePointerQuery?.matches
    ) {
      return 1 - Math.min(0.07, (this.camera.aspect - 1.95) * 0.25);
    }
    return 1;
  }
}
