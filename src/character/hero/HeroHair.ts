import * as THREE from 'three';
import {
  assignSmoothSkinWeights,
  buildLoftedMeshGeometry,
  buildVolumetricClumpGeometry,
  paintVertexColors,
  smoothstep,
  tagOutline,
  type LoftRing,
} from './HeroSculptUtils';

export interface HeroHairMaterials {
  hairMat: THREE.MeshToonMaterial;
  hairDarkMat: THREE.MeshToonMaterial;
  hairTieMat: THREE.MeshToonMaterial;
  outlineHairMat: THREE.Material;
}

export interface HeroHairBuildResult {
  hairGroup: THREE.Group;
  ahoge: THREE.Group;
  ponytail: THREE.Group[];
}

/**
 * Sculpts an organic, contoured hair cranium shell with subtle combed flow ridges
 * that hugs Link's skull cleanly above the brows and ears, tapering down into the nape
 * ponytail tie — eliminating bald gaps between locks while avoiding a flat balloon cap.
 */
function createHairCraniumShell(): THREE.BufferGeometry {
  const radSegs = 36;
  const hSegs = 20;
  const rings: LoftRing[] = [];

  for (let r = 0; r <= hSegs; r++) {
    const v = r / hSegs; // 0 = nape/hairline base, 1 = crown apex
    const pts: THREE.Vector3[] = [];
    for (let s = 0; s < radSegs; s++) {
      // theta = 0 is +Z (front forehead hairline), +PI/2 is +X (left temple), PI is -Z (back nape)
      const theta = (s / radSegs) * Math.PI * 2;
      const st = Math.sin(theta);
      const ct = Math.cos(theta);

      // Front hairline sits neatly hidden high behind the sweeping bangs (y = 0.145),
      // drops low behind the ears and around the back nape (y = -0.026) for lush side-profile coverage!
      const frontHigh = smoothstep(0.35, 0.85, ct);
      const backWeight = smoothstep(0.10, -0.75, ct);
      const earArch = Math.exp(-Math.pow((Math.abs(st) - 0.94) / 0.25, 2)) * (1 - backWeight);
      const yBottom = THREE.MathUtils.lerp(0.118, -0.026, backWeight) + frontHigh * 0.032 - earArch * 0.022;
      const yTop = 0.206;
      const y = THREE.MathUtils.lerp(yBottom, yTop, v);

      // Skull envelope radius slightly proud of head shell (+0.011m) with soft volumetric fullness
      const yn = THREE.MathUtils.clamp((y - 0.072) / 0.138, -0.96, 0.995);
      const dome = Math.sqrt(Math.max(0.0004, 1 - yn * yn));
      const thickness = 0.011 + 0.007 * Math.sin(v * Math.PI * 0.85);
      // Subtle sculpted directional hair grooves sweeping back from the crown part
      const groove = Math.sin(theta * 14 + v * 2.2) * 0.0022 * Math.sin(v * Math.PI);

      const rx = (0.092 + thickness + groove) * dome;
      const rzFront = (0.095 + thickness * 0.85 + groove) * dome;
      const rzBack = (0.108 + thickness * 1.15 + groove) * dome;

      const x = st * rx;
      let z = ct * (ct > 0 ? rzFront : rzBack);
      // Gather smoothly toward nape tie at lower back
      if (ct < -0.35 && v < 0.35) {
        const gather = (1 - v / 0.35) * smoothstep(-0.35, -0.85, ct);
        z -= gather * 0.008;
      }
      pts.push(new THREE.Vector3(x, y, z));
    }
    rings.push({ points: pts, v });
  }

  const geo = buildLoftedMeshGeometry(rings, false, true);
  paintVertexColors(geo, (_x, y, _z, _u, v, out) => {
    // Rich honey-amber root & nape shading brightening toward sunlit crown highlight
    // Deeper warm-ochre at the hairline and nape, lifting to a sunlit crown.
    const lift = smoothstep(0.02, 0.19, y) * 0.22 + v * 0.12;
    out.setRGB(0.74 + lift * 0.95, 0.64 + lift * 1.1, 0.52 + lift * 1.2);
  });
  return geo;
}

/**
 * Builds Link's BotW/TotK volumetric clumped golden-wheat hair matching the approved
 * turnaround & face sheet:
 * - Sculpted organic hair cranium base
 * - Off-center parted sweeping layered bangs grazing right above the brows
 * - Two long tapered cheek-framing side locks draping cleanly in front of the pointed ears
 * - Thick swept side & back crown locks converging into the nape ponytail tie
 * - Subtle natural crown tuft (`ahoge`)
 * - Smooth-skinned 5-clump volumetric low-mid ponytail driven by `ponytail[0..2]`
 */
export function buildHeroHair(head: THREE.Group, mats: HeroHairMaterials): HeroHairBuildResult {
  const hairGroup = new THREE.Group();
  hairGroup.name = 'HairGroup';
  head.add(hairGroup);

  const addLock = (
    parent: THREE.Object3D,
    pts: Array<[number, number, number]>,
    width: number,
    thickness: number,
    outward: [number, number, number],
    opts?: {
      dark?: boolean;
      ridge?: number;
      twist?: number;
      outline?: boolean;
      segments?: number;
      strands?: number;
    },
  ): THREE.Mesh => {
    const dark = opts?.dark ?? false;
    const geo = buildVolumetricClumpGeometry({
      points: pts.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
      // Finer, flatter locks than a sausage clump: BotW hair reads as sculpted tapered ribbons.
      width: width * 0.94,
      thickness: thickness * 0.74,
      segments: opts?.segments ?? 14,
      radialSegments: 8,
      outwardHint: new THREE.Vector3(...outward),
      ridgeSharpness: opts?.ridge ?? 0.74,
      twist: opts?.twist ?? 0,
      // Full root that holds its width through the middle, then a long crisp pointed tip.
      // Finer tapered points: the last third narrows into a needle-sharp anime strand tip.
      widthProfile: (t) => (0.8 + 0.2 * smoothstep(0, 0.2, t)) * Math.pow(Math.max(0.001, 1 - Math.pow(t, 1.75)), 1.3),
      thicknessProfile: (t) => (0.82 + 0.18 * smoothstep(0, 0.15, t)) * Math.pow(Math.max(0.001, 1 - Math.pow(t, 1.5)), 0.9),
      // Golden-ochre roots, honey-gold mids and cream-gold sunlit tips (golden blond, not orange).
      rootColor: dark ? '#86621F' : '#A07628',
      midColor: dark ? '#D2AE68' : '#EDCE8E',
      tipColor: dark ? '#F0D394' : '#FBEBC2',
      strands: opts?.strands ?? 1.4,
    });
    const mesh = new THREE.Mesh(geo, dark ? mats.hairDarkMat : mats.hairMat);
    mesh.castShadow = true;
    mesh.receiveShadow = false;
    if (opts?.outline !== false) {
      tagOutline(mesh, mats.outlineHairMat);
    }
    parent.add(mesh);
    return mesh;
  };

  // 1. Sculpted Hair Cranium Volume
  const capMesh = new THREE.Mesh(createHairCraniumShell(), mats.hairMat);
  capMesh.castShadow = true;
  capMesh.receiveShadow = false;
  tagOutline(capMesh, mats.outlineHairMat);
  hairGroup.add(capMesh);

  // 2. Parted Sweeping Layered Bangs (off-center part at x = +0.016, matching Face Sheet & Shot 2!)
  // Hero center-right sweeping main lock (curves gently across forehead right above brow!)
  addLock(
    hairGroup,
    [
      [0.018, 0.200, 0.030],
      [0.008, 0.180, 0.086],
      [-0.006, 0.136, 0.107],
      [-0.018, 0.096, 0.103],
      [-0.025, 0.076, 0.095],
    ],
    0.064,
    0.034,
    [0.0, 0.2, 1.0],
    { twist: -0.12, outline: false },
  );

  // Hero center-left split bang sweeping gently over left brow
  addLock(
    hairGroup,
    [
      [0.016, 0.200, 0.032],
      [0.036, 0.178, 0.086],
      [0.052, 0.134, 0.101],
      [0.062, 0.094, 0.093],
      [0.068, 0.074, 0.084],
    ],
    0.058,
    0.030,
    [0.2, 0.2, 1.0],
    { twist: 0.12, outline: false },
  );

  // Mid-forehead central feather lock filling the part cleanly
  addLock(
    hairGroup,
    [
      [0.014, 0.196, 0.044],
      [0.018, 0.168, 0.093],
      [0.016, 0.130, 0.105],
      [0.012, 0.096, 0.099],
    ],
    0.044,
    0.026,
    [0.0, 0.15, 1.0],
    { dark: true, outline: false },
  );

  // Right-side wide sweeping bang (framing right brow & outer forehead)
  addLock(
    hairGroup,
    [
      [-0.015, 0.198, 0.028],
      [-0.046, 0.176, 0.080],
      [-0.070, 0.132, 0.093],
      [-0.082, 0.090, 0.083],
      [-0.088, 0.066, 0.074],
    ],
    0.064,
    0.032,
    [-0.45, 0.2, 0.9],
    { twist: -0.18 },
  );

  // Left-side wide sweeping bang (framing left brow & temple)
  addLock(
    hairGroup,
    [
      [0.035, 0.196, 0.026],
      [0.066, 0.172, 0.074],
      [0.086, 0.128, 0.085],
      [0.092, 0.088, 0.075],
      [0.094, 0.064, 0.066],
    ],
    0.060,
    0.030,
    [0.5, 0.2, 0.85],
    { twist: 0.18 },
  );

  // Upper overlapping crown fringe layer (roots tucked cleanly inside crown shell!)
  addLock(
    hairGroup,
    [
      [-0.008, 0.196, 0.005],
      [-0.028, 0.188, 0.068],
      [-0.048, 0.150, 0.100],
      [-0.060, 0.106, 0.096],
    ],
    0.048,
    0.025,
    [-0.25, 0.35, 0.9],
    { outline: false },
  );
  addLock(
    hairGroup,
    [
      [0.022, 0.196, 0.008],
      [0.050, 0.185, 0.066],
      [0.072, 0.146, 0.093],
      [0.082, 0.102, 0.085],
    ],
    0.046,
    0.024,
    [0.35, 0.35, 0.85],
    { outline: false },
  );

  // Fine pointed wisps layered between the main bangs (varied lengths break the comb-like rhythm).
  const wisps: Array<{ pts: Array<[number, number, number]>; w: number; out: [number, number, number]; dark?: boolean }> = [
    { pts: [[0.0, 0.198, 0.04], [-0.012, 0.172, 0.094], [-0.03, 0.128, 0.108], [-0.042, 0.092, 0.104], [-0.046, 0.07, 0.099]], w: 0.03, out: [-0.1, 0.2, 1] },
    { pts: [[0.03, 0.198, 0.04], [0.046, 0.17, 0.092], [0.06, 0.126, 0.101], [0.074, 0.098, 0.091]], w: 0.026, out: [0.3, 0.2, 0.95] },
    { pts: [[-0.03, 0.196, 0.03], [-0.06, 0.168, 0.082], [-0.078, 0.124, 0.09], [-0.09, 0.09, 0.081], [-0.094, 0.06, 0.072]], w: 0.028, out: [-0.55, 0.2, 0.85] },
    { pts: [[0.008, 0.19, 0.06], [0.004, 0.158, 0.1], [0.0, 0.118, 0.11], [-0.006, 0.088, 0.106]], w: 0.022, out: [0, 0.15, 1], dark: true },
  ];
  for (const wsp of wisps) {
    addLock(hairGroup, wsp.pts, wsp.w, 0.016, wsp.out, { dark: wsp.dark, outline: false, segments: 12 });
  }

  // Delicate tapered strand wisps that break the fringe edge and feather the temples
  // (hand-crafted close-up detail; same materials, so they batch into the existing draws).
  const fineWisps: Array<{ pts: Array<[number, number, number]>; w: number; out: [number, number, number]; dark?: boolean }> = [
    { pts: [[0.004, 0.17, 0.088], [-0.014, 0.13, 0.11], [-0.03, 0.094, 0.107], [-0.036, 0.066, 0.1]], w: 0.012, out: [-0.1, 0.1, 1] },
    { pts: [[0.03, 0.17, 0.086], [0.04, 0.13, 0.104], [0.05, 0.096, 0.1], [0.056, 0.07, 0.094]], w: 0.011, out: [0.2, 0.1, 1] },
    { pts: [[-0.05, 0.168, 0.078], [-0.064, 0.126, 0.096], [-0.07, 0.09, 0.094], [-0.072, 0.06, 0.088]], w: 0.011, out: [-0.4, 0.1, 0.9], dark: true },
    { pts: [[0.022, 0.18, 0.08], [0.02, 0.14, 0.106], [0.018, 0.106, 0.108], [0.02, 0.078, 0.104]], w: 0.01, out: [0, 0.1, 1] },
    { pts: [[0.07, 0.165, 0.06], [0.084, 0.126, 0.08], [0.09, 0.09, 0.08], [0.094, 0.052, 0.074], [0.092, 0.026, 0.07]], w: 0.011, out: [0.75, 0.05, 0.6] },
    { pts: [[-0.07, 0.165, 0.058], [-0.086, 0.124, 0.078], [-0.092, 0.086, 0.078], [-0.094, 0.05, 0.072], [-0.09, 0.022, 0.068]], w: 0.011, out: [-0.75, 0.05, 0.6] },
    { pts: [[0.05, 0.186, 0.05], [0.07, 0.15, 0.084], [0.082, 0.116, 0.088], [0.088, 0.088, 0.082]], w: 0.01, out: [0.45, 0.2, 0.85], dark: true },
    { pts: [[-0.03, 0.186, 0.06], [-0.048, 0.146, 0.094], [-0.058, 0.11, 0.098], [-0.064, 0.08, 0.094]], w: 0.01, out: [-0.3, 0.2, 0.95] },
  ];
  for (const wsp of fineWisps) {
    addLock(hairGroup, wsp.pts, wsp.w, 0.009, wsp.out, { dark: wsp.dark, outline: false, segments: 10, strands: 0 });
  }

  // Tucked dark under-bang accents for crisp forehead shadow depth
  addLock(
    hairGroup,
    [
      [-0.032, 0.165, 0.078],
      [-0.046, 0.120, 0.094],
      [-0.054, 0.084, 0.090],
    ],
    0.032,
    0.020,
    [-0.2, 0.1, 0.95],
    { dark: true, outline: false, segments: 8 },
  );
  addLock(
    hairGroup,
    [
      [0.042, 0.165, 0.076],
      [0.056, 0.120, 0.089],
      [0.062, 0.086, 0.084],
    ],
    0.030,
    0.019,
    [0.25, 0.1, 0.95],
    { dark: true, outline: false, segments: 8 },
  );

  // 3. Iconic Long Tapered Cheek-Framing Side Locks (in front of pointed ears, curving past jaw!)
  for (const side of [-1, 1] as const) {
    // Primary thick framing sideburn lock
    addLock(
      hairGroup,
      [
        [side * 0.064, 0.175, 0.035],
        [side * 0.094, 0.13, 0.056],
        [side * 0.097, 0.062, 0.058],
        [side * 0.088, -0.004, 0.054],
        [side * 0.074, -0.052, 0.05],
        [side * 0.066, -0.082, 0.056],
      ],
      0.04,
      0.024,
      [side * 0.85, 0.0, 0.55],
      { twist: side * 0.22, segments: 14 },
    );

    // Soft temple wisp curling forward along the cheekbone.
    addLock(
      hairGroup,
      [
        [side * 0.07, 0.16, 0.05],
        [side * 0.09, 0.118, 0.07],
        [side * 0.09, 0.074, 0.075],
        [side * 0.082, 0.036, 0.074],
      ],
      0.022,
      0.014,
      [side * 0.7, 0.05, 0.7],
      { segments: 10, outline: false },
    );

    // Secondary shorter overlapping side-lock tucked slightly behind/below primary
    addLock(
      hairGroup,
      [
        [side * 0.078, 0.155, 0.015],
        [side * 0.100, 0.098, 0.028],
        [side * 0.095, 0.030, 0.026],
        [side * 0.082, -0.035, 0.020],
        [side * 0.074, -0.065, 0.012],
      ],
      0.034,
      0.022,
      [side * 0.95, 0.0, 0.3],
      { dark: true, segments: 12 },
    );
  }

  // 3b. Delicate tapered flyaway strands that break the outer silhouette at the temples, cheeks
  // and crown (close-up detail; same hair materials, so they batch into the existing draws).
  for (const side of [-1, 1] as const) {
    // Temple flyaway arcing out past the side lock.
    addLock(
      hairGroup,
      [
        [side * 0.08, 0.158, 0.04],
        [side * 0.104, 0.122, 0.05],
        [side * 0.118, 0.082, 0.046],
        [side * 0.12, 0.05, 0.038],
      ],
      0.013,
      0.007,
      [side * 0.85, 0.1, 0.5],
      { outline: false, segments: 10, strands: 0 },
    );
    // Fine cheek wisp curling in along the jaw in front of the side lock.
    addLock(
      hairGroup,
      [
        [side * 0.086, 0.1, 0.066],
        [side * 0.096, 0.05, 0.072],
        [side * 0.09, 0.0, 0.07],
        [side * 0.08, -0.034, 0.072],
      ],
      0.011,
      0.006,
      [side * 0.6, 0.0, 0.8],
      { dark: true, outline: false, segments: 10, strands: 0 },
    );
    // Crown flyaway lifting off the swept side layer.
    addLock(
      hairGroup,
      [
        [side * 0.046, 0.196, -0.012],
        [side * 0.07, 0.204, -0.03],
        [side * 0.09, 0.19, -0.048],
        [side * 0.104, 0.158, -0.058],
      ],
      0.012,
      0.007,
      [side * 0.5, 0.8, -0.3],
      { outline: false, segments: 10, strands: 0 },
    );
  }

  // 4. Swept Side & Back Crown Clumps (roots tucked cleanly into crown, sweeping smoothly to nape tie!)
  for (const side of [-1, 1] as const) {
    // Upper temple-to-back swept wave over ear
    addLock(
      hairGroup,
      [
        [side * 0.046, 0.188, -0.005],
        [side * 0.096, 0.150, -0.014],
        [side * 0.102, 0.096, -0.044],
        [side * 0.076, 0.042, -0.084],
        [side * 0.026, 0.016, -0.108],
      ],
      0.060,
      0.030,
      [side * 0.8, 0.3, -0.5],
      { segments: 14 },
    );

    // Mid-crown sweeping layer
    addLock(
      hairGroup,
      [
        [side * 0.028, 0.194, -0.035],
        [side * 0.080, 0.164, -0.068],
        [side * 0.080, 0.102, -0.098],
        [side * 0.048, 0.040, -0.112],
        [side * 0.016, 0.012, -0.110],
      ],
      0.064,
      0.032,
      [side * 0.55, 0.25, -0.8],
      { segments: 14 },
    );

    // Lower nape-sweep lock tucking beneath ear into ponytail root
    addLock(
      hairGroup,
      [
        [side * 0.080, 0.062, -0.046],
        [side * 0.070, 0.022, -0.082],
        [side * 0.042, 0.000, -0.104],
        [side * 0.015, 0.004, -0.110],
      ],
      0.046,
      0.024,
      [side * 0.65, -0.1, -0.75],
      { dark: true, segments: 10 },
    );

    // Soft side-flare silhouette tuft behind upper ear (matches Turnaround FRONT & BACK silhouette!)
    addLock(
      hairGroup,
      [
        [side * 0.080, 0.154, -0.028],
        [side * 0.108, 0.122, -0.038],
        [side * 0.110, 0.082, -0.048],
      ],
      0.038,
      0.022,
      [side * 0.95, 0.15, -0.25],
      { segments: 8 },
    );
  }

  // Center-back crown volume lock converging directly into the ponytail tie
  addLock(
    hairGroup,
    [
      [0.0, 0.194, -0.042],
      [0.0, 0.170, -0.095],
      [0.0, 0.110, -0.120],
      [0.0, 0.048, -0.118],
      [0.0, 0.012, -0.112],
    ],
    0.076,
    0.036,
    [0.0, 0.25, -0.96],
    { segments: 14 },
  );

  // 5. Subtle Natural Crown Cowlick / Ahoge (matching Face Sheet top kick — NOT a cartoon antenna!)
  const ahoge = new THREE.Group();
  ahoge.name = 'Ahoge';
  ahoge.position.set(-0.010, 0.202, 0.005);
  hairGroup.add(ahoge);

  addLock(
    ahoge,
    [
      [0.0, -0.004, 0.0],
      [-0.018, 0.016, -0.008],
      [-0.042, 0.022, -0.016],
      [-0.056, 0.012, -0.022],
    ],
    0.028,
    0.018,
    [0.0, 1.0, 0.1],
    { segments: 8, ridge: 0.7 },
  );

  // 6. Low-Mid Tied Volumetric Ponytail (dark band + 5 smooth-skinned flared tapered locks!)
  const ponyTie = new THREE.Mesh(new THREE.TorusGeometry(0.024, 0.0085, 10, 18), mats.hairTieMat);
  ponyTie.position.set(0, 0.012, -0.112);
  ponyTie.rotation.set(Math.PI * 0.34, 0, 0);
  ponyTie.scale.set(1.08, 1.0, 0.92);
  tagOutline(ponyTie, mats.outlineHairMat);
  hairGroup.add(ponyTie);

  // 3-segment bone chain for AelionAnimator ponytail spring physics
  const ponytail: THREE.Group[] = [];
  let ponyParent: THREE.Object3D = hairGroup;
  const segOffsets: Array<[number, number, number]> = [
    [0, 0.012, -0.114],
    [0, -0.06, -0.028],
    [0, -0.066, -0.026],
  ];
  for (let i = 0; i < 3; i++) {
    const seg = new THREE.Group();
    seg.name = `Ponytail${i}`;
    seg.position.set(...segOffsets[i]);
    ponyParent.add(seg);
    ponytail.push(seg);
    ponyParent = seg;
  }

  // Build 5 layered tapered ponytail clumps in ponytail[0] local space,
  // smoothly skinned across ponytail[0] -> ponytail[1] -> ponytail[2]!
  const addSkinnedPonyLock = (
    pts: Array<[number, number, number]>,
    width: number,
    thickness: number,
    outward: [number, number, number],
    dark = false,
  ): void => {
    const geo = buildVolumetricClumpGeometry({
      points: pts.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
      width,
      thickness,
      segments: 14,
      radialSegments: 8,
      outwardHint: new THREE.Vector3(...outward),
      ridgeSharpness: 0.65,
      // Narrow pinch right at tie (t=0), lush flare at t=0.25..0.5, crisp tapered tips at t=1!
      widthProfile: (t) => (0.48 + 0.68 * Math.sin(Math.min(1, t * 1.45) * Math.PI * 0.65)) * Math.pow(Math.max(0.001, 1 - Math.pow(t, 1.5)), 0.72),
      thicknessProfile: (t) => (0.55 + 0.55 * Math.sin(Math.min(1, t * 1.4) * Math.PI * 0.65)) * Math.pow(Math.max(0.001, 1 - Math.pow(t, 1.4)), 0.78),
      rootColor: dark ? '#8A6222' : '#A2782C',
      midColor: dark ? '#D4B270' : '#EFD296',
      tipColor: dark ? '#F0D394' : '#FCEDC8',
      strands: 1,
    });

    assignSmoothSkinWeights(geo, ponytail, (_x, y, _z, idx, w) => {
      // y runs from 0 at tie down to ~-0.19 at tips
      const u = THREE.MathUtils.clamp(-y / 0.18, 0, 1);
      const w01 = smoothstep(0.18, 0.52, u);
      const w12 = smoothstep(0.55, 0.90, u);
      idx[0] = 0;
      idx[1] = 1;
      idx[2] = 2;
      w[0] = 1 - w01;
      w[1] = w01 * (1 - w12);
      w[2] = w12;
    });

    const mesh = new THREE.Mesh(geo, dark ? mats.hairDarkMat : mats.hairMat);
    mesh.castShadow = true;
    mesh.receiveShadow = false;
    tagOutline(mesh, mats.outlineHairMat);
    ponytail[0].add(mesh);
  };

  // Central main ponytail plume
  addSkinnedPonyLock(
    [
      [0.0, 0.0, 0.0],
      [0.0, -0.04, -0.026],
      [0.002, -0.105, -0.054],
      [0.006, -0.188, -0.07],
    ],
    0.054,
    0.032,
    [0, 0.35, -0.94],
  );
  // Long windswept outer strands that split from the plume.
  for (const side of [-1, 1] as const) {
    addSkinnedPonyLock(
      [
        [side * 0.004, 0.0, -0.004],
        [side * 0.018, -0.05, -0.034],
        [side * 0.03, -0.118, -0.06],
        [side * 0.026, -0.196, -0.07],
      ],
      0.03,
      0.02,
      [side * 0.3, 0.3, -0.9],
    );
  }
  // Left & Right upper flared locks
  for (const side of [-1, 1] as const) {
    addSkinnedPonyLock(
      [
        [side * 0.006, 0.0, -0.002],
        [side * 0.026, -0.034, -0.022],
        [side * 0.044, -0.086, -0.044],
        [side * 0.052, -0.136, -0.056],
      ],
      0.042,
      0.026,
      [side * 0.45, 0.3, -0.84],
    );
    // Lower darker under-clumps for depth
    addSkinnedPonyLock(
      [
        [side * 0.005, -0.004, 0.002],
        [side * 0.018, -0.046, -0.014],
        [side * 0.028, -0.104, -0.030],
        [side * 0.030, -0.148, -0.042],
      ],
      0.036,
      0.024,
      [side * 0.35, -0.1, -0.92],
      true,
    );
  }

  return { hairGroup, ahoge, ponytail };
}
