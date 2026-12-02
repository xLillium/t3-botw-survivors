import * as THREE from 'three';

export interface DepthSharedUniforms {
  tDepth: THREE.IUniform<THREE.DepthTexture | null>;
  uResolution: THREE.IUniform<THREE.Vector2>;
  uCameraNear: THREE.IUniform<number>;
  uCameraFar: THREE.IUniform<number>;
  uHasDepth: THREE.IUniform<number>;
}

export function makeDepthUniforms(depthShared?: DepthSharedUniforms | null): DepthSharedUniforms {
  return depthShared ?? {
    tDepth: new THREE.Uniform(null),
    uResolution: new THREE.Uniform(new THREE.Vector2(1, 1)),
    uCameraNear: new THREE.Uniform(0.1),
    uCameraFar: new THREE.Uniform(1000),
    uHasDepth: new THREE.Uniform(0),
  };
}

export const DEPTH_FADE_GLSL = /* glsl */ `
  uniform sampler2D tDepth;
  uniform vec2 uResolution;
  uniform float uCameraNear;
  uniform float uCameraFar;
  uniform float uHasDepth;

  float linearizeSceneDepth(float z) {
    float nearZ = max(uCameraNear, 0.0001);
    float farZ = max(uCameraFar, nearZ);
    return nearZ * farZ / max(mix(farZ, nearZ, clamp(z, 0.0, 1.0)), 0.0001);
  }

  float getSceneDepthDiff() {
    if (uHasDepth < 0.5) return 99.0;
    vec2 suv = clamp(gl_FragCoord.xy / max(uResolution, vec2(1.0)), vec2(0.001), vec2(0.999));
    return max(0.0, linearizeSceneDepth(texture2D(tDepth, suv).r) - linearizeSceneDepth(gl_FragCoord.z));
  }
`;

/** Fade translucent geometry at the lens, including long triangles that straddle the near plane.
 * For a perspective projection, reciprocal fragment W is distance along the camera's view axis.
 * This works for billboards and GPU-deformed instances without a vertex varying or a depth texture.
 */
export function fadeNearLens(material: THREE.Material): void {
  if (!material.transparent) return;
  const compile = material.onBeforeCompile.bind(material);
  const cacheKey = material.customProgramCacheKey() + '/lens-fade';
  material.customProgramCacheKey = () => cacheKey;
  material.onBeforeCompile = (shader, renderer) => {
    compile(shader, renderer);
    shader.fragmentShader = `#define main shadeEffect
` + shader.fragmentShader + `
      #undef main
      void main() {
        float depth = 1.0 / max(gl_FragCoord.w, 0.00001);
        if (depth <= 2.0) discard;
        shadeEffect();
        gl_FragColor.a *= smoothstep(2.0, 4.0, depth);
      }`;
  };
}
