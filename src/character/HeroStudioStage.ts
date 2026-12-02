import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createBotwToonMaterial } from '../utils/toonMaterial';
import { createSeededRandom } from '../utils/random';

/**
 * Backlit atmospheric Hyrule studio for the Hero Showcase (`?showcase=hero`) only.
 *
 * Everything here lives in the showcase scene, so gameplay draw calls are untouched:
 * - painterly sky dome: azure zenith, cyan-gold aerial mist, golden sun glare, angular god rays and
 *   three layers of hazy foothill / craggy peak / forest silhouettes dissolving into the mist;
 * - camera-facing diagonal volumetric light shafts behind the hero;
 * - multi-size warm amber / pale-gold bokeh embers drifting in foreground and background layers;
 * - weathered mossy Sheikah stone pedestal with glowing cyan runes and orange accents, rubble,
 *   a lush ring of wind-swayed grass tufts and glowing Silent Princess blossoms on a painted meadow.
 */

/** Warm backlight: upper-left and behind the hero in the default 3/4 portrait presets. */
export const STUDIO_SUN_DIR = new THREE.Vector3(Math.sin(3.25), 0.36, Math.cos(3.25)).normalize();
/** Golden aerial mist: horizon colour shared by the sky dome and the ground fog. */
export const STUDIO_MIST = new THREE.Color('#D9C99A');

const NOISE_GLSL = /* glsl */ `
  float sHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float sNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(sHash(i), sHash(i + vec2(1.0, 0.0)), u.x),
               mix(sHash(i + vec2(0.0, 1.0)), sHash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float sFbm(vec2 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 5; i++) { v += a * sNoise(p); p *= 2.07; a *= 0.5; }
    return v;
  }
  float sHash3(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }
  float sNoise3(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = mix(mix(sHash3(i), sHash3(i + vec3(1, 0, 0)), f.x),
                  mix(sHash3(i + vec3(0, 1, 0)), sHash3(i + vec3(1, 1, 0)), f.x), f.y);
    float b = mix(mix(sHash3(i + vec3(0, 0, 1)), sHash3(i + vec3(1, 0, 1)), f.x),
                  mix(sHash3(i + vec3(0, 1, 1)), sHash3(i + vec3(1, 1, 1)), f.x), f.y);
    return mix(a, b, f.z);
  }
  // Soft (4-octave) billows: the vista sits out of focus, so no fine high-frequency detail.
  float sFbm3(vec3 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 4; i++) { v += a * sNoise3(p); p = p * 2.03 + vec3(1.7, -3.1, 2.3); a *= 0.5; }
    return v;
  }
  // Craggy ridged profile: sharp peaks, soft valleys.
  float sRidge(float x, float seed) {
    float v = 0.0, a = 0.55, f = 1.0;
    for (int i = 0; i < 5; i++) {
      float n = sNoise(vec2(x * f, seed + float(i) * 7.3));
      v += a * (1.0 - abs(n * 2.0 - 1.0));
      f *= 2.13; a *= 0.48;
    }
    return v;
  }
`;

function valueNoise2(seed: number): (x: number, y: number) => number {
  const hash = (ix: number, iy: number): number => {
    const s = Math.sin(ix * 127.1 + iy * 311.7 + seed * 74.7) * 43758.5453;
    return s - Math.floor(s);
  };
  return (x, y) => {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  };
}

export class HeroStudioStage {
  readonly group = new THREE.Group();
  private readonly uTime = { value: 0 };
  private readonly uBokehScale = { value: 900 };
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly shafts: THREE.Mesh;
  private readonly tmpDir = new THREE.Vector3();

  constructor() {
    this.group.name = 'HeroStudioStage';
    this.buildSky();
    this.buildGround();
    this.buildPedestal();
    this.buildGrassAndBlossoms();
    this.shafts = this.buildLightShafts();
    this.buildBokeh();
  }

  private track<T extends THREE.BufferGeometry | THREE.Material>(item: T): T {
    if (item instanceof THREE.Material) this.materials.push(item);
    else this.geometries.push(item);
    return item;
  }

  // ------------------------------------------------------------------------------------------
  // Sky dome: zero-parallax painterly vista (one draw call).
  // ------------------------------------------------------------------------------------------
  private buildSky(): void {
    const mat = this.track(new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uZenith: { value: new THREE.Color('#2A93B8') },
        uMid: { value: new THREE.Color('#7DD0C8') },
        uHorizon: { value: STUDIO_MIST },
        uSunTint: { value: new THREE.Color('#FFD78E') },
        uSunDir: { value: STUDIO_SUN_DIR },
        uFarPeak: { value: new THREE.Color('#6F9CB0') },
        uMidHill: { value: new THREE.Color('#5E8F8C') },
        uForest: { value: new THREE.Color('#557A52') },
        uCloud: { value: new THREE.Color('#FFF1D2') },
        uCloudShade: { value: new THREE.Color('#9FB2BC') },
        uTime: this.uTime,
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position = p.xyww;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uZenith, uMid, uHorizon, uSunTint, uSunDir, uFarPeak, uMidHill, uForest, uCloud, uCloudShade;
        uniform float uTime;
        varying vec3 vDir;
        ${NOISE_GLSL}
        void main() {
          vec3 d = normalize(vDir);
          float h = d.y;
          float az = atan(d.x, d.z);
          float sunDot = max(0.0, dot(d, uSunDir));
          // Azimuth distance to the sun, for backlit haze on the silhouettes.
          float sunSide = max(0.0, dot(normalize(vec2(d.x, d.z) + 1e-5), normalize(uSunDir.xz)));

          // Luminous backlit dome: warm golden mist at the horizon, turquoise haze, azure zenith,
          // and a broad warm-gold glow wrapping the sun side of the sky.
          vec3 col = mix(uHorizon, uMid, smoothstep(-0.01, 0.26, h));
          col = mix(col, uZenith, smoothstep(0.2, 0.78, h));
          float sunAz = pow(sunSide, 2.0);
          col = mix(col, uSunTint * 1.05, (pow(sunDot, 4.0) * 0.55 + sunAz * 0.18) * smoothstep(0.7, 0.0, h));

          // Painterly sunlit cumulus banks (direction-space 3D noise: no azimuth seam).
          vec3 cd = vec3(d.x, d.y * 2.6, d.z) * 2.3 + vec3(uTime * 0.004, 0.0, 0.0);
          float band = smoothstep(0.015, 0.11, h) * smoothstep(0.66, 0.24, h);
          float dens = sFbm3(cd) + 0.22 * sFbm3(cd * 2.4 + 5.0) - 0.1;
          dens *= band;
          float cov = smoothstep(0.36, 0.56, dens);
          // Fake self-shadowing: density a step toward the sun lights the sunward billow faces.
          vec3 toSun = normalize(uSunDir - d * dot(uSunDir, d) + 1e-4);
          float densSun = (sFbm3(cd + toSun * 0.16) + 0.22 * sFbm3((cd + toSun * 0.16) * 2.4 + 5.0) - 0.1) * band;
          float light = clamp((dens - densSun) * 5.0 + 0.5 + (sunDot - 0.5) * 0.35, 0.0, 1.0);
          // Painted in three soft value steps (a brushed shade side, a warm half-tone, a sunlit cap).
          float lightP = mix(light, 0.42 * smoothstep(0.3, 0.4, light) + 0.58 * smoothstep(0.6, 0.7, light), 0.65);
          vec3 shadeC = mix(uCloudShade, uMid, 0.22);
          vec3 cloudCol = mix(shadeC, mix(uCloud, uSunTint, 0.35), lightP);
          cloudCol = mix(cloudCol, uSunTint * 1.25, pow(sunDot, 6.0) * 0.6 * lightP);
          // Luminous silver-gold lining on thin backlit edges near the sun (HDR, blooms softly).
          float lining = smoothstep(0.0, 0.35, cov) * (1.0 - smoothstep(0.35, 0.85, cov));
          cloudCol += uSunTint * lining * (pow(sunDot, 3.0) * 1.1 + 0.08);
          col = mix(col, cloudCol, cov * 0.9);
          // Low misty sunlit cloud shelf drifting over the far range.
          float shelf = sFbm(vec2(az * 1.4 + uTime * 0.003, h * 4.0 + 8.0));
          float shelfM = smoothstep(0.42, 0.7, shelf) * smoothstep(0.2, 0.06, h) * smoothstep(-0.01, 0.05, h);
          col = mix(col, mix(uCloud, uSunTint, 0.35 + 0.4 * pow(sunSide, 3.0)), shelfM * 0.5);

          // Craggy far peaks, rolling mid foothills and a forest treeline, each dissolving into mist.
          float farH = -0.02 + 0.17 * pow(sRidge(az * 1.35 + 0.6, 2.0), 1.6);
          float midH = -0.03 + 0.10 * sFbm(vec2(az * 2.4 + 9.0, 5.0)) + 0.025 * sRidge(az * 4.0, 8.0);
          float forestH = -0.045 + 0.055 * sFbm(vec2(az * 3.1 + 2.0, 11.0))
            + 0.012 * sNoise(vec2(az * 70.0, 3.0)) + 0.006 * sNoise(vec2(az * 160.0, 6.0));
          // Lens depth of field: the whole vista sits far out of focus behind the hero.
          float aa = 0.016;
          float farM = smoothstep(farH + aa, farH - aa, h);
          float midM = smoothstep(midH + aa, midH - aa, h);
          float forestM = smoothstep(forestH + aa, forestH - aa, h);
          // Aerial perspective: silhouettes lighten toward their base and toward the sun.
          vec3 farCol = mix(uFarPeak, uHorizon, 0.2 + 0.45 * smoothstep(farH, farH - 0.12, h));
          farCol += vec3(0.05, 0.05, 0.06) * smoothstep(0.92, 0.0, sRidge(az * 9.0, 4.0));
          vec3 midCol = mix(uMidHill, uHorizon, 0.14 + 0.5 * smoothstep(midH, midH - 0.09, h));
          vec3 forestCol = mix(uForest, uHorizon, 0.08 + 0.55 * smoothstep(forestH, forestH - 0.07, h));
          float backlit = pow(sunSide, 6.0);
          farCol = mix(farCol, uSunTint, backlit * 0.42);
          midCol = mix(midCol, uSunTint, backlit * 0.30);
          forestCol = mix(forestCol, uSunTint * 0.92, backlit * 0.22);
          col = mix(col, farCol, farM);
          col = mix(col, midCol, midM);
          col = mix(col, forestCol, forestM);
          // Nearest layer: soft atmospheric golden-green rolling meadow hills, blurred into haze.
          float meadowH = -0.06 + 0.03 * sFbm(vec2(az * 1.7 + 3.0, 2.0));
          float meadowM = smoothstep(meadowH + 0.02, meadowH - 0.02, h);
          vec3 meadowCol = mix(vec3(0.66, 0.68, 0.36), uHorizon, 0.38 + 0.4 * smoothstep(meadowH, meadowH - 0.05, h));
          meadowCol = mix(meadowCol, uSunTint, backlit * 0.25);
          col = mix(col, meadowCol, meadowM);
          // Sunlit rim along each ridge line.
          float ridgeRim = smoothstep(0.008, 0.0, abs(h - farH)) * backlit;
          col += uSunTint * ridgeRim * 0.25;

          // Warm aerial mist pooled in the valleys (base of every layer dissolves).
          float mist = smoothstep(0.05, -0.06, h);
          mist *= 0.65 + 0.35 * sFbm(vec2(az * 3.0, h * 18.0 + uTime * 0.02));
          col = mix(col, uHorizon * 1.02, mist * 0.7);

          // Golden sun glare and angular god-ray fan.
          vec3 axis = uSunDir;
          vec3 t1 = normalize(cross(axis, vec3(0.0, 1.0, 0.0)));
          vec3 t2 = cross(t1, axis);
          float ang = atan(dot(d, t2), dot(d, t1));
          float rays = sNoise(vec2(ang * 9.0, 0.0)) * 0.6 + sNoise(vec2(ang * 23.0, 3.1)) * 0.4;
          rays = smoothstep(0.42, 0.86, rays);
          col += uSunTint * rays * pow(sunDot, 5.0) * 0.3;
          col += uSunTint * (pow(sunDot, 900.0) * 3.2 + pow(sunDot, 60.0) * 0.75 + pow(sunDot, 9.0) * 0.22);

          // Below the horizon, fade into the exact fog colour so the meadow edge never shows a seam.
          col = mix(col * 0.8, uHorizon, smoothstep(-0.03, -0.11, h));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    }));
    const sky = new THREE.Mesh(this.track(new THREE.SphereGeometry(60, 48, 24)), mat);
    sky.name = 'StudioSkyDome';
    sky.frustumCulled = false;
    sky.renderOrder = -10;
    this.group.add(sky);
  }

  // ------------------------------------------------------------------------------------------
  // Painted meadow: yellow-green grass with darker clover, ochre dirt worn around the dais.
  // ------------------------------------------------------------------------------------------
  private buildGround(): void {
    // Radially tessellated so vertex colours carry detail near the dais.
    const ring = this.track(new THREE.RingGeometry(0.01, 30, 120, 48));
    const pos = ring.getAttribute('position');
    // Concentrate rings near the centre.
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i);
      const r = Math.hypot(x, y);
      const k = r > 1e-4 ? (Math.pow(r / 30, 1.7) * 30) / r : 1;
      pos.setXY(i, x * k, y * k);
    }
    const n1 = valueNoise2(3), n2 = valueNoise2(11), n3 = valueNoise2(27);
    const colors = new Float32Array(pos.count * 3);
    const grassA = new THREE.Color('#93AA4A');
    const grassB = new THREE.Color('#62823A');
    const clover = new THREE.Color('#4F6E32');
    const dirt = new THREE.Color('#B89A63');
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i);
      const r = Math.hypot(x, y);
      const patch = n1(x * 0.55, y * 0.55) * 0.65 + n2(x * 1.7, y * 1.7) * 0.35;
      c.copy(grassA).lerp(grassB, THREE.MathUtils.smoothstep(patch, 0.35, 0.75));
      c.lerp(clover, THREE.MathUtils.smoothstep(n3(x * 2.6, y * 2.6), 0.66, 0.86) * 0.6);
      // Worn ochre ring of dirt around the pedestal plinth, broken by grass.
      const worn = THREE.MathUtils.smoothstep(r, 3.1, 2.0) * THREE.MathUtils.smoothstep(n2(x * 2.2 + 4, y * 2.2), 0.25, 0.7);
      c.lerp(dirt, worn * 0.75);
      // Brighter sunlit swathes further out.
      c.multiplyScalar(0.94 + 0.12 * n1(x * 0.18 + 7, y * 0.18));
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    ring.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    ring.computeVertexNormals();
    const mat = this.track(createBotwToonMaterial({
      color: '#FFFFFF',
      vertexColors: true,
      rimColor: '#F2F7B0',
      rimStrength: 0.08,
      shadowTint: '#4F6E6A',
      shadowTintStrength: 0.45,
    }));
    // Depth of field: past the plinth the meadow melts into a dreamy out-of-focus painterly field of
    // sunlit gold-green swathes, turquoise haze pools and soft warm light patches (no flat mid-field).
    const baseCompile = mat.onBeforeCompile;
    mat.onBeforeCompile = (shader, renderer) => {
      baseCompile.call(mat, shader, renderer);
      shader.uniforms.uStudioTime = this.uTime;
      shader.uniforms.uSunDir = { value: STUDIO_SUN_DIR };
      shader.vertexShader = 'varying vec3 vMeadowWorld;\n' + shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n  vMeadowWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;',
      );
      shader.fragmentShader = `
        varying vec3 vMeadowWorld;
        uniform float uStudioTime;
        uniform vec3 uSunDir;
        ${NOISE_GLSL}
      ` + shader.fragmentShader.replace(
        '#include <tonemapping_fragment>',
        `{
          float dist = length(vMeadowWorld.xz - cameraPosition.xz);
          float defocus = smoothstep(3.2, 8.5, dist);
          vec2 q = vMeadowWorld.xz;
          float swathe = sFbm(q * 0.11 + vec2(3.0, 1.0));
          float pool = sFbm(q * 0.07 + vec2(-5.0, 9.0) + uStudioTime * 0.002);
          // Linear, pre-tone-map: sunlit gold-green swathes, deeper olive, turquoise haze pools.
          vec3 gold = vec3(0.47, 0.33, 0.07);
          vec3 green = vec3(0.17, 0.22, 0.045);
          vec3 teal = vec3(0.12, 0.26, 0.23);
          vec3 far = mix(green, gold, smoothstep(0.4, 0.74, swathe) * 0.85);
          far = mix(far, teal, smoothstep(0.5, 0.75, pool) * 0.55);
          // Lush, softly blurred grass clumps instead of a flat field.
          float clumps = sFbm(q * 0.85 + 2.0);
          far *= 0.8 + 0.4 * clumps;
          // Drifting cloud shadows: cool, deeper green-teal patches across the out-of-focus meadow.
          float cloudShadow = smoothstep(0.46, 0.64, sFbm(q * 0.045 + vec2(7.0, -2.0) + uStudioTime * 0.003));
          far = mix(far, far * vec3(0.6, 0.76, 0.9), cloudShadow * 0.6);

          vec2 toward = normalize(vMeadowWorld.xz - cameraPosition.xz + 1e-4);
          float sunward = pow(max(0.0, dot(toward, normalize(uSunDir.xz))), 2.0);
          far = mix(far, vec3(0.72, 0.4, 0.1), sunward * 0.4);
          // Soft warm light patches dappling the far meadow (large, out-of-focus).
          float dapple = smoothstep(0.58, 0.78, sFbm(q * 0.32 + 11.0));
          far += vec3(0.3, 0.18, 0.05) * dapple * 0.6;
          gl_FragColor.rgb = mix(gl_FragColor.rgb, far, defocus * 0.88);
        }
        #include <tonemapping_fragment>`,
      );
    };
    mat.customProgramCacheKey = () => 'hero_studio_meadow_dof_v1';
    const meadow = new THREE.Mesh(ring, mat);
    meadow.name = 'StudioMeadow';
    meadow.rotation.x = -Math.PI * 0.5;
    meadow.position.y = -0.3;
    meadow.receiveShadow = true;
    this.group.add(meadow);
  }

  // ------------------------------------------------------------------------------------------
  // Weathered, mossy Sheikah plinth with carved glowing runes.
  // ------------------------------------------------------------------------------------------
  private buildPedestal(): void {
    const chipNoise = valueNoise2(41);
    const weather = (geo: THREE.BufferGeometry, radius: number, amount: number, seed: number): void => {
      const pos = geo.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const r = Math.hypot(x, z);
        if (r < radius * 0.6) continue;
        const a = Math.atan2(z, x);
        const chip = chipNoise(a * 5.5 + seed, y * 6 + seed) * 0.7 + chipNoise(a * 17 + seed, y * 13) * 0.3;
        const k = 1 - amount * chip;
        pos.setXYZ(i, x * k, y - (y > 0 ? amount * 0.4 * chip * chip : 0), z * k);
      }
      geo.computeVertexNormals();
    };

    const stoneMat = this.track(createBotwToonMaterial({
      color: '#A6A491',
      rimColor: '#FFE9B8',
      rimStrength: 0.2,
      shadowTint: '#4C6466',
      shadowTintStrength: 0.42,
      ancientStone: true,
    }));

    const base = this.track(new THREE.CylinderGeometry(1.98, 2.1, 0.18, 14, 2));
    weather(base, 2.1, 0.05, 1.3);
    base.translate(0, -0.21, 0);
    const top = this.track(new THREE.CylinderGeometry(1.62, 1.7, 0.14, 14, 2));
    weather(top, 1.7, 0.035, 5.1);
    top.translate(0, -0.07, 0);
    // Fallen rubble blocks around the plinth.
    const random = createSeededRandom(0x5eed);
    const rubbleParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 9; i++) {
      const g = new THREE.DodecahedronGeometry(0.1 + random() * 0.12, 0);
      const a = random() * Math.PI * 2;
      const r = 2.15 + random() * 0.9;
      g.scale(1 + random() * 0.6, 0.55 + random() * 0.4, 0.9 + random() * 0.5);
      g.rotateY(random() * Math.PI);
      g.translate(Math.cos(a) * r, -0.27, Math.sin(a) * r);
      rubbleParts.push(g.toNonIndexed());
      g.dispose();
    }
    const stoneParts = [base.toNonIndexed(), top.toNonIndexed(), ...rubbleParts];
    const stoneGeo = this.track(mergeGeometries(stoneParts.map((g) => {
      g.deleteAttribute('uv');
      return g;
    }))!);
    stoneParts.forEach((g) => g.dispose());
    stoneGeo.computeVertexNormals();
    const stone = new THREE.Mesh(stoneGeo, stoneMat);
    stone.name = 'StudioSheikahPlinth';
    stone.receiveShadow = true;
    this.group.add(stone);

    // Carved dark-teal channels holding the glowing cyan rune inlay.
    const grooveMat = this.track(createBotwToonMaterial({ color: '#46605C', rimStrength: 0.05 }));
    const groove = new THREE.Mesh(this.track(new THREE.RingGeometry(1.15, 1.29, 56)), grooveMat);
    groove.rotation.x = -Math.PI * 0.5;
    groove.position.y = 0.002;
    groove.receiveShadow = true;
    this.group.add(groove);

    const runeParts: THREE.BufferGeometry[] = [new THREE.RingGeometry(1.19, 1.245, 72)];
    // Eight radial glyph strokes and small lozenges around the ring.
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const dash = new THREE.PlaneGeometry(0.035, 0.16);
      dash.rotateZ(-a + Math.PI * 0.5);
      dash.translate(Math.cos(a) * 1.46, Math.sin(a) * 1.46, 0);
      runeParts.push(dash);
      const loz = new THREE.CircleGeometry(0.035, 4);
      loz.translate(Math.cos(a + Math.PI / 8) * 1.46, Math.sin(a + Math.PI / 8) * 1.46, 0);
      runeParts.push(loz);
    }
    const runeGeo = this.track(mergeGeometries(runeParts.map((g) => g.toNonIndexed()))!);
    runeParts.forEach((g) => g.dispose());
    const runeMat = this.track(createBotwToonMaterial({
      color: '#7DF9EE',
      emissive: '#38E8D8',
      emissiveIntensity: 0.9,
      rimStrength: 0,
    }));
    const runes = new THREE.Mesh(runeGeo, runeMat);
    runes.name = 'StudioRuneInlay';
    runes.rotation.x = -Math.PI * 0.5;
    runes.position.y = 0.004;
    this.group.add(runes);

    // Sheikah-orange accent glyphs on the riser face.
    const accentParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.3;
      const g = new THREE.PlaneGeometry(0.09, 0.035);
      g.translate(0, 0, 0);
      g.rotateY(Math.PI * 0.5 - a);
      g.translate(Math.cos(a) * 1.69, -0.075, Math.sin(a) * 1.69);
      accentParts.push(g.toNonIndexed());
      g.dispose();
    }
    const accentMat = this.track(createBotwToonMaterial({
      color: '#FFB25A',
      emissive: '#FF8A2A',
      emissiveIntensity: 0.75,
      rimStrength: 0,
      side: THREE.DoubleSide,
    }));
    const accents = new THREE.Mesh(this.track(mergeGeometries(accentParts)!), accentMat);
    accentParts.forEach((g) => g.dispose());
    accents.name = 'StudioOrangeGlyphs';
    this.group.add(accents);
  }

  // ------------------------------------------------------------------------------------------
  // Grass tufts (one instanced draw) with wind sway, plus glowing Silent Princess blossoms.
  // ------------------------------------------------------------------------------------------
  private buildGrassAndBlossoms(): void {
    const random = createSeededRandom(0x6a55);
    const bladePos: number[] = [];
    const bladeCol: number[] = [];
    const root = new THREE.Color('#47662C');
    const tip = new THREE.Color('#D3DC74');
    const tmp = new THREE.Color();
    const blades = 9;
    for (let b = 0; b < blades; b++) {
      const a = (b / blades) * Math.PI * 2 + random() * 0.6;
      const lean = 0.25 + random() * 0.45;
      const h = 0.2 + random() * 0.2;
      const w = 0.018 + random() * 0.012;
      const ox = Math.cos(a) * 0.03, oz = Math.sin(a) * 0.03;
      const dx = Math.cos(a), dz = Math.sin(a);
      const px = -dz, pz = dx;
      const segs = 3;
      const ring: Array<[number, number, number, number]> = [];
      for (let s = 0; s <= segs; s++) {
        const t = s / segs;
        const out = lean * h * t * t;
        const half = w * (1 - t * 0.92);
        ring.push([ox + dx * out, h * t, oz + dz * out, half]);
      }
      for (let s = 0; s < segs; s++) {
        const [x0, y0, z0, w0] = ring[s];
        const [x1, y1, z1, w1] = ring[s + 1];
        const c0 = tmp.copy(root).lerp(tip, s / segs).clone();
        const c1 = tmp.copy(root).lerp(tip, (s + 1) / segs).clone();
        const quad: Array<[number, number, number, THREE.Color]> = [
          [x0 - px * w0, y0, z0 - pz * w0, c0], [x0 + px * w0, y0, z0 + pz * w0, c0], [x1 + px * w1, y1, z1 + pz * w1, c1],
          [x0 - px * w0, y0, z0 - pz * w0, c0], [x1 + px * w1, y1, z1 + pz * w1, c1], [x1 - px * w1, y1, z1 - pz * w1, c1],
        ];
        for (const [x, y, z, col] of quad) {
          bladePos.push(x, y, z);
          bladeCol.push(col.r, col.g, col.b);
        }
      }
    }
    const tuft = this.track(new THREE.BufferGeometry());
    tuft.setAttribute('position', new THREE.Float32BufferAttribute(bladePos, 3));
    tuft.setAttribute('color', new THREE.Float32BufferAttribute(bladeCol, 3));
    tuft.computeVertexNormals();
    // Upward normals keep the cel band calm across the thin blades.
    const nrm = tuft.getAttribute('normal');
    for (let i = 0; i < nrm.count; i++) nrm.setXYZ(i, nrm.getX(i) * 0.35, 0.94, nrm.getZ(i) * 0.35);

    const grassMat = this.track(createBotwToonMaterial({
      color: '#FFFFFF',
      vertexColors: true,
      rimColor: '#F6FFB8',
      rimStrength: 0.22,
      side: THREE.DoubleSide,
      shadowTint: '#4E6A5A',
      shadowTintStrength: 0.4,
    }));
    const baseCompile = grassMat.onBeforeCompile;
    grassMat.onBeforeCompile = (shader, renderer) => {
      baseCompile.call(grassMat, shader, renderer);
      shader.uniforms.uStudioTime = this.uTime;
      shader.vertexShader = 'uniform float uStudioTime;\n' + shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec2 tuftAt = instanceMatrix[3].xz;
        #else
          vec2 tuftAt = vec2(0.0);
        #endif
        float sway = sin(uStudioTime * 1.6 + tuftAt.x * 1.3 + tuftAt.y * 0.9) * 0.6
          + sin(uStudioTime * 2.9 + tuftAt.y * 2.1) * 0.4;
        float bend = position.y * position.y * 2.2;
        transformed.x += sway * bend * 0.12;
        transformed.z += sway * bend * 0.05;`,
      );
    };
    grassMat.customProgramCacheKey = () => 'hero_studio_grass_v1';

    const count = 520;
    const grass = new THREE.InstancedMesh(tuft, grassMat, count);
    grass.name = 'StudioGrassTufts';
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < count; i++) {
      // Dense lush ring hugging the plinth, then a scattered meadow beyond it.
      const ringBand = i < 230;
      const a = random() * Math.PI * 2;
      const r = ringBand ? 2.02 + Math.pow(random(), 1.8) * 0.85 : 2.6 + Math.pow(random(), 0.75) * 9.5;
      p.set(Math.cos(a) * r, -0.3, Math.sin(a) * r);
      q.setFromAxisAngle(up, random() * Math.PI * 2);
      const sc = (ringBand ? 0.85 : 0.7) + random() * 0.75;
      s.set(sc, sc * (0.8 + random() * 0.5), sc);
      m.compose(p, q, s);
      grass.setMatrixAt(i, m);
    }
    grass.instanceMatrix.needsUpdate = true;
    grass.frustumCulled = false;
    this.group.add(grass);

    // Silent Princess: pale petals blooming from a luminous blue heart.
    const petalParts: THREE.BufferGeometry[] = [];
    const stemParts: THREE.BufferGeometry[] = [];
    const heart = new THREE.Color('#2E6FD6');
    const mid = new THREE.Color('#B9E4FF');
    const edge = new THREE.Color('#FFFFFF');
    const blossoms: Array<[number, number, number, number]> = [
      [-1.42, 0.0, 0.66, 1.6],
      [-1.58, 0.0, 0.22, 1.25],
      [1.36, 0.0, -0.92, 1.45],
      [2.3, -0.3, 0.85, 1.6],
      [-2.4, -0.3, -0.6, 1.4],
      // Foreground clusters nestled in the grass ring around the plinth.
      [2.18, -0.3, 0.42, 1.2],
      [2.26, -0.3, 1.18, 1.0],
      [-2.2, -0.3, 0.55, 1.3],
      [-2.12, -0.3, 1.05, 1.05],
      [0.62, -0.3, 2.16, 1.15],
      [-0.48, -0.3, 2.2, 1.0],
      [1.62, -0.3, 1.6, 1.1],
      [-1.7, -0.3, 1.45, 1.2],
    ];
    for (const [bx, by, bz, sc] of blossoms) {
      const stemH = 0.2 * sc;
      const stem = new THREE.CylinderGeometry(0.005, 0.007, stemH, 5);
      stem.translate(bx, by + stemH * 0.5, bz);
      stemParts.push(stem.toNonIndexed());
      stem.dispose();
      for (const side of [-1, 1]) {
        const leaf = new THREE.PlaneGeometry(0.03 * sc, 0.1 * sc);
        leaf.translate(0, 0.05 * sc, 0);
        leaf.rotateZ(side * 0.7);
        leaf.rotateY(side * 0.5 + bx);
        leaf.translate(bx, by + stemH * 0.25, bz);
        stemParts.push(leaf.toNonIndexed());
        leaf.dispose();
      }
      const petals = 5;
      const posArr: number[] = [];
      const colArr: number[] = [];
      for (let k = 0; k < petals; k++) {
        const a = (k / petals) * Math.PI * 2 + bx;
        const len = 0.075 * sc, wid = 0.034 * sc;
        const dir = new THREE.Vector3(Math.cos(a), 0.62, Math.sin(a)).normalize();
        const side = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a));
        const c0 = new THREE.Vector3(bx, by + stemH, bz);
        const mid1 = c0.clone().addScaledVector(dir, len * 0.5).addScaledVector(side, wid);
        const mid2 = c0.clone().addScaledVector(dir, len * 0.5).addScaledVector(side, -wid);
        const tipP = c0.clone().addScaledVector(dir, len);
        const tris: Array<[THREE.Vector3, THREE.Color]> = [
          [c0, heart], [mid1, mid], [tipP, edge],
          [c0, heart], [tipP, edge], [mid2, mid],
        ];
        for (const [v, col] of tris) {
          posArr.push(v.x, v.y, v.z);
          colArr.push(col.r, col.g, col.b);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(colArr, 3));
      petalParts.push(g);
    }
    const petalGeo = this.track(mergeGeometries(petalParts)!);
    petalParts.forEach((g) => g.dispose());
    petalGeo.computeVertexNormals();
    const petalMat = this.track(createBotwToonMaterial({
      color: '#FFFFFF',
      vertexColors: true,
      emissive: '#4FC8F2',
      emissiveIntensity: 0.55,
      rimColor: '#E6FBFF',
      rimStrength: 0.4,
      side: THREE.DoubleSide,
    }));
    const petalsMesh = new THREE.Mesh(petalGeo, petalMat);
    petalsMesh.name = 'StudioSilentPrincess';
    this.group.add(petalsMesh);
    const stemGeo = this.track(mergeGeometries(stemParts.map((g) => {
      g.deleteAttribute('uv');
      return g;
    }))!);
    stemParts.forEach((g) => g.dispose());
    const stemMat = this.track(createBotwToonMaterial({ color: '#5E8A3A', rimStrength: 0.15, side: THREE.DoubleSide }));
    const stems = new THREE.Mesh(stemGeo, stemMat);
    stems.name = 'StudioSilentPrincessStems';
    this.group.add(stems);
  }

  // ------------------------------------------------------------------------------------------
  // Diagonal sunlit volumetric shafts (one merged additive draw), turned to face the camera.
  // ------------------------------------------------------------------------------------------
  private buildLightShafts(): THREE.Mesh {
    const random = createSeededRandom(0x5a4f7);
    const parts: THREE.BufferGeometry[] = [];
    const shafts: Array<[x: number, z: number, width: number, seed: number]> = [
      [-2.6, -3.2, 0.9, 0.1],
      [-1.3, -4.6, 1.4, 0.35],
      [-0.2, -2.6, 0.55, 0.6],
      [0.9, -5.2, 1.7, 0.85],
      [1.8, -3.0, 0.7, 0.2],
      [3.0, -4.2, 1.1, 0.5],
      [-3.6, -5.5, 1.3, 0.75],
    ];
    for (const [x, z, w, seed] of shafts) {
      const g = new THREE.PlaneGeometry(w, 10, 1, 1);
      // Tilt so the shafts fall from the upper-left toward the lower-right.
      g.rotateZ(0.42 + (random() - 0.5) * 0.08);
      g.translate(x, 2.6, z);
      const seeds = new Float32Array(g.getAttribute('position').count).fill(seed);
      g.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
      parts.push(g);
    }
    const geo = this.track(mergeGeometries(parts)!);
    parts.forEach((g) => g.dispose());
    const mat = this.track(new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: this.uTime,
        uColor: { value: new THREE.Color('#FFC873') },
      },
      vertexShader: /* glsl */ `
        attribute float aSeed;
        varying vec2 vUv;
        varying float vSeed;
        varying float vWorldY;
        void main() {
          vUv = uv;
          vSeed = aSeed;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldY = wp.y;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uColor;
        varying vec2 vUv;
        varying float vSeed;
        varying float vWorldY;
        void main() {
          float across = 1.0 - abs(vUv.x * 2.0 - 1.0);
          across = smoothstep(0.0, 1.0, across);
          across *= across;
          float along = smoothstep(0.0, 0.35, vUv.y) * smoothstep(1.0, 0.62, vUv.y);
          float shimmer = 0.72 + 0.28 * sin(uTime * 0.55 + vSeed * 17.0 + vUv.y * 4.0);
          float ground = smoothstep(-0.3, 0.9, vWorldY);
          // Linear HDR (the studio composer tone-maps): kept soft so the shafts stay a haze.
          float a = across * along * shimmer * ground * (0.06 + 0.05 * vSeed);
          gl_FragColor = vec4(uColor * a, 1.0);
        }
      `,
    }));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'StudioLightShafts';
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    this.group.add(mesh);
    return mesh;
  }

  // ------------------------------------------------------------------------------------------
  // Layered golden embers (one draw, ref 10-combat-bow): big soft out-of-focus bokeh orbs close to
  // the lens, sharp glowing ember shards swirling in the midground with hot HDR cores that bloom,
  // and a dense soft golden depth-of-field field / pollen haze behind the hero.
  // ------------------------------------------------------------------------------------------
  private buildBokeh(): void {
    const random = createSeededRandom(0xb0ce);
    const count = 640;
    const pos = new Float32Array(count * 3);
    const size = new Float32Array(count);
    const phase = new Float32Array(count);
    const tint = new Float32Array(count);
    const kind = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const layer = random();
      let r: number, y: number, s: number, k: number;
      if (layer < 0.12) {
        // Foreground: large, soft, out-of-focus bokeh orbs drifting close to the lens.
        r = 0.8 + random() * 1.5;
        y = 0.5 + random() * 1.8;
        s = 0.06 + random() * 0.09;
        k = 0;
      } else if (layer < 0.5) {
        // Midground: crisp glowing ember shards swirling around the hero.
        r = 0.9 + random() * 2.6;
        y = 0.2 + random() * 2.6;
        s = 0.012 + random() * 0.022;
        k = 1;
      } else if (layer < 0.8) {
        // Golden depth-of-field bokeh field behind the hero.
        r = 2.8 + random() * 3.8;
        y = 0.4 + random() * 3.2;
        s = 0.06 + random() * 0.12;
        k = 2;
      } else {
        // Deep background pollen haze.
        r = 6.5 + random() * 5.5;
        y = 0.6 + random() * 4.6;
        s = 0.07 + random() * 0.14;
        k = 2;
      }
      const a = random() * Math.PI * 2;
      pos[i * 3] = Math.cos(a) * r;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = Math.sin(a) * r;
      size[i] = s;
      phase[i] = random();
      tint[i] = random();
      kind[i] = k;
    }
    const geo = this.track(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
    geo.setAttribute('aTint', new THREE.BufferAttribute(tint, 1));
    geo.setAttribute('aKind', new THREE.BufferAttribute(kind, 1));
    const mat = this.track(new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
      blending: THREE.NormalBlending,
      uniforms: { uTime: this.uTime, uScale: this.uBokehScale },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uScale;
        attribute float aSize;
        attribute float aPhase;
        attribute float aTint;
        attribute float aKind;
        varying float vAlpha;
        varying float vTint;
        varying float vSoft;
        varying float vKind;
        varying float vSpin;
        void main() {
          vec3 p = position;
          float t = uTime + aPhase * 40.0;
          float spark = step(0.5, aKind) * step(aKind, 1.5);
          // Sparks ride a livelier updraft than the drifting orbs.
          float lift = mix(0.035, 0.11, spark);
          p.x += sin(t * 0.29 + aPhase * 6.3) * 0.22;
          p.z += cos(t * 0.23 + aPhase * 4.1) * 0.22;
          p.y += sin(t * 0.19 + aPhase * 2.7) * 0.18 + mod(uTime * lift * (0.4 + aPhase), 0.6);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          float dist = max(0.05, -mv.z);
          float px = aSize * uScale / dist;
          gl_PointSize = clamp(px, 2.0, 170.0);
          float twinkle = mix(0.7 + 0.3 * sin(t * 1.3 + aPhase * 11.0), 0.55 + 0.45 * sin(t * 3.1 + aPhase * 17.0), spark);
          // Fade sprites that drift right against the lens.
          vAlpha = smoothstep(0.3, 0.95, dist) * twinkle * mix(1.0, 0.62, smoothstep(40.0, 140.0, px));
          vSoft = mix(smoothstep(14.0, 70.0, px), 0.0, spark);
          vTint = aTint;
          vKind = aKind;
          vSpin = aPhase * 6.2831 + uTime * (aPhase - 0.5) * 1.4;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        varying float vTint;
        varying float vSoft;
        varying float vKind;
        varying float vSpin;
        void main() {
          vec2 c = gl_PointCoord * 2.0 - 1.0;
          float r2 = dot(c, c);
          if (r2 > 1.0) discard;
          // Linear colours (the studio composer tone-maps): deep amber -> honey gold -> hot cream.
          vec3 amber = vec3(1.0, 0.3, 0.05);
          vec3 gold = vec3(1.0, 0.62, 0.2);
          vec3 hot = vec3(1.0, 0.86, 0.6);
          vec3 col;
          float a;
          if (vKind < 0.5) {
            // Near bokeh orb: flat luminous disc, a slightly brighter rim (lens bokeh), soft edge.
            float r = sqrt(r2);
            float disc = 1.0 - smoothstep(0.78, 1.0, r);
            float rim = smoothstep(0.55, 0.9, r) * disc;
            col = mix(amber, gold, 0.35 + 0.5 * vTint) * (1.0 + rim * 0.35);
            a = (disc * 0.26 + rim * 0.1) * vAlpha;
          } else if (vKind < 1.5) {
            // Sharp glowing ember shard: a rotated diamond with a hot HDR core (> threshold).
            float cs = cos(vSpin), sn = sin(vSpin);
            vec2 q = vec2(cs * c.x - sn * c.y, sn * c.x + cs * c.y);
            float shard = abs(q.x) * 1.7 + abs(q.y) * 0.85;
            float body = 1.0 - smoothstep(0.55, 0.8, shard);
            float glow = exp(-r2 * 5.0) * 0.55;
            float core = exp(-shard * shard * 14.0);
            col = mix(mix(amber, gold, vTint), hot, core) * (1.0 + core * 2.2);
            a = clamp(body * 0.95 + glow, 0.0, 1.0) * vAlpha;
          } else {
            // Background depth-of-field bokeh: soft Gaussian disc with a warm-white heart.
            float edge = 1.0 - smoothstep(0.55, 1.0, r2);
            float haloA = exp(-r2 * mix(4.2, 2.6, vSoft)) * edge;
            float core = exp(-r2 * mix(22.0, 10.0, vSoft));
            col = mix(mix(amber, gold, 0.3 + 0.7 * vTint), hot, core * 0.7) * (1.0 + core * mix(0.9, 0.35, vSoft));
            a = (haloA * mix(0.9, 0.6, vSoft) + core * 0.35) * vAlpha;
          }
          gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
        }
      `,
    }));
    const points = new THREE.Points(geo, mat);
    points.name = 'StudioBokeh';
    points.frustumCulled = false;
    points.renderOrder = 6;
    this.group.add(points);
  }

  /** Deterministic per-step update (driven by the showcase's stepped clock). */
  update(elapsed: number, camera: THREE.PerspectiveCamera, viewportHeightPx: number): void {
    this.uTime.value = elapsed;
    this.uBokehScale.value = viewportHeightPx / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5));
    // Keep the shaft fan behind the hero, square to the lens.
    camera.getWorldDirection(this.tmpDir);
    this.shafts.rotation.y = Math.atan2(-this.tmpDir.x, -this.tmpDir.z);
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
    this.group.removeFromParent();
  }
}
