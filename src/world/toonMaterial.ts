import { createBotwToonMaterial, type BotwToonOptions } from '../utils/toonMaterial';

/** Creature lighting is shared by the skinned bosses and the baked swarm surfaces. */
export function createEnemyToonMaterial(options: BotwToonOptions) {
  const material = createBotwToonMaterial(options);
  material.userData.palette = options;
  const compile = material.onBeforeCompile.bind(material);
  const key = material.customProgramCacheKey() + '/creature-sun';
  material.customProgramCacheKey = () => key;
  material.onBeforeCompile = (shader, renderer) => {
    compile(shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      #if NUM_DIR_LIGHTS > 0
        vec3 sun = directionalLights[0].direction;
      #else
        vec3 sun = viewMatrix[1].xyz;
      #endif
      float incidence = dot(normal, sun);
      float lit = smoothstep(0.17, 0.29, incidence);
      float crest = smoothstep(0.67, 0.77, incidence);
      vec3 pigment = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
      pigment *= mix(vec3(0.68,0.78,0.99), vec3(1.20,1.05,0.87), lit);
      pigment += diffuseColor.rgb * crest * vec3(0.24,0.15,0.065);
      // Narrow grazing highlights on the illuminated side. Recesses keep their ink value.
      float edge = pow(max(0.0001,1.0-ndv), uRimPower) * smoothstep(-0.05,0.55,incidence);
      vec3 gold = mix(uRimColor, vec3(1.0,0.72,0.36), 0.5);
      vec3 rimHue = mix(gold, vec3(1.7,0.095,0.12), uClimax);
      outgoingLight = pigment / max(1.0,max(pigment.r,max(pigment.g,pigment.b)))
                    + rimHue * edge * (uRimStrength + uClimax*uClimaxRimBoost)
                    + totalEmissiveRadiance;
      #include <opaque_fragment>`);
  };
  return material;
}
