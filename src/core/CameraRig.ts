import * as THREE from 'three';
import { getTerrainHeight } from '../types/contracts';

/**
 * Heroic 3/4 Action-Adventure Camera Rig for WILDSONG.
 * Follows Aelion smoothly over rolling terrain with subtle directional look-ahead,
 * trauma-squared micro screenshake, dash FOV punch, and dynamic boss framing zoom!
 */
export class HeroCameraRig {
  private readonly targetPos = new THREE.Vector3();
  private readonly smoothFocus = new THREE.Vector3();
  private readonly lookAhead = new THREE.Vector3();
  private readonly baseOffset = new THREE.Vector3(0, 12.6, 13.8);
  private readonly desiredCameraPos = new THREE.Vector3();

  private currentFov = 42;
  private currentZoom = 1.0;
  private trauma = 0;

  constructor(private readonly camera: THREE.PerspectiveCamera) {
    this.camera.fov = 42;
    this.camera.near = 0.2;
    this.camera.far = 260;
    this.camera.updateProjectionMatrix();
  }

  snapTo(x: number, z: number): void {
    const y = getTerrainHeight(x, z);
    this.smoothFocus.set(x, y + 1.15, z);
    this.lookAhead.set(0, 0, 0);
    this.camera.position.copy(this.smoothFocus).add(this.baseOffset);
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
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    const groundY = getTerrainHeight(playerX, playerZ);

    if (isTitle) {
      // Iconic BotW sweeping hero framing: positions Aelion gracefully in the open clearing
      // between the upper title crest and the lower Begin Journey CTA!
      const orbitAngle = reducedMotion ? 0.34 : 0.34 + Math.sin(elapsed * 0.28) * 0.32;
      const dist = 5.85;
      const focusX = playerX - 0.12;
      const focusY = groundY + 1.42;
      const focusZ = playerZ;
      this.smoothFocus.lerp(this.targetPos.set(focusX, focusY, focusZ), 1 - Math.exp(-5 * safeDt));
      this.desiredCameraPos.set(
        playerX + Math.sin(orbitAngle) * dist,
        groundY + 1.92,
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
    const targetLookX = THREE.MathUtils.clamp(vx * 0.24, -2.1, 2.1);
    const targetLookZ = THREE.MathUtils.clamp(vz * 0.24, -2.1, 2.1);
    const lookAlpha = 1 - Math.exp(-4.2 * safeDt);
    this.lookAhead.x += (targetLookX - this.lookAhead.x) * lookAlpha;
    this.lookAhead.z += (targetLookZ - this.lookAhead.z) * lookAlpha;

    this.targetPos.set(playerX + this.lookAhead.x, groundY + 1.05, playerZ + this.lookAhead.z);
    this.smoothFocus.lerp(this.targetPos, 1 - Math.exp(-9.5 * safeDt));

    // Slightly pull back during boss battles for crisp telegraph readability
    const desiredZoom = hasBoss ? 1.16 : 1.0;
    this.currentZoom += (desiredZoom - this.currentZoom) * (1 - Math.exp(-2.8 * safeDt));

    // Subtle heroic FOV punch during Wind-Dash!
    const desiredFov = isDashing ? 45.5 : 42.0;
    if (Math.abs(this.currentFov - desiredFov) > 0.02) {
      this.currentFov += (desiredFov - this.currentFov) * (1 - Math.exp(-10 * safeDt));
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    // Trauma-squared screenshake (punchy yet ergonomic — never nauseating!)
    this.trauma = Math.max(this.trauma, traumaInput);
    const shakeMag = reducedMotion ? 0 : this.trauma * this.trauma * 0.58;
    const shakeX = shakeMag * Math.sin(elapsed * 57.3) * Math.cos(elapsed * 23.1);
    const shakeY = shakeMag * Math.cos(elapsed * 61.7) * 0.7;
    const shakeZ = shakeMag * Math.sin(elapsed * 49.9) * 0.5;
    this.trauma = Math.max(0, this.trauma - safeDt * 2.2);

    this.desiredCameraPos.set(
      this.smoothFocus.x + this.baseOffset.x * this.currentZoom + shakeX,
      this.smoothFocus.y + this.baseOffset.y * this.currentZoom + shakeY,
      this.smoothFocus.z + this.baseOffset.z * this.currentZoom + shakeZ,
    );

    this.camera.position.lerp(this.desiredCameraPos, 1 - Math.exp(-10 * safeDt));
    this.camera.lookAt(
      this.smoothFocus.x + shakeX * 0.35,
      this.smoothFocus.y + shakeY * 0.35,
      this.smoothFocus.z + shakeZ * 0.35,
    );
  }
}
