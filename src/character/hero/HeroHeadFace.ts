import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { HeroExpression } from '../HeroTextures';
import {
  assignSmoothSkinWeights,
  buildLoftedMeshGeometry,
  paintVertexColors,
  smoothstep,
  tagDynamicUnbatched,
  tagOutline,
  type LoftRing,
} from './HeroSculptUtils';

export interface HeroFaceMaterials {
  skinMat: THREE.MeshToonMaterial;
  faceSkinMat: THREE.MeshToonMaterial;
  eyelidSkinMat: THREE.MeshToonMaterial;
  irisMat: THREE.MeshToonMaterial;
  scleraMat: THREE.MeshToonMaterial;
  lashMat: THREE.MeshToonMaterial;
  browMat: THREE.MeshToonMaterial;
  lipLineMat: THREE.MeshToonMaterial;
  mouthInteriorMat: THREE.MeshToonMaterial;
  teethMat: THREE.MeshToonMaterial;
  earringMat: THREE.MeshToonMaterial;
  outlineFaceMat: THREE.Material;
}

export interface HeroHeadBuildResult {
  earL: THREE.Group;
  earR: THREE.Group;
  faceController: HeroFaceController;
}

/**
 * Live 3D facial expression & blinking controller for Aelion's sculpted head.
 * Drives real 3D eyelids, 3D eyeball gaze, 3D eyebrows, and 3D expression mouth shapes
 * with zero per-frame allocations.
 */
export class HeroFaceController {
  private lastExpr: HeroExpression | null = null;
  private lastIntensity = -1;
  private skinnedExpressions?: THREE.Object3D[];

  // A batched draw traverses the shared skeleton even for hidden expression groups.
  // Collapse their triangles at the pivot, after the nonsingular rest pose is bound.
  enableSkinnedExpressions(): void {
    this.skinnedExpressions = [this.mouthNeutral, this.mouthSmile, this.mouthFierce, this.mouthWince, this.winceSquintGroup];
    if (this.mouthGrin) this.skinnedExpressions.push(this.mouthGrin);
    this.syncExpressionBones();
  }

  private syncExpressionBones(): void {
    if (!this.skinnedExpressions) return;
    for (const part of this.skinnedExpressions) part.scale.setScalar(part.visible ? 1 : 0);
  }

  constructor(
    private readonly eyePivotL: THREE.Group,
    private readonly eyePivotR: THREE.Group,
    private readonly upperLidL: THREE.Group,
    private readonly upperLidR: THREE.Group,
    private readonly lowerLidL: THREE.Group,
    private readonly lowerLidR: THREE.Group,
    private readonly browL: THREE.Group,
    private readonly browR: THREE.Group,
    private readonly mouthNeutral: THREE.Object3D,
    private readonly mouthSmile: THREE.Object3D,
    private readonly mouthFierce: THREE.Object3D,
    private readonly mouthWince: THREE.Object3D,
    private readonly winceSquintGroup: THREE.Object3D,
    private readonly mouthGrin: THREE.Object3D | null = null,
  ) {
    this.update('cheerful', 0, 0, 0);
  }

  /**
   * `intensity` (0..1) is the Hero Studio portrait focus: the brows knit low and steep toward the
   * bridge and the lids narrow into a fierce, determined glare (ref 10-combat-bow).
   */
  update(expression: HeroExpression, blinkAmount: number, gazeX: number, gazeY: number, intensity = 0): void {
    const blink = Math.max(0, Math.min(1, blinkAmount));
    const focus = Math.max(0, Math.min(1, intensity));
    const isWince = expression === 'wince';

    // Real 3D eyeball gaze rotation inside the orbital sockets
    const gx = Math.max(-0.75, Math.min(0.75, gazeX));
    const gy = Math.max(-0.5, Math.min(0.5, gazeY));
    const yaw = gx * 0.24;
    const pitch = -gy * 0.16;
    this.eyePivotL.rotation.set(pitch, yaw, 0);
    this.eyePivotR.rotation.set(pitch, yaw, 0);

    // Upper eyelid physical blink rotation + subtle expression aperture
    // Negative X rotation tilts +Z upward (open); positive tilts +Z downward (closed over iris!)
    const exprLidDrop =
      expression === 'fierce'
        ? 0.14
        : expression === 'determined'
          ? 0.07
          : expression === 'exhausted'
            ? 0.28
            : isWince
              ? 0.96
              : 0;
    const lidClose = Math.min(1, Math.max(blink, exprLidDrop + focus * 0.12));
    const upperAngle = -0.54 + lidClose * 0.88;
    this.upperLidL.rotation.x = upperAngle;
    this.upperLidR.rotation.x = upperAngle;

    // Lower eyelid gently rises on smiles, blinks, and winces
    const lowerRise =
      expression === 'triumphant' || expression === 'cheerful'
        ? 0.02
        : isWince
          ? 0.22
          : blink * 0.14 + focus * 0.05;
    this.lowerLidL.rotation.x = 0.08 - lowerRise;
    this.lowerLidR.rotation.x = 0.08 - lowerRise;

    // Squint chevrons appear only on hard wince impact
    this.winceSquintGroup.visible = isWince;

    // 3D Eyebrow position & tilt per expression
    if (expression !== this.lastExpr || focus !== this.lastIntensity) {
      this.lastExpr = expression;
      this.lastIntensity = focus;

      let browY = 0.0815;
      let browTilt = -0.16; // confident heroic brow, angled in toward the bridge
      let browZ = 0;

      if (expression === 'determined') {
        browY = 0.0792;
        browTilt = -0.26;
      } else if (expression === 'fierce') {
        browY = 0.0775;
        browTilt = -0.28;
        browZ = 0.002;
      } else if (expression === 'wince') {
        browY = 0.079;
        browTilt = 0.18;
      } else if (expression === 'triumphant') {
        browY = 0.0845;
        browTilt = 0.04;
      } else if (expression === 'exhausted') {
        browY = 0.0805;
        browTilt = 0.19;
      }

      // Fierce focus: the inner heads knit low toward the bridge and the tails sweep up into a
      // determined V (the arched ribbon's tail otherwise droops into a soft, worried look).
      browY -= focus * 0.0018;
      browTilt += (0.2 - browTilt) * focus;
      browZ += focus * 0.0016;
      const browX = 0.0365 - focus * 0.0018;

      this.browL.position.set(browX, browY, 0.0872 + browZ);
      this.browL.rotation.set(0.03 + focus * 0.08, 0.25, browTilt);

      this.browR.position.set(-browX, browY, 0.0872 + browZ);
      this.browR.rotation.set(0.03 + focus * 0.08, -0.25, -browTilt);

      this.mouthNeutral.visible = expression === 'determined' || expression === 'exhausted';
      this.mouthSmile.visible = expression === 'cheerful' || (expression === 'triumphant' && !this.mouthGrin);
      if (this.mouthGrin) this.mouthGrin.visible = expression === 'triumphant';
      this.mouthFierce.visible = expression === 'fierce';
      this.mouthWince.visible = expression === 'wince';
      this.syncExpressionBones();
    }
  }
}

/**
 * Sculpts Link's BotW/TotK anatomical head shell in `head` local space:
 * - Chin bottom: y = -0.046, Skull crown top: y = +0.192 (~0.238m tall -> 6.6-7 heads heroic proportion!)
 * - Sculpted brow ridge, recessed orbital sockets, cheekbones, delicate upturned nose,
 *   sculpted upper/lower lip planes, youthful V-oval jaw & firm chin, occiput cranium,
 *   and baked vertex-color BotW cheek blush & subtle warm crease AO.
 */
function createSculptedHeadGeometry(): THREE.BufferGeometry {
  // Dense enough that painted cel shapes (fringe shadow, nose facet) hold crisp edges in close-ups.
  const radialSegs = 64;
  const heightSegs = 52;

  // Vertical profile from under-chin jaw junction (y = -0.048) to skull crown (y = +0.190)
  const yMin = -0.048;
  const yMax = 0.190;
  const rings: LoftRing[] = [];

  for (let r = 0; r <= heightSegs; r++) {
    const v = r / heightSegs;
    // Slight non-linear distribution concentrating rings around chin/lips/nose/eyes/brow
    const y = THREE.MathUtils.lerp(yMin, yMax, v);

    // Normalized vertical parameter for head silhouette (-1 at chin, +1 at crown)
    const yn = ((y - (yMin + yMax) * 0.5) / ((yMax - yMin) * 0.5));
    const capT = Math.sqrt(Math.max(0.0004, 1 - yn * yn));

    // Base cranium ellipsoid (youthful Link proportions: fuller cheeks, clean tapered jaw)
    let rx = 0.088 * capT;
    let rzFront = 0.091 * capT;
    let rzBack = 0.104 * capT;

    // Taper lower jaw into Link's youthful soft-V oval (avoid overly sharp alien chin!)
    if (y < 0.048) {
      const jawT = smoothstep(0.048, -0.046, y);
      rx *= 1 - jawT * 0.27;
      rzFront *= 1 + smoothstep(0.015, -0.025, y) * 0.06;
      rzBack *= 1 - jawT * 0.44;
    }

    // Slight cranium fullness at upper-mid skull (y = 0.09..0.15)
    const skullFull = Math.exp(-Math.pow((y - 0.115) / 0.06, 2));
    rx *= 1 + skullFull * 0.06;
    rzBack *= 1 + skullFull * 0.07;

    const pts: THREE.Vector3[] = [];
    for (let s = 0; s < radialSegs; s++) {
      // theta = 0 is +Z (center front face), +PI/2 is +X (left ear), PI is -Z (back of head)
      const theta = (s / radialSegs) * Math.PI * 2;
      const st = Math.sin(theta);
      const ct = Math.cos(theta);

      const isFront = ct > 0;
      let x = st * rx;
      let z = ct * (isFront ? rzFront : rzBack);
      let yAdj = y;

      if (isFront) {
        // Gentle planar cheek flattening & youthful jawline bevel (anime/BotW planes, NOT a round egg!)
        const frontMask = Math.pow(ct, 1.3);
        const sideMask = Math.abs(st);

        // 1. Forehead slight backward slope above brow (y > 0.088)
        if (y > 0.088) {
          const fh = smoothstep(0.088, 0.165, y);
          z -= fh * 0.007 * frontMask;
        }

        // 2. Sculpted Brow Ridge (y = 0.084)
        const browBand = Math.exp(-Math.pow((y - 0.084) / 0.013, 2)) * Math.exp(-Math.pow(st / 0.62, 2));
        z += browBand * 0.0085;

        // 3. Recessed Orbital Eye Sockets (centered at x = ±0.0365, y = 0.060)
        const eyeDistL = Math.hypot((x - 0.0365) / 0.025, (y - 0.059) / 0.018);
        const eyeDistR = Math.hypot((x + 0.0365) / 0.025, (y - 0.059) / 0.018);
        const eyeRecess =
          Math.exp(-eyeDistL * eyeDistL * 1.65) + Math.exp(-eyeDistR * eyeDistR * 1.65);
        z -= eyeRecess * 0.0155;

        // 4. Sculpted Cheekbones (zygomatic lift below outer eyes, y = 0.036, x = ±0.052)
        const cheekL = Math.exp(-Math.pow((x - 0.050) / 0.024, 2) - Math.pow((y - 0.034) / 0.022, 2));
        const cheekR = Math.exp(-Math.pow((x + 0.050) / 0.024, 2) - Math.pow((y - 0.034) / 0.022, 2));
        z += (cheekL + cheekR) * 0.0085;
        x += (cheekL - cheekR) * 0.004;

        // 5. Delicate Sculpted BotW Link Nose (smooth slender bridge -> gently upturned tip -> crisp underside!)
        const noseWidth = Math.exp(-Math.pow(x / 0.0115, 2));
        if (y > 0.017 && y < 0.078) {
          const bridgeT = smoothstep(0.074, 0.031, y);
          const underCut = smoothstep(0.019, 0.029, y);
          const noseRidge = bridgeT * underCut * noseWidth;
          const crest = Math.exp(-Math.pow(x / 0.0065, 2));
          z += noseRidge * (0.0125 + crest * 0.0075);
          // Subtle rounded tip softness & alar nostril wings
          const tipRound = Math.exp(-Math.pow(x / 0.006, 2) - Math.pow((y - 0.031) / 0.006, 2));
          z += tipRound * 0.002;
          const wingL = Math.exp(-Math.pow((x - 0.009) / 0.0055, 2) - Math.pow((y - 0.0265) / 0.005, 2));
          const wingR = Math.exp(-Math.pow((x + 0.009) / 0.0055, 2) - Math.pow((y - 0.0265) / 0.005, 2));
          z += (wingL + wingR) * 0.004;
        }

        // 6. Sculpted Lips & Mouth Plane (y = -0.001 lip crease, upper lip +0.005, lower lip -0.008)
        const mouthW = Math.exp(-Math.pow(x / 0.021, 2));
        const upperLip = Math.exp(-Math.pow((y - 0.0055) / 0.0055, 2)) * mouthW;
        const lipCrease = Math.exp(-Math.pow((y + 0.0005) / 0.0035, 2)) * mouthW;
        const lowerLip = Math.exp(-Math.pow((y + 0.008) / 0.006, 2)) * mouthW * 0.92;
        const chinDip = Math.exp(-Math.pow((y + 0.018) / 0.0065, 2)) * mouthW * 0.85;
        z += upperLip * 0.0065 - lipCrease * 0.0038 + lowerLip * 0.006 - chinDip * 0.0045;

        // 7. Firm Youthful Rounded-V Chin (y = -0.033)
        const chinMask = Math.exp(-Math.pow(x / 0.028, 2) - Math.pow((y + 0.031) / 0.016, 2));
        z += chinMask * 0.0095;
        yAdj -= chinMask * 0.0025;

        // 8. Taper jaw corners cleanly so 3/4 view shows BotW's crisp angular jawline
        if (y < 0.02 && sideMask > 0.35) {
          const jawAngle = smoothstep(0.02, -0.035, y) * smoothstep(0.35, 0.88, sideMask);
          z -= jawAngle * 0.011;
          // A crisp mandible plane: tuck the lower jaw edge in so the 3/4 view reads a clean line.
          x *= 1 - smoothstep(-0.012, -0.044, y) * smoothstep(0.45, 0.95, sideMask) * 0.06;
        }
      } else {
        // Back of skull: slight nape inward hollow below occiput (y < 0.01) so skull transitions cleanly into neck
        if (y < 0.015) {
          const napeT = smoothstep(0.015, -0.045, y) * Math.pow(-ct, 1.2);
          z += napeT * 0.024;
        }
      }

      pts.push(new THREE.Vector3(x, yAdj, z));
    }

    rings.push({ points: pts, v });
  }

  const geo = buildLoftedMeshGeometry(rings, true, true);

  // Bake subtle BotW painterly cheek blush, warm nose-tip glow & orbital/under-chin AO into vertex colors
  paintVertexColors(geo, (x, y, z, _u, _v, out) => {
    out.setRGB(1.0, 1.0, 1.0);
    if (z > 0.03) {
      // Soft rosy-peach BotW cheek blush (matches ref shot 2 & face sheet!)
      const bL = Math.exp(-Math.pow((x - 0.044) / 0.022, 2) - Math.pow((y - 0.034) / 0.015, 2));
      const bR = Math.exp(-Math.pow((x + 0.044) / 0.022, 2) - Math.pow((y - 0.034) / 0.015, 2));
      // Kept light and clean: a painted flush, never a muddy smudge across the cheek plane.
      const blush = smoothstep(0.35, 0.85, Math.min(1, bL + bR));
      out.r = THREE.MathUtils.lerp(out.r, 1.0, blush * 0.16);
      out.g = THREE.MathUtils.lerp(out.g, 0.86, blush * 0.2);
      out.b = THREE.MathUtils.lerp(out.b, 0.8, blush * 0.22);

      // Delicate warm blush tint on nose tip & bridge
      const noseBlush = Math.exp(-Math.pow(x / 0.012, 2) - Math.pow((y - 0.031) / 0.011, 2));
      out.g = THREE.MathUtils.lerp(out.g, 0.88, noseBlush * 0.25);
      out.b = THREE.MathUtils.lerp(out.b, 0.80, noseBlush * 0.28);

      // Crisp anime-cel nose: a bright sunlit bridge stripe on the key side and a tiny warm
      // shadow facet tucked along the far side of the bridge.
      const bridgeY = smoothstep(0.03, 0.04, y) * (1 - smoothstep(0.064, 0.072, y));
      const bridge = bridgeY * (1 - smoothstep(0.0015, 0.0042, Math.abs(x + 0.0035)));
      const tip = Math.exp(-Math.pow((x + 0.0015) / 0.0045, 2) - Math.pow((y - 0.033) / 0.004, 2));
      out.multiplyScalar(1 + bridge * 0.12 + tip * 0.1);
      const facet = smoothstep(0.034, 0.042, y) * (1 - smoothstep(0.058, 0.066, y))
        * smoothstep(0.0035, 0.0065, x) * (1 - smoothstep(0.0105, 0.0135, x));
      out.r *= 1 - facet * 0.1;
      out.g *= 1 - facet * 0.22;
      out.b *= 1 - facet * 0.28;

      // Subtle warm shadow inside eye sockets & nose underside
      const sL = Math.exp(-Math.pow((x - 0.036) / 0.020, 2) - Math.pow((y - 0.062) / 0.013, 2));
      const sR = Math.exp(-Math.pow((x + 0.036) / 0.020, 2) - Math.pow((y - 0.062) / 0.013, 2));
      const noseUnder = Math.exp(-Math.pow(x / 0.009, 2) - Math.pow((y - 0.023) / 0.005, 2));
      const ao = Math.min(1, (sL + sR) * 0.26 + noseUnder * 0.30);
      out.r *= 1 - ao * 0.09;
      out.g *= 1 - ao * 0.24;
      out.b *= 1 - ao * 0.30;

      // Warm sunlit cheek band across the zygomatic planes.
      const cheekLit = Math.exp(-Math.pow((Math.abs(x) - 0.05) / 0.02, 2) - Math.pow((y - 0.042) / 0.011, 2));
      out.r *= 1 + cheekLit * 0.05;
      out.g *= 1 + cheekLit * 0.025;

      // Crisp cel cast shadow of the fringe: a clean diagonal edge that drops toward the far
      // (shadow) side, scalloped where the locks part, so it falls across that brow and lid.
      const scallop = 0.0028 * Math.sin(x * 190 + 0.6) + 0.0016 * Math.sin(x * 470 + 2.1);
      const bangEdge = 0.075 - x * 0.42 + scallop;
      const bang = smoothstep(bangEdge - 0.0016, bangEdge + 0.0016, y) * (1 - smoothstep(0.07, 0.095, Math.abs(x)));
      // Strong enough to survive the sunlit plane's exposure ceiling: a warm terracotta band.
      out.r *= 1 - bang * 0.3;
      out.g *= 1 - bang * 0.5;
      out.b *= 1 - bang * 0.54;

      // Determined brow: a warm crease just under the brow ridge into the inner eye corners.
      const browCrease = Math.exp(-Math.pow((Math.abs(x) - 0.018) / 0.012, 2) - Math.pow((y - 0.072) / 0.006, 2));
      out.g *= 1 - browCrease * 0.12;
      out.b *= 1 - browCrease * 0.16;
    }

    // Subtle warm under-chin & jawline occlusion
    if (y < -0.028) {
      const under = smoothstep(-0.028, -0.048, y);
      out.r *= 1 - under * 0.08;
      out.g *= 1 - under * 0.16;
      out.b *= 1 - under * 0.20;
    }
  });

  applyAnimeFaceNormals(geo);
  return geo;
}

/**
 * Anime-cel face normals: blend the sculpt's normals toward a smooth head ellipsoid so the toon
 * terminator sweeps across the face as one clean plane (no clay lumps from sockets, cheekbones or
 * the lip planes, and no seam down the front meridian). The nose keeps most of its own normals
 * so it still casts a small crisp facet, and the jaw keeps a little for a clean jawline.
 */
function applyAnimeFaceNormals(geo: THREE.BufferGeometry): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const proxy = new THREE.Vector3();
  const own = new THREE.Vector3();
  const cx = 0, cy = 0.068, cz = -0.012;
  const rx = 0.09, ry = 0.13, rz = 0.1;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    proxy.set((x - cx) / (rx * rx), (y - cy) / (ry * ry), (z - cz) / (rz * rz)).normalize();
    own.fromBufferAttribute(nrm, i).normalize();
    const nose = Math.exp(-Math.pow(x / 0.013, 2)) * smoothstep(0.018, 0.026, y) * (1 - smoothstep(0.07, 0.08, y));
    const jaw = smoothstep(0.012, -0.03, y) * smoothstep(0.03, 0.07, Math.abs(x));
    const w = 0.85 * (1 - nose * 0.62) * (1 - jaw * 0.35);
    own.lerp(proxy, w).normalize();
    nrm.setXYZ(i, own.x, own.y, own.z);
  }
  nrm.needsUpdate = true;
}

/**
 * Sculpts a continuous anatomical neck joining `spineUpper` smoothly through `neck` into `head`.
 * Built in `neck` local space (y = -0.045 inside collar up to y = +0.115 inside skull base).
 */
function createSculptedNeckGeometry(): THREE.BufferGeometry {
  const radialSegs = 22;
  const heightSegs = 12;
  const rings: LoftRing[] = [];
  const yStart = -0.042;
  const yEnd = 0.112;

  for (let r = 0; r <= heightSegs; r++) {
    const v = r / heightSegs;
    const y = THREE.MathUtils.lerp(yStart, yEnd, v);
    // Flared base into trapezius/collarbone -> slender youthful mid-neck -> slight flare into skull base
    const baseFlare = Math.pow(1 - smoothstep(0, 0.42, v), 1.6);
    const rx = 0.041 + baseFlare * 0.034 + smoothstep(0.78, 1, v) * 0.004;
    const rz = 0.043 + baseFlare * 0.024 + smoothstep(0.78, 1, v) * 0.006;
    // Slight forward throat curve; the top flare leans back into the skull base, not the jaw.
    const zShift = -0.008 * (1 - v) + 0.004 * Math.sin(v * Math.PI) - 0.006 * smoothstep(0.7, 1, v);

    const pts: THREE.Vector3[] = [];
    for (let s = 0; s < radialSegs; s++) {
      const a = (s / radialSegs) * Math.PI * 2;
      const sx = Math.sin(a);
      const cz = Math.cos(a);
      // Subtle sternocleidomastoid muscle contour on front-sides
      const scm = Math.exp(-Math.pow((Math.abs(sx) - 0.55) / 0.28, 2)) * Math.max(0, cz) * 0.003;
      pts.push(new THREE.Vector3(sx * rx, y, cz * rz + zShift + scm));
    }
    rings.push({ points: pts, v });
  }

  const geo = buildLoftedMeshGeometry(rings, false, false);
  paintVertexColors(geo, (_x, y, z, _u, _v, out) => {
    // Classic BotW warm cast shadow right under the chin along upper front neck!
    const chinShade = smoothstep(0.03, 0.095, y) * smoothstep(-0.02, 0.045, z);
    out.setRGB(1 - chinShade * 0.10, 1 - chinShade * 0.22, 1 - chinShade * 0.28);
  });
  return geo;
}

/**
 * Sculpts a pointed Hylian ear (NOT a cone!) with raised outer helix rim,
 * recessed inner concha hollow, graceful ~34° upward-back sweep, and earlobe.
 * Built in ear local space for `side` (+1 = Left ear pointing +X, -1 = Right ear pointing -X).
 */
function createPointedHylianEarGeometry(side: -1 | 1): THREE.BufferGeometry {
  const segs = 12;
  const radSegs = 14;
  const length = 0.118;
  const rings: LoftRing[] = [];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs; // 0 = skull root, 1 = pointed tip
    // Graceful upward & slightly backward sweep matching screenshot 2 & 3 (~34 deg lift, swept back)
    const cx = side * (t * length * 0.86);
    const cy = t * length * 0.50 + Math.sin(t * Math.PI) * 0.008;
    const cz = -t * length * 0.34 - t * t * 0.012;

    // Height & thickness envelope: broad base + full mid blade + crisp tapered Hylian point
    const h = (0.026 * (1 - t * 0.18) * Math.pow(1 - t * t, 0.65) + 0.0022) * (t < 0.15 ? 0.82 + t * 1.2 : 1);
    const th = 0.0105 * Math.pow(1 - t * 0.82, 0.72) + 0.0018;

    const pts: THREE.Vector3[] = [];
    for (let s = 0; s < radSegs; s++) {
      // Cross-section around ear axis: angle 0 = +Z front face, PI/2 = +Y upper helix, PI = -Z back, -PI/2 = -Y lower rim
      const a = (s / radSegs) * Math.PI * 2;
      const ca = Math.cos(a); // Z (front/back of ear)
      const sa = Math.sin(a); // Y (upper/lower blade)

      let localY = sa * h;
      let localZ = ca * th;

      // Carve concave inner concha hollow on the front face (+Z) while keeping outer helix rim thick & raised!
      if (ca > 0.15 && t > 0.08 && t < 0.78) {
        const rimFactor = Math.abs(sa); // 0 in center hollow, 1 at top/bottom helix rim
        const hollow = (1 - smoothstep(0.32, 0.82, rimFactor)) * smoothstep(0.08, 0.28, t) * (1 - smoothstep(0.55, 0.80, t));
        localZ -= hollow * 0.0085 * ca;
      }
      // Subtle raised upper helix lip
      if (sa > 0.55 && ca > -0.2) {
        localZ += 0.0032 * (1 - t * 0.65);
      }

      // Preserve consistent outward CCW winding for both +1 and -1 sides!
      // When extruding along +X (side > 0), angle 0=+Z -> PI/2=+Y goes CW around +X, so reverse for side > 0!
      const px = cx;
      const py = cy + localY;
      const pz = cz + localZ;
      pts.push(new THREE.Vector3(px, py, pz));
    }
    if (side > 0) pts.reverse();
    rings.push({ points: pts, v: t });
  }

  const geo = buildLoftedMeshGeometry(rings, true, true);
  paintVertexColors(geo, (x, _y, z, _u, v, out) => {
    // Warm rosy-peach tint inside the front concha hollow and along translucent sunlit tip!
    const inner = z > -0.008 && v > 0.12 && v < 0.65 ? 1 - Math.abs(v - 0.35) * 2.2 : 0;
    const clamped = Math.max(0, Math.min(1, inner));
    // Rosy, slightly shaded concha; a warm translucent glow toward the tip.
    out.setRGB(1.0 - clamped * 0.06, 1 - clamped * 0.26, 1 - clamped * 0.32);
    const tipGlow = smoothstep(0.7, 1, v);
    out.g *= 1 - tipGlow * 0.06;
    out.b *= 1 - tipGlow * 0.1;
    // Slight darker ear root where it joins the head
    const rootAo = 1 - smoothstep(0, 0.16, Math.abs(x) / 0.10) * 0.10;
    out.multiplyScalar(0.92 + 0.08 * rootAo);
  });
  return geo;
}

/**
 * Builds two-layer 3D eye geometries:
 * 1. Crisp white sclera ellipsoid filling the recessed socket cleanly.
 * 2. Curved 3D cerulean iris/cornea lens cap seated cleanly on the front surface of the sclera,
 *    so luminous white sclera ALWAYS frames both inner and outer corners of Link's almond eye!
 */
function createScleraGeometry(gameplay: boolean): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(0.0205, gameplay ? 14 : 28, gameplay ? 10 : 20);
  geo.scale(1.12, 0.94, 0.84);
  // Soft cool upper-lash cast shadow across the top of the white, plus a faint corner shade.
  paintVertexColors(geo, (x, y, _z, _u, _v, out) => {
    const lash = smoothstep(0.004, 0.0125, y);
    const corner = smoothstep(0.012, 0.022, Math.abs(x)) * 0.35;
    const k = Math.min(1, lash + corner);
    out.setRGB(1 - 0.27 * k, 1 - 0.24 * k, 1 - 0.13 * k);
  });
  return geo;
}

function createIrisCorneaGeometry(): THREE.BufferGeometry {
  // Polar front disc/dome covering radius ~0.0118 on the front of the eyeball (phi: 0..0.62 rad)
  const segs = 24;
  const rings = 5;
  const maxTheta = 0.62;
  const rx = 0.0208 * 1.12;
  const ry = 0.0208 * 0.94;
  const rz = 0.0208 * 0.84;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // Center vertex (front pole +Z)
  positions.push(0, 0, rz + 0.0008);
  uvs.push(0.5, 0.5);

  for (let r = 1; r <= rings; r++) {
    const frac = r / rings;
    const theta = frac * maxTheta;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      // Generous BotW Link elliptical iris proportion with crisp white sclera corners
      positions.push(ca * sinT * rx * 0.90, sa * sinT * ry * 1.08, cosT * rz + 0.0007);
      uvs.push(0.5 + ca * frac * 0.495, 0.5 + sa * frac * 0.495);
    }
  }

  for (let s = 0; s < segs; s++) {
    const next = (s + 1) % segs;
    indices.push(0, 1 + s, 1 + next);
  }
  for (let r = 1; r < rings; r++) {
    const rowA = 1 + (r - 1) * segs;
    const rowB = 1 + r * segs;
    for (let s = 0; s < segs; s++) {
      const next = (s + 1) % segs;
      indices.push(rowA + s, rowB + s, rowB + next);
      indices.push(rowA + s, rowB + next, rowA + next);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a curved 3D upper eyelid shell + crisp sculpted dark upper eyelash arch
 * wrapping snugly over the eyeball at radius `rLid`.
 */
function createUpperEyelidGroup(
  side: -1 | 1,
  eyelidSkinMat: THREE.Material,
  lashMat: THREE.Material,
): THREE.Group {
  const pivot = new THREE.Group();
  tagDynamicUnbatched(pivot);

  // SphereGeometry centers phi = +PI/2 directly on +Z (front of eyeball), so scaling (X, Y, Z)
  // preserves exact horizontal/vertical/depth radii without needing rotateY!
  const lidGeo = new THREE.SphereGeometry(0.0218, 18, 12, Math.PI * 0.08, Math.PI * 0.84, 0.06, Math.PI * 0.42);
  lidGeo.scale(1.16, 0.98, 0.88);
  const lidMesh = new THREE.Mesh(lidGeo, eyelidSkinMat);
  lidMesh.castShadow = false;
  lidMesh.receiveShadow = false;
  pivot.add(lidMesh);

  // Crisp sculpted 3D almond upper eyelash ribbon hugging the bottom rim (theta = 0.48*PI) of the upper lid
  const lashPts: THREE.Vector3[] = [];
  const segs = 10;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs; // 0 = inner eye corner, 1 = outer wing
    const ux = side * (t * 2 - 1); // inner (-side) to outer (+side)
    const angle = ux * 0.88;
    const lx = Math.sin(angle) * 0.0252;
    // Slight almond arch right along the lid bottom rim so skin & lash travel as one unit during blink!
    const archY = 0.0012 + Math.cos(ux * Math.PI * 0.5) * 0.0022 + (t - 0.5) * 0.0018;
    const lz = Math.cos(angle) * 0.0198;
    lashPts.push(new THREE.Vector3(lx, archY, lz));
  }
  const lashCurve = new THREE.CatmullRomCurve3(lashPts);
  const lashGeo = new THREE.TubeGeometry(lashCurve, 14, 0.0023, 6, false);
  const lPos = lashGeo.attributes.position;
  const lNorm = lashGeo.attributes.normal;
  for (let i = 0; i < lPos.count; i++) {
    const x = lPos.getX(i);
    const outerT = smoothstep(-0.018, 0.018, x * side);
    const boost = 0.0006 * outerT;
    lPos.setXYZ(
      i,
      lPos.getX(i) + lNorm.getX(i) * boost,
      lPos.getY(i) + lNorm.getY(i) * boost * 1.25,
      lPos.getZ(i) + lNorm.getZ(i) * boost * 0.5,
    );
  }
  lashGeo.computeVertexNormals();
  const lashParts: THREE.BufferGeometry[] = [lashGeo];

  // Refined outer lash wing: two tapered flicks sweeping up and back past the outer corner.
  const outer = lashPts[segs];
  for (const [len, lift, r] of [[0.0075, 0.0034, 0.0012], [0.0052, 0.0006, 0.0009]] as const) {
    const flick = new THREE.CatmullRomCurve3([
      new THREE.Vector3(outer.x - side * 0.004, outer.y + 0.0004, outer.z + 0.001),
      new THREE.Vector3(outer.x + side * len * 0.45, outer.y + lift * 0.45, outer.z - 0.0012),
      new THREE.Vector3(outer.x + side * len, outer.y + lift, outer.z - 0.003),
    ]);
    const flickGeo = new THREE.TubeGeometry(flick, 6, r, 4, false);
    const fp = flickGeo.attributes.position;
    const fc = new THREE.Vector3();
    for (let i = 0; i < fp.count; i++) {
      const u = Math.min(1, Math.max(0, Math.floor(i / 5) / 6));
      flick.getPoint(u, fc);
      const k = 1 - u * 0.85;
      fp.setXYZ(i, fc.x + (fp.getX(i) - fc.x) * k, fc.y + (fp.getY(i) - fc.y) * k, fc.z + (fp.getZ(i) - fc.z) * k);
    }
    flickGeo.computeVertexNormals();
    lashParts.push(flickGeo);
  }
  // One draw call for the whole lash line.
  const lashMerged = mergeGeometries(lashParts, false) ?? lashGeo;
  if (lashMerged !== lashGeo) for (const g of lashParts) g.dispose();
  const lashMesh = new THREE.Mesh(lashMerged, lashMat);
  lashMesh.castShadow = false;
  lashMesh.receiveShadow = false;
  pivot.add(lashMesh);

  return pivot;
}

function createLowerEyelidGroup(
  side: -1 | 1,
  eyelidSkinMat: THREE.Material,
  lashMat: THREE.Material,
): THREE.Group {
  const pivot = new THREE.Group();
  tagDynamicUnbatched(pivot);

  // Centered directly on +Z (phi = PI/2), wrapping lower rim cleanly over the sclera bottom
  const lidGeo = new THREE.SphereGeometry(0.0214, 16, 8, Math.PI * 0.14, Math.PI * 0.72, Math.PI * 0.62, Math.PI * 0.28);
  lidGeo.scale(1.15, 0.96, 0.87);
  const lidMesh = new THREE.Mesh(lidGeo, eyelidSkinMat);
  lidMesh.castShadow = false;
  lidMesh.receiveShadow = false;
  pivot.add(lidMesh);

  // Delicate thin lower lash accent along the top rim (theta = 0.62*PI) of the lower lid
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    const ux = side * (t * 2 - 1) * 0.72;
    pts.push(new THREE.Vector3(Math.sin(ux) * 0.0238, -0.0076 + Math.abs(ux) * 0.0018, Math.cos(ux) * 0.0186));
  }
  const lashMesh = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 10, 0.0009, 5, false), lashMat);
  lashMesh.castShadow = false;
  lashMesh.receiveShadow = false;
  pivot.add(lashMesh);

  return pivot;
}

function createBrowGeometry(side: -1 | 1): THREE.BufferGeometry {
  // Sculpted tapered curved 3D eyebrow ribbon (thicker near nose bridge, graceful tapered tail)
  const pts = [
    new THREE.Vector3(-side * 0.017, -0.0015, 0.002),
    new THREE.Vector3(-side * 0.004, 0.0028, 0.0028),
    new THREE.Vector3(side * 0.010, 0.0022, -0.0005),
    new THREE.Vector3(side * 0.021, -0.0025, -0.0075),
  ];
  const curve = new THREE.CatmullRomCurve3(pts);
  const geo = new THREE.TubeGeometry(curve, 14, 0.0036, 6, false);
  const pos = geo.attributes.position;
  const c = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    // Bold head near the nose bridge, a sculpted arch and a fine pointed tail.
    const t = smoothstep(-0.018, 0.022, x * side);
    const taper = 1 - t * 0.7;
    curve.getPoint(Math.min(1, Math.max(0, (x * side + 0.017) / 0.038)), c);
    pos.setY(i, c.y + (pos.getY(i) - c.y) * (0.6 + 0.55 * taper));
    pos.setZ(i, c.z + (pos.getZ(i) - c.z) * 0.55);
  }
  geo.computeVertexNormals();
  return geo;
}

function createMouthGroup(
  lipLineMat: THREE.Material,
  mouthInteriorMat: THREE.Material,
  teethMat: THREE.Material,
): {
  root: THREE.Group;
  neutral: THREE.Object3D;
  smile: THREE.Object3D;
  fierce: THREE.Object3D;
  wince: THREE.Object3D;
  grin: THREE.Object3D;
} {
  const root = new THREE.Group();
  // Seated right on the sculpted lip crease outer contour (visible in front, flush in profile!)
  root.position.set(0, -0.002, 0.0784);
  tagDynamicUnbatched(root);

  // Contour helper: a tapered lip line (thin at the corners, fuller through the middle).
  const lipLine = (pts: THREE.Vector3[], radius: number): THREE.BufferGeometry => {
    const curve = new THREE.CatmullRomCurve3(pts);
    const geo = new THREE.TubeGeometry(curve, 16, radius, 5, false);
    const pos = geo.attributes.position;
    const c = new THREE.Vector3();
    const span = Math.abs(pts[pts.length - 1].x - pts[0].x) || 1;
    for (let i = 0; i < pos.count; i++) {
      const u = (pos.getX(i) - pts[0].x) / span;
      curve.getPoint(Math.min(1, Math.max(0, u)), c);
      const k = 0.35 + 0.65 * Math.sin(Math.min(1, Math.max(0, u)) * Math.PI);
      pos.setXYZ(i, c.x + (pos.getX(i) - c.x) * k, c.y + (pos.getY(i) - c.y) * k, c.z + (pos.getZ(i) - c.z) * k);
    }
    geo.computeVertexNormals();
    return geo;
  };
  // Merge every line of one expression into a single mesh (one draw call).
  const lines = (geos: THREE.BufferGeometry[]): THREE.Mesh => {
    const merged = mergeGeometries(geos, false) ?? geos[0];
    if (merged !== geos[0]) for (const g of geos) g.dispose();
    return new THREE.Mesh(merged, lipLineMat);
  };

  // 1. Neutral / Determined: calm, set closed mouth with a faint asymmetric tension + lower-lip shade.
  const neutral = new THREE.Group();
  const neutralLines: THREE.BufferGeometry[] = [];
  neutralLines.push(lipLine([
    new THREE.Vector3(-0.0122, 0.0004, -0.0046),
    new THREE.Vector3(-0.0048, -0.0002, -0.0006),
    new THREE.Vector3(0.0012, 0.0001, 0.0),
    new THREE.Vector3(0.0062, -0.0003, -0.0008),
    new THREE.Vector3(0.0118, -0.0001, -0.0046),
  ], 0.0011));
  neutralLines.push(lipLine([
    new THREE.Vector3(-0.004, -0.0062, -0.0006),
    new THREE.Vector3(0.0, -0.0068, -0.0002),
    new THREE.Vector3(0.0042, -0.0062, -0.0006),
  ], 0.0005));
  neutral.add(lines(neutralLines));
  root.add(neutral);

  // 2. Cheerful: a quiet, confident half-smile (one corner lifts a touch more), never a cartoon U.
  const smile = new THREE.Group();
  const smileLines: THREE.BufferGeometry[] = [];
  smileLines.push(lipLine([
    new THREE.Vector3(-0.0128, 0.0022, -0.0048),
    new THREE.Vector3(-0.0055, -0.0004, -0.0006),
    new THREE.Vector3(0.0, -0.0007, 0.0),
    new THREE.Vector3(0.0055, -0.0004, -0.0006),
    new THREE.Vector3(0.0126, 0.0014, -0.0048),
  ], 0.00105));
  smileLines.push(lipLine([
    new THREE.Vector3(-0.0038, -0.0066, -0.0006),
    new THREE.Vector3(0.0, -0.0072, -0.0002),
    new THREE.Vector3(0.0038, -0.0066, -0.0006),
  ], 0.0005));
  smile.add(lines(smileLines));
  root.add(smile);

  // 3. Battle Grit / Fierce: open heroic shout with recessed mouth cavity + crisp upper teeth bar
  const fierce = new THREE.Group();
  const cavityGeo = new THREE.SphereGeometry(0.012, 12, 10);
  cavityGeo.scale(1.15, 0.68, 0.35);
  const cavity = new THREE.Mesh(cavityGeo, mouthInteriorMat);
  cavity.position.set(0, -0.001, -0.002);
  fierce.add(cavity);

  const teethGeo = new THREE.BoxGeometry(0.018, 0.0038, 0.004);
  const teeth = new THREE.Mesh(teethGeo, teethMat);
  teeth.position.set(0, 0.0035, 0.0005);
  fierce.add(teeth);

  const gritRingPts = [
    new THREE.Vector3(-0.014, 0.001, -0.0028),
    new THREE.Vector3(0, 0.0065, 0.0018),
    new THREE.Vector3(0.014, 0.001, -0.0028),
    new THREE.Vector3(0, -0.0082, 0.0008),
  ];
  const gritLip = new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3(gritRingPts, true), 18, 0.0011, 5, true),
    lipLineMat,
  );
  fierce.add(gritLip);
  root.add(fierce);

  // 4. Hurt / Wince: tense inverted-arc grimace
  const wince = new THREE.Group();
  const winceCavity = new THREE.Mesh(cavityGeo.clone(), mouthInteriorMat);
  winceCavity.scale.set(0.95, 0.72, 0.9);
  winceCavity.position.set(0, -0.002, -0.0022);
  wince.add(winceCavity);
  const wincePts = [
    new THREE.Vector3(-0.0135, -0.0045, -0.0035),
    new THREE.Vector3(-0.004, 0.002, 0.001),
    new THREE.Vector3(0.004, 0.002, 0.001),
    new THREE.Vector3(0.0135, -0.0045, -0.0035),
  ];
  const winceLip = new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3(wincePts), 12, 0.0012, 5, false),
    lipLineMat,
  );
  wince.add(winceLip);
  root.add(wince);

  // 5. Triumphant: an open, bright victory grin with the upper teeth showing.
  const grin = new THREE.Group();
  const grinLines: THREE.BufferGeometry[] = [];
  const grinCavityGeo = new THREE.SphereGeometry(0.0115, 12, 8, 0, Math.PI * 2, Math.PI * 0.5, Math.PI * 0.5);
  grinCavityGeo.scale(1.2, 0.62, 0.32);
  const grinCavity = new THREE.Mesh(grinCavityGeo, mouthInteriorMat);
  grinCavity.position.set(0, 0.0012, -0.0024);
  grin.add(grinCavity);
  const grinTeeth = new THREE.Mesh(new THREE.BoxGeometry(0.0165, 0.0026, 0.003), teethMat);
  grinTeeth.position.set(0, -0.0002, 0.0002);
  grin.add(grinTeeth);
  grinLines.push(lipLine([
    new THREE.Vector3(-0.0142, 0.0034, -0.0052),
    new THREE.Vector3(-0.0062, 0.0012, -0.0004),
    new THREE.Vector3(0.0, 0.0010, 0.0006),
    new THREE.Vector3(0.0062, 0.0012, -0.0004),
    new THREE.Vector3(0.0142, 0.0034, -0.0052),
  ], 0.001));
  grinLines.push(lipLine([
    new THREE.Vector3(-0.0115, 0.0024, -0.0042),
    new THREE.Vector3(-0.005, -0.0058, -0.0008),
    new THREE.Vector3(0.0, -0.0068, 0.0),
    new THREE.Vector3(0.005, -0.0058, -0.0008),
    new THREE.Vector3(0.0115, 0.0024, -0.0042),
  ], 0.00085));
  grin.add(lines(grinLines));
  root.add(grin);

  return { root, neutral, smile, fierce, wince, grin };
}

/**
 * Builds Aelion's sculpted BotW Link Head, continuous skinned Neck, real 3D Eyes/Eyelids/Brows/Mouth,
 * and sculpted pointed Hylian Ears with cobalt stud earrings.
 */
export function buildHeroHeadAndFace(
  spineUpper: THREE.Group,
  neck: THREE.Group,
  head: THREE.Group,
  mats: HeroFaceMaterials,
  gameplay = false,
): HeroHeadBuildResult {
  // 1. Continuous smooth-skinned Neck bridging spineUpper -> neck -> head (ZERO neck gap!)
  const neckGeo = createSculptedNeckGeometry();
  assignSmoothSkinWeights(neckGeo, [spineUpper, neck, head], (_x, y, _z, idx, w) => {
    const tBase = smoothstep(-0.042, 0.012, y);
    const tTop = smoothstep(0.068, 0.112, y);
    idx[0] = 0; // spineUpper
    idx[1] = 1; // neck
    idx[2] = 2; // head
    w[0] = 1 - tBase;
    w[1] = tBase * (1 - tTop);
    w[2] = tTop;
  });
  const neckMesh = new THREE.Mesh(neckGeo, mats.skinMat);
  neckMesh.castShadow = true;
  neckMesh.receiveShadow = false;
  tagOutline(neckMesh, mats.outlineFaceMat);
  neck.add(neckMesh);

  // 2. Sculpted Anatomical Head Shell
  const headGeo = createSculptedHeadGeometry();
  const headMesh = new THREE.Mesh(headGeo, mats.faceSkinMat);
  headMesh.castShadow = true;
  headMesh.receiveShadow = false; // clean BotW face cel lighting without acne
  tagOutline(headMesh, mats.outlineFaceMat);
  head.add(headMesh);

  // 3. Real 3D Eyes with Depth (Recessed Orbital Socket, Bright White Sclera + Curved Cerulean Iris Cap, Blinking Lids)
  const scleraGeo = createScleraGeometry(gameplay);
  const irisGeo = createIrisCorneaGeometry();

  const buildEye = (side: -1 | 1) => {
    const socket = new THREE.Group();
    socket.name = side > 0 ? 'EyeSocketL' : 'EyeSocketR';
    // Seated cleanly inside the sculpted orbital recess, angled slightly outward along skull curvature
    socket.position.set(side * 0.0365, 0.058, 0.0688);
    socket.rotation.y = side * 0.18;
    tagDynamicUnbatched(socket);
    head.add(socket);

    const eyePivot = new THREE.Group();
    tagDynamicUnbatched(eyePivot);
    const sclera = new THREE.Mesh(scleraGeo, mats.scleraMat);
    sclera.castShadow = false;
    sclera.receiveShadow = false;
    eyePivot.add(sclera);

    const iris = new THREE.Mesh(irisGeo, mats.irisMat);
    iris.castShadow = false;
    iris.receiveShadow = false;
    eyePivot.add(iris);
    socket.add(eyePivot);

    const upperLid = createUpperEyelidGroup(side, mats.eyelidSkinMat, mats.lashMat);
    socket.add(upperLid);

    const lowerLid = createLowerEyelidGroup(side, mats.eyelidSkinMat, mats.lashMat);
    socket.add(lowerLid);

    return { eyePivot, upperLid, lowerLid };
  };

  const eyeL = buildEye(1);
  const eyeR = buildEye(-1);

  // Wince "> <" 3D squint chevrons (visible only during hurt recoil)
  const winceSquintGroup = new THREE.Group();
  tagDynamicUnbatched(winceSquintGroup);
  for (const side of [-1, 1] as const) {
    const pts = [
      new THREE.Vector3(side * 0.048, 0.066, 0.088),
      new THREE.Vector3(side * 0.026, 0.058, 0.094),
      new THREE.Vector3(side * 0.047, 0.050, 0.088),
    ];
    const chevron = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 8, 0.0022, 5, false),
      mats.lashMat,
    );
    winceSquintGroup.add(chevron);
  }
  winceSquintGroup.visible = false;
  head.add(winceSquintGroup);

  // 4. Sculpted 3D Eyebrows
  const browL = new THREE.Group();
  tagDynamicUnbatched(browL);
  browL.add(new THREE.Mesh(createBrowGeometry(1), mats.browMat));
  head.add(browL);

  const browR = new THREE.Group();
  tagDynamicUnbatched(browR);
  browR.add(new THREE.Mesh(createBrowGeometry(-1), mats.browMat));
  head.add(browR);

  // 5. Sculpted 3D Expression Mouths
  const mouth = createMouthGroup(mats.lipLineMat, mats.mouthInteriorMat, mats.teethMat);
  head.add(mouth.root);

  // 6. Sculpted Pointed Hylian Ears + Cobalt Earrings
  const makeEar = (side: -1 | 1): THREE.Group => {
    const earGroup = new THREE.Group();
    earGroup.name = side > 0 ? 'EarL' : 'EarR';
    earGroup.position.set(side * 0.082, 0.052, -0.008);
    head.add(earGroup);

    const earGeo = createPointedHylianEarGeometry(side);
    const earMesh = new THREE.Mesh(earGeo, mats.skinMat);
    earMesh.castShadow = false;
    earMesh.receiveShadow = false;
    tagOutline(earMesh, mats.outlineFaceMat);
    earGroup.add(earMesh);

    // Iconic cobalt-blue BotW/TotK stud earring on the earlobe
    const earring = new THREE.Mesh(new THREE.SphereGeometry(0.0075, 10, 8), mats.earringMat);
    earring.position.set(side * 0.010, -0.017, 0.002);
    earring.scale.set(0.75, 1.15, 0.85);
    earGroup.add(earring);

    return earGroup;
  };

  const earL = makeEar(1);
  const earR = makeEar(-1);

  const faceController = new HeroFaceController(
    eyeL.eyePivot,
    eyeR.eyePivot,
    eyeL.upperLid,
    eyeR.upperLid,
    eyeL.lowerLid,
    eyeR.lowerLid,
    browL,
    browR,
    mouth.neutral,
    mouth.smile,
    mouth.fierce,
    mouth.wince,
    winceSquintGroup,
    mouth.grin,
  );

  return { earL, earR, faceController };
}
