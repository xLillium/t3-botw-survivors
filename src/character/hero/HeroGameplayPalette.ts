import * as THREE from 'three';
import {
  createBotwToonMaterial, createDistanceScaledOutlineMaterial,
  type BotwToonOptions, type DistanceOutlineOptions,
} from '../../utils/toonMaterial';
import { applyHairClumpHighlights } from './HeroHairShading';

const toonOptions = new WeakMap<THREE.Material, BotwToonOptions>();
type HeroInkOptions = Required<DistanceOutlineOptions>;
const inkOptions = new WeakMap<THREE.Material, HeroInkOptions>();

export function createHeroToonMaterial(options: BotwToonOptions) {
  const material = createBotwToonMaterial(options);
  toonOptions.set(material, options);
  return material;
}

export function createHeroInkMaterial(options: HeroInkOptions) {
  const material = createDistanceScaledOutlineMaterial(options);
  inkOptions.set(material, options);
  return material;
}

function bakeColor(geometry: THREE.BufferGeometry, tint: THREE.Color) {
  const count = geometry.attributes.position.count;
  let colors = geometry.getAttribute('color');
  if (!colors) {
    colors = new THREE.BufferAttribute(new Float32Array(count * 3).fill(1), 3);
    geometry.setAttribute('color', colors);
  }
  for (let i = 0; i < count; i++) {
    colors.setXYZ(i, colors.getX(i) * tint.r, colors.getY(i) * tint.g, colors.getZ(i) * tint.b);
  }
}

export function bakeGameplayInk(source: THREE.MeshBasicMaterial, geometry: THREE.BufferGeometry) {
  const p = inkOptions.get(source)!;
  bakeColor(geometry, source.color);
  const count = geometry.attributes.position.count;
  const ink = new THREE.BufferAttribute(new Float32Array(count * 4), 4);
  for (let i = 0; i < count; i++) ink.setXYZW(i, p.width, p.minScale, p.maxScale, p.depthBias);
  geometry.setAttribute('ink', ink);
}

export function createGameplayInk() {
  const material = createDistanceScaledOutlineMaterial({ color: 0xffffff, refDistance: 3.4 });
  material.vertexColors = true;
  const compile = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    compile.call(material, shader, renderer);
    shader.vertexShader = shader.vertexShader.replace(
      'uniform float uOutlineWidth, uOutlineRefDist, uOutlineMinScale, uOutlineMaxScale, uOutlineDepthBias;',
      `uniform float uOutlineRefDist;
       attribute vec4 ink;
       #define uOutlineWidth ink.x
       #define uOutlineMinScale ink.y
       #define uOutlineMaxScale ink.z
       #define uOutlineDepthBias ink.w`,
    );
  };
  material.customProgramCacheKey = () => 'hero-game-ink';
  return material;
}

/** One draw for surfaces sharing shadow, side and hair-shader state. Keep native
 * texture sizes, wrap modes, mip chains and the shared toon lighting equation. */
export class HeroToonPalette {
  private readonly sources: THREE.MeshToonMaterial[] = [];

  add(source: THREE.MeshToonMaterial, geometry: THREE.BufferGeometry) {
    let slot = this.sources.indexOf(source);
    if (slot < 0) slot = this.sources.push(source) - 1;
    const count = geometry.attributes.position.count;
    bakeColor(geometry, source.color);
    geometry.setAttribute('heroSurface', new THREE.Uint8BufferAttribute(new Uint8Array(count).fill(slot), 1));
    if (!geometry.hasAttribute('uv')) geometry.setAttribute('uv', new THREE.Float32BufferAttribute(count * 2, 2));
  }

  material(hair: boolean) {
    const sources = this.sources;
    const material = createBotwToonMaterial({ color: 0xffffff, vertexColors: true, side: sources[0].side });
    if (hair) applyHairClumpHighlights(material, 'hairclump');
    const compile = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      compile.call(material, shader, renderer);
      shader.vertexShader = 'attribute float heroSurface; flat varying int surface; varying vec2 heroUv;\n' +
        shader.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\n surface = int(heroSurface); heroUv = uv;');
      let frag = shader.fragmentShader;
      const declarations = ['flat varying int surface;', 'varying vec2 heroUv;'];
      const options = sources.map(s => toonOptions.get(s)!);
      // The unmodified toon shader supplies defaults for unauthored palette entries.
      function paletteUniform(name: string, field: keyof BotwToonOptions, type: 'float' | 'vec3') {
        const fallback = shader.uniforms[name].value;
        const values = options.map(o => {
          const value = o[field];
          if (value === undefined) return fallback;
          return type === 'vec3' ? new THREE.Color(value as THREE.ColorRepresentation) : value;
        });
        shader.uniforms[name + 's'] = { value: values };
        frag = frag.replace(`uniform ${type} ${name};`, `uniform ${type} ${name}s[${values.length}];\n#define ${name} ${name}s[surface]\n`);
      }
      paletteUniform('uRimColor', 'rimColor', 'vec3');
      paletteUniform('uRimStrength', 'rimStrength', 'float');
      paletteUniform('uRimPower', 'rimPower', 'float');
      paletteUniform('uShadowTint', 'shadowTint', 'vec3');
      paletteUniform('uShadowTintStrength', 'shadowTintStrength', 'float');
      paletteUniform('uHairSpecColor', 'hairSpecColor', 'vec3');
      paletteUniform('uHairSpecStrength', 'hairSpecStrength', 'float');

      function samplerFunction(field: 'map' | 'gradientMap') {
        const textures = [...new Set(sources.map(s => s[field]).filter(t => t !== null))];
        const cases = textures.map((tex, i) => {
          const name = `hero_${field}_${i}`;
          shader.uniforms[name] = { value: tex };
          declarations.push(`uniform sampler2D ${name};`);
          const slots = sources.flatMap((s, j) => s[field] === tex ? [`surface == ${j}`] : []);
          return `if (${slots.join(' || ')}) return textureGrad(${name}, coord, dx, dy);`;
        });
        declarations.push(`vec4 sample_${field}(vec2 coord) {
          vec2 dx = dFdx(coord), dy = dFdy(coord);
          ${cases.join('\n')}
          return vec4(1.0);
        }`);
      }
      samplerFunction('map');
      samplerFunction('gradientMap');
      frag = frag.replace('#include <map_fragment>', 'diffuseColor *= sample_map(heroUv);');
      frag = frag.replace('#include <gradientmap_pars_fragment>', THREE.ShaderChunk.gradientmap_pars_fragment
        .replace('texture2D( gradientMap, coord )', 'sample_gradientMap(coord)'));

      // Read the public source materials at upload time, including animated relics and hit flashes.
      const radiance = sources.map(() => new THREE.Color());
      shader.uniforms.heroEmissive = {
        get value() {
          for (let i = 0; i < sources.length; i++) radiance[i].copy(sources[i].emissive).multiplyScalar(sources[i].emissiveIntensity);
          return radiance;
        },
      };
      declarations.push(`uniform vec3 heroEmissive[${sources.length}];`);
      shader.fragmentShader = declarations.join('\n') + '\n' +
        frag.replace('vec3 totalEmissiveRadiance = emissive;', 'vec3 totalEmissiveRadiance = heroEmissive[surface];');
    };
    // Each palette has a different sampler/slot layout. The renderer reclaims its
    // program when this rig is disposed, including on switches to Hero Studio.
    material.customProgramCacheKey = () => material.uuid;
    return material;
  }
}
