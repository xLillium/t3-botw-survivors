import * as THREE from 'three';

/**
 * Parametric motion-aligned 3D VFX geometries and NaN-safe BotW cel-shaded
 * ShaderMaterial factories for projectiles, slashes, explosions, smoke puffs,
 * skyfall lances, and purification pillars.
 */

export function createCrescentSlashGeometry(
  radius = 1.15,
  width = 0.68,
  arcSpan = Math.PI * 0.92,
  bankAngle = 0.22,
  segsU = 40,
  segsV = 4,
): THREE.BufferGeometry {
  // Centered around local +Z (theta = 0 -> (0, 0, +radius)) so rotation.y = atan2(dx, dz) aligns apex forward!
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iu = 0; iu <= segsU; iu++) {
    const u = iu / segsU; // 0 = left tip, 0.5 = forward apex (+Z), 1 = right tip
    const theta = (u - 0.5) * arcSpan;
    const centerDist = Math.abs(u * 2.0 - 1.0); // 0 at apex, 1 at tips
    const taper = Math.max(0.02, 1.0 - Math.pow(centerDist, 1.85));

    const rMid = radius * (1.0 - centerDist * centerDist * 0.14);
    const cx = Math.sin(theta) * rMid;
    const cz = Math.cos(theta) * rMid - radius * 0.45;
    const cy = Math.cos(centerDist * Math.PI * 0.5) * 0.06;

    const radX = Math.sin(theta);
    const radZ = Math.cos(theta);
    const cosB = Math.cos(bankAngle);
    const sinB = Math.sin(bankAngle);

    const halfW = width * 0.5 * taper;
    for (let iv = 0; iv <= segsV; iv++) {
      const v = iv / segsV; // v = 0 inner trailing edge, v = 1 outer leading edge!
      const off = (v - 0.5) * 2.0 * halfW;
      positions.push(
        cx + radX * cosB * off,
        cy + sinB * off,
        cz + radZ * cosB * off,
      );
      uvs.push(u, v);
    }
  }

  const stride = segsV + 1;
  for (let iu = 0; iu < segsU; iu++) {
    for (let iv = 0; iv < segsV; iv++) {
      const a = iu * stride + iv;
      const b = a + 1;
      const c = (iu + 1) * stride + iv;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function createCycloneRibbonGeometry(
  radiusStart = 0.72,
  radiusEnd = 1.05,
  height = 0.62,
  turns = 1.65,
  width = 0.28,
  segsU = 56,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iu = 0; iu <= segsU; iu++) {
    const u = iu / segsU;
    const theta = u * Math.PI * 2 * turns;
    const r = radiusStart + (radiusEnd - radiusStart) * u;
    const y = u * height + 0.08;
    const taper = Math.sin(u * Math.PI);
    const halfW = width * 0.5 * (0.25 + 0.75 * taper);

    const cx = Math.cos(theta) * r;
    const cz = Math.sin(theta) * r;
    const nx = Math.cos(theta) * 0.35;
    const nz = Math.sin(theta) * 0.35;

    positions.push(cx - nx * halfW, y - halfW, cz - nz * halfW);
    positions.push(cx + nx * halfW, y + halfW, cz + nz * halfW);
    uvs.push(u, 0, u, 1);
  }

  for (let iu = 0; iu < segsU; iu++) {
    const a = iu * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, c, b, b, c, d);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function createPolarCuppedRingGeometry(
  innerR = 0.0,
  outerR = 1.0,
  thetaSegs = 56,
  radSegs = 6,
  cupHeight = 0.14,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let ir = 0; ir <= radSegs; ir++) {
    const v = ir / radSegs;
    const r = innerR + (outerR - innerR) * v;
    const y = 0.03 + cupHeight * v * v;
    for (let it = 0; it <= thetaSegs; it++) {
      const u = it / thetaSegs;
      const ang = u * Math.PI * 2;
      positions.push(Math.cos(ang) * r, y, Math.sin(ang) * r);
      uvs.push(u, v);
    }
  }

  const stride = thetaSegs + 1;
  for (let ir = 0; ir < radSegs; ir++) {
    for (let it = 0; it < thetaSegs; it++) {
      const a = ir * stride + it;
      const b = a + 1;
      const c = (ir + 1) * stride + it;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function createExplosionDomeGeometry(
  radius = 1.0,
  segsW = 32,
  segsH = 18,
): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(radius, segsW, segsH, 0, Math.PI * 2, 0, Math.PI * 0.52);
  return geo;
}

export function createBoomerangBladeGeometry(): THREE.BufferGeometry {
  // Stylized V-curved Hylian Gale Boomerang
  const shape = new THREE.Shape();
  shape.moveTo(0, 0.14);
  shape.quadraticCurveTo(0.32, 0.12, 0.54, -0.24);
  shape.quadraticCurveTo(0.58, -0.32, 0.46, -0.34);
  shape.quadraticCurveTo(0.22, -0.06, 0, -0.04);
  shape.quadraticCurveTo(-0.22, -0.06, -0.46, -0.34);
  shape.quadraticCurveTo(-0.58, -0.32, -0.54, -0.24);
  shape.quadraticCurveTo(-0.32, 0.12, 0, 0.14);

  const extruded = new THREE.ExtrudeGeometry(shape, {
    depth: 0.045,
    bevelEnabled: true,
    bevelThickness: 0.02,
    bevelSize: 0.02,
    bevelSegments: 1,
  });
  extruded.rotateX(Math.PI * 0.5);
  extruded.center();
  const faceted = extruded.toNonIndexed();
  extruded.dispose();
  faceted.computeVertexNormals();
  return faceted;
}

export function createChakramBladeGeometry(): THREE.BufferGeometry {
  // 8-point Zonai/Sheikah Sun-Chakram ring blade
  const outer = new THREE.Shape();
  const teeth = 8;
  for (let i = 0; i < teeth * 2; i++) {
    const a = (i / (teeth * 2)) * Math.PI * 2;
    const r = i % 2 === 0 ? 0.62 : 0.46;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) outer.moveTo(x, y);
    else outer.lineTo(x, y);
  }
  outer.closePath();

  const hole = new THREE.Path();
  hole.absarc(0, 0, 0.28, 0, Math.PI * 2, true);
  outer.holes.push(hole);

  const extruded = new THREE.ExtrudeGeometry(outer, {
    depth: 0.04,
    bevelEnabled: true,
    bevelThickness: 0.02,
    bevelSize: 0.02,
    bevelSegments: 1,
  });
  extruded.rotateX(Math.PI * 0.5);
  extruded.center();
  const faceted = extruded.toNonIndexed();
  extruded.dispose();
  faceted.computeVertexNormals();
  return faceted;
}

export function createCeramicShardGeometry(): THREE.BufferGeometry {
  const base = new THREE.TetrahedronGeometry(0.16, 0);
  base.scale(1.25, 0.45, 0.95);
  const faceted = base.toNonIndexed();
  base.dispose();
  faceted.computeVertexNormals();
  return faceted;
}

// ============================================================================
// NaN-Safe Stylized BotW VFX Shaders
// ============================================================================

export function createWindSlashMaterial(
  coreColorHex: string,
  bodyColorHex: string,
  rimColorHex: string,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uCoreColor: { value: new THREE.Color(coreColorHex) },
      uBodyColor: { value: new THREE.Color(bodyColorHex) },
      uRimColor: { value: new THREE.Color(rimColorHex) },
      uTime: { value: 0 },
      uOpacity: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform vec3 uCoreColor;
      uniform vec3 uBodyColor;
      uniform vec3 uRimColor;
      uniform float uTime;
      uniform float uOpacity;

      void main() {
        // vUv.x = [0..1] along crescent arc, vUv.y = [0..1] trailing -> leading outer edge
        float arcMask = sin(clamp(vUv.x, 0.0, 1.0) * 3.14159265);
        float tipFade = pow(max(0.0001, arcMask), 0.75);

        // Bright white-hot leading edge at vUv.y -> 1.0, swirling wind wisps in wake
        float leadEdge = smoothstep(0.68, 0.96, vUv.y) * (1.0 - smoothstep(0.93, 1.0, vUv.y));
        float bodyBand = smoothstep(0.15, 0.72, vUv.y) * (1.0 - smoothstep(0.88, 1.0, vUv.y));
        float wisp = sin(vUv.x * 26.0 - uTime * 18.0 + vUv.y * 9.0) * 0.5 + 0.5;
        float wispStreaks = smoothstep(0.52, 0.88, wisp) * smoothstep(0.0, 0.65, vUv.y) * 0.55;

        vec3 col = mix(uRimColor, uBodyColor, smoothstep(0.2, 0.7, vUv.y));
        col = mix(col, uCoreColor, clamp(leadEdge * 1.35, 0.0, 1.0));

        float alpha = (leadEdge * 1.15 + bodyBand * 0.68 + wispStreaks) * tipFade * uOpacity;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
      }
    `,
  });
}

export function createExplosionDomeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uHotColor: { value: new THREE.Color('#fff7cc') },
      uMidColor: { value: new THREE.Color('#ff6b1a') },
      uDarkColor: { value: new THREE.Color('#3a1c1a') },
      uProgress: { value: 0 },
      uSeed: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      varying vec3 vObjPos;
      uniform float uProgress;
      uniform float uSeed;

      void main() {
        vUv = uv;
        vObjPos = position;
        // Billowing cel-shaded lobe displacement
        float billow = sin(position.x * 6.0 + uSeed) * cos(position.z * 6.0 - uSeed) * 0.14
                     + sin(position.y * 8.0 + uProgress * 5.0) * 0.08;
        vec3 displaced = position + normalize(normal + vec3(1e-5)) * billow * (0.4 + uProgress * 0.8);
        vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
        vNormalV = normalize(normalMatrix * normal + vec3(1e-5));
        vViewDir = normalize(-mvPos.xyz + vec3(1e-5));
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      varying vec3 vObjPos;
      uniform vec3 uHotColor;
      uniform vec3 uMidColor;
      uniform vec3 uDarkColor;
      uniform float uProgress;
      uniform float uSeed;

      float hash3(vec3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.yzx + 33.33);
        return fract((p.x + p.y) * p.z);
      }

      void main() {
        float prog = clamp(uProgress, 0.0, 1.0);
        vec3 n = normalize(vNormalV + vec3(1e-5));
        vec3 v = normalize(vViewDir + vec3(1e-5));
        float ndotv = clamp(abs(dot(n, v)), 0.0, 1.0);

        // Procedural cellular smoke/flame breakup for authentic BotW cel-explosion dissolve
        float cell = sin(vObjPos.x * 7.5 + uSeed) * cos(vObjPos.z * 7.5 - uSeed * 1.3) * 0.25
                   + sin((vObjPos.y + prog * 1.4) * 9.0) * 0.25 + 0.5;
        float fine = hash3(floor(vObjPos * 10.0 + uSeed)) * 0.18;
        float density = cell * 0.82 + fine + ndotv * 0.28;

        // Dissolve threshold rises with uProgress
        float threshold = smoothstep(0.18, 0.98, prog) * 1.08;
        if (density < threshold) discard;

        // Crisp 3-step cel-shaded thermal color ramp: dark smoke rim -> fiery mid -> blazing hot core
        float edgeDist = density - threshold;
        float hotMask = step(0.24, edgeDist) * (1.0 - smoothstep(0.0, 0.55, prog));
        float midMask = step(0.08, edgeDist) * (1.0 - smoothstep(0.45, 0.92, prog));

        vec3 col = uDarkColor;
        col = mix(col, uMidColor, midMask);
        col = mix(col, uHotColor, hotMask);

        // Glowing hot erosion rim right along the dissolve cut
        float cutGlow = 1.0 - smoothstep(0.0, 0.09, edgeDist);
        col += uMidColor * cutGlow * (1.2 - prog * 0.8);

        float baseFade = smoothstep(0.0, 0.14, vUv.y);
        gl_FragColor = vec4(col, clamp(baseFade * (1.0 - prog * 0.35), 0.0, 1.0));
      }
    `,
  });
}

export function createCelSmokePuffMaterial(): THREE.ShaderMaterial {
  // Signature Zelda swirling violet-and-gold cel-shaded defeat smoke puff!
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uCoreColor: { value: new THREE.Color('#ffd466') },
      uMidColor: { value: new THREE.Color('#9c3587') },
      uDarkColor: { value: new THREE.Color('#3b1747') },
      uProgress: { value: 0 },
      uSeed: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      varying vec3 vPos;
      uniform float uProgress;
      uniform float uSeed;
      void main() {
        vPos = position;
        float puff = sin(position.x * 5.0 + uSeed) * cos(position.y * 5.0 - uSeed) * 0.12;
        vec3 p = position + normalize(normal + vec3(1e-5)) * puff;
        vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
        vNormalV = normalize(normalMatrix * normal + vec3(1e-5));
        vViewDir = normalize(-mvPos.xyz + vec3(1e-5));
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      varying vec3 vPos;
      uniform vec3 uCoreColor;
      uniform vec3 uMidColor;
      uniform vec3 uDarkColor;
      uniform float uProgress;
      uniform float uSeed;

      void main() {
        float prog = clamp(uProgress, 0.0, 1.0);
        vec3 n = normalize(vNormalV + vec3(1e-5));
        vec3 v = normalize(vViewDir + vec3(1e-5));
        float ndotv = clamp(dot(n, v), 0.0, 1.0);

        // Swirling Wind-Waker / BotW spiral curl pattern
        float ang = atan(vPos.y, vPos.x);
        float rad = length(vPos.xy);
        float spiral = sin(ang * 3.0 + rad * 7.5 - prog * 5.5 + uSeed) * 0.5 + 0.5;
        float density = ndotv * 0.65 + spiral * 0.45;

        float cut = smoothstep(0.12, 0.98, prog) * 1.06;
        if (density < cut) discard;

        // Cel-stepped violet smoke + warm sunlit golden rim
        float rim = smoothstep(0.55, 0.18, ndotv);
        float band = step(0.52, density);
        vec3 col = mix(uDarkColor, uMidColor, band);
        col = mix(col, uCoreColor, clamp(rim * (1.0 - prog * 0.6) + (1.0 - smoothstep(0.0, 0.18, prog)) * 0.65, 0.0, 1.0));

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

export function createShockwaveRingMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uColor: { value: new THREE.Color('#4ef5d8') },
      uProgress: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform vec3 uColor;
      uniform float uProgress;
      void main() {
        float prog = clamp(uProgress, 0.0, 1.0);
        // Sharp leading outer shock lip + soft trailing wake
        float ring = smoothstep(0.35, 0.88, vUv.y) * smoothstep(1.0, 0.90, vUv.y);
        float streaks = 0.72 + 0.28 * sin(vUv.x * 50.265 + prog * 8.0);
        float fade = pow(max(0.0001, 1.0 - prog), 1.35);
        float alpha = ring * streaks * fade;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(uColor, clamp(alpha, 0.0, 1.0));
      }
    `,
  });
}

export function createGroundDecalMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color('#221814') },
      uGlowColor: { value: new THREE.Color('#ff7b29') },
      uIsRune: { value: 0.0 },
      uProgress: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vXZ;
      void main() {
        vXZ = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vXZ;
      uniform vec3 uColor;
      uniform vec3 uGlowColor;
      uniform float uIsRune;
      uniform float uProgress;

      void main() {
        float r = length(vXZ);
        if (r > 1.0) discard;
        float prog = clamp(uProgress, 0.0, 1.0);
        float ang = atan(vXZ.x, vXZ.y);

        if (uIsRune > 0.5) {
          // Glowing Hylian/Sheikah impact rune circle (for skyfall_strike, shrine, level_up)
          float outer = smoothstep(0.055, 0.012, abs(r - 0.92));
          float inner = smoothstep(0.045, 0.012, abs(r - 0.56));
          float star = smoothstep(0.05, 0.01, abs(r - (0.56 + 0.34 * abs(cos(ang * 3.0)))));
          float fade = 1.0 - smoothstep(0.35, 1.0, prog);
          float alpha = (outer * 0.9 + inner * 0.75 + star * 0.65) * fade;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(uGlowColor, clamp(alpha, 0.0, 1.0));
        } else {
          // Painterly blast scorch mark + cooling ember cracks
          float jagged = 0.84 + 0.14 * sin(ang * 9.0) + 0.08 * cos(ang * 15.0);
          float mask = 1.0 - smoothstep(jagged * 0.55, jagged, r);
          float emberRim = smoothstep(jagged * 0.4, jagged * 0.75, r) * mask * (1.0 - smoothstep(0.0, 0.42, prog));
          float fade = 1.0 - smoothstep(0.55, 1.0, prog);
          vec3 col = mix(uColor, uGlowColor, emberRim * 0.85);
          float alpha = mask * 0.68 * fade;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
        }
      }
    `,
  });
}

export function createLightPillarMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uColor: { value: new THREE.Color('#ffe680') },
      uCoreColor: { value: new THREE.Color('#ffffff') },
      uProgress: { value: 0 },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalV = normalize(normalMatrix * normal + vec3(1e-5));
        vViewDir = normalize(-mvPos.xyz + vec3(1e-5));
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      uniform vec3 uColor;
      uniform vec3 uCoreColor;
      uniform float uProgress;
      uniform float uTime;

      void main() {
        float prog = clamp(uProgress, 0.0, 1.0);
        float centerCyl = pow(max(0.0001, abs(dot(normalize(vNormalV + vec3(1e-5)), normalize(vViewDir + vec3(1e-5))))), 1.5);
        float vFade = smoothstep(0.0, 0.08, vUv.y) * pow(max(0.0001, 1.0 - vUv.y), 1.25);
        float ribbons = 0.68 + 0.32 * sin(vUv.x * 37.699 - uTime * 8.0 + vUv.y * 10.0);
        float env = smoothstep(0.0, 0.08, prog) * pow(max(0.0001, 1.0 - prog), 1.2);

        vec3 col = mix(uColor, uCoreColor, pow(max(0.0001, centerCyl), 2.2) * 0.75);
        float alpha = centerCyl * vFade * ribbons * env * 1.15;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
      }
    `,
  });
}
