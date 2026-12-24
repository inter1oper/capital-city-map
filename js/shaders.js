// GLSL shared by everything in the scene: light, shadow, sky, haze, tone curve, and the materials built from it.
import * as THREE from '../vendor/three/three.module.js';
import { quality } from './config.js';

export const DEPTH_LOW = -20;       // metres: range of the water depth stored in a terrain vertex
export const DEPTH_HIGH = 60;

// One set of uniforms, referenced by every material. sky.js and main.js write to it.
export const shared = {
  uEye: { value: new THREE.Vector3() },
  uTime: { value: 0 },
  uLightDir: { value: new THREE.Vector3(0, 1, 0) },   // towards the sun, or the moon at night
  uLight: { value: new THREE.Color() },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSkyUp: { value: new THREE.Color() },
  uSkyLow: { value: new THREE.Color() },             // at the horizon on the sun's side
  uSkyFar: { value: new THREE.Color() },             // at the horizon opposite the sun
  uGlow: { value: new THREE.Color() },
  uFillUp: { value: new THREE.Color() },
  uFillDown: { value: new THREE.Color() },
  uHaze: { value: new THREE.Vector2(1 / 44000, 1300) },   // per metre at sea level, height over which it thins out
  uExposure: { value: 1 },
  uNight: { value: 0 },
  uNoise: { value: null },
  uShadowMap: { value: null },
  uShadowMatrix: { value: new THREE.Matrix4() },
  uShadow: { value: new THREE.Vector4(0, 1, 1, 1 / quality.shadowMap) },  // strength, normal offset m, softness, texel
  uSeaLevel: { value: 0.3 },
  uRelief: { value: 1 },                     // slope gain, so that hills still read from high up
  uUpright: { value: 1 },                    // 1: buildings and trees stand, 0: flat for the plan view
  uBuildingRange: { value: new THREE.Vector2(quality.buildingRange * 0.8, quality.buildingRange) },
  uFarRange: { value: new THREE.Vector2(quality.farRange * 0.7, quality.farRange) },
  uTreesOn: { value: 1 },
  uTreeRange: { value: new THREE.Vector2(quality.treeRange * 0.7, quality.treeRange) },
};

const COMMON = /* glsl */`
precision highp float;
precision highp sampler2DShadow;
uniform vec3 uEye, uLightDir, uLight, uSunDir, uSkyUp, uSkyLow, uSkyFar, uGlow, uFillUp, uFillDown;
uniform vec2 uHaze;
uniform float uTime, uExposure, uNight, uSeaLevel, uRelief, uUpright;
uniform sampler2D uNoise;            // rg: small waves as a slope, b: soft clouds, a: fine grain

// The pictures are drawn as a map shows the ground, in full light; as a surface that the sun then lights they must be
// darker. The tone curve pushes greens towards lime, so grass and leaves lose some colour first.
vec3 asGround(vec3 c) {
  float leaf = smoothstep(0.02, 0.30, (c.g - max(c.r, c.b)) / max(c.g, 0.01));
  vec3 g = pow(c, vec3(1.18)) * 0.70;
  vec3 dull = mix(vec3(dot(g, vec3(0.30, 0.60, 0.10))), g, 0.76) * vec3(0.86, 0.87, 0.94);
  return mix(g, dull, leaf);
}

float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
`;

const LIGHT = /* glsl */`
uniform sampler2DShadow uShadowMap;
uniform mat4 uShadowMatrix;
uniform vec4 uShadow;

vec3 skyColour(vec3 d) {
  float up = clamp(d.y, 0.0, 1.0);
  float side = dot(d.xz, uSunDir.xz) / max(length(d.xz) * length(uSunDir.xz), 0.0001);
  vec3 low = mix(uSkyFar, uSkyLow, smoothstep(-0.75, 0.95, side));
  vec3 c = mix(uSkyUp, low, pow(1.0 - up, 5.0));
  float s = max(dot(d, uSunDir), 0.0);
  return c + uGlow * (pow(s, 5.0) * 0.28 * (1.0 - up) + pow(s, 48.0) * 0.45);
}

vec3 haze(vec3 colour, vec3 p) {
  vec3 v = p - uEye;
  float d = length(v);
  float a = exp(-max(uEye.y, 0.0) / uHaze.y);
  float b = exp(-max(p.y, 0.0) / uHaze.y);
  float mean = abs(v.y) < 2.0 ? a : (a - b) * uHaze.y / v.y;
  float f = 1.0 - exp(-uHaze.x * d * mean);
  vec3 flatDir = normalize(vec3(v.x, 0.012 * d, v.z));
  return mix(colour, skyColour(flatDir), f);
}

// Slow shadows of clouds on the land.
float cloudShade(vec2 p) {
  float c = texture2D(uNoise, p / 21000.0 + uTime * vec2(0.00042, 0.00016)).b;
  c = 0.65 * c + 0.35 * texture2D(uNoise, p / 7300.0 + uTime * vec2(0.0007, 0.0001)).b;
  return 1.0 - 0.42 * smoothstep(0.52, 0.72, c);
}

float sunlight(vec3 p, vec3 n) {
  float open = cloudShade(p.xz);
  if (uShadow.x <= 0.0) return open;
  vec3 s = (uShadowMatrix * vec4(p + n * uShadow.y, 1.0)).xyz * 0.5 + 0.5;
  float edge = max(abs(s.x - 0.5), abs(s.y - 0.5)) * 2.0;
  if (edge >= 1.0 || s.z >= 1.0) return open;
  float a = hash(gl_FragCoord.xy) * 6.283;
  vec2 r = vec2(cos(a), sin(a)) * uShadow.z * uShadow.w;
  float lit = texture(uShadowMap, vec3(s.xy + r, s.z));
  lit += texture(uShadowMap, vec3(s.xy - r, s.z));
  lit += texture(uShadowMap, vec3(s.xy + vec2(-r.y, r.x), s.z));
  lit += texture(uShadowMap, vec3(s.xy + vec2(r.y, -r.x), s.z));
  return open * mix(1.0, lit * 0.25, uShadow.x * (1.0 - smoothstep(0.8, 1.0, edge)));
}

vec3 shade(vec3 albedo, vec3 n, float sun, float open) {
  vec3 fill = mix(uFillDown, uFillUp, n.y * 0.5 + 0.5) * open;
  return albedo * (uLight * max(dot(n, uLightDir), 0.0) * sun + fill);
}

vec4 finish(vec3 c) {
  c *= uExposure;
  c = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
  c = pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2));
  return vec4(c + (hash(gl_FragCoord.xy + 7.0) - 0.5) / 255.0, 1.0);
}

// Water: the sky mirrored in waves, over what the light brings back from below. Waves that are finer than a pixel do not
// tilt the mirror one by one: they widen the reflection of the sun and dull that of the sky (after Bruneton and others,
// "Real-time realistic ocean lighting").
vec3 waterColour(vec3 p, float depth, vec3 bed) {
  vec3 toEye = uEye - p;
  float d = length(toEye);
  vec3 view = toEye / d;
  vec2 q = p.xz;
  float t = uTime;
  vec2 q2 = mat2(0.788, 0.616, -0.616, 0.788) * q;
  vec2 q3 = mat2(0.268, -0.963, 0.963, 0.268) * q;
  // Gusts lie on the water in long streaks across the wind's way.
  float gust = texture2D(uNoise, q2 / vec2(9100.0, 2700.0) + t * vec2(0.0003, 0.0011)).b * 0.6
    + texture2D(uNoise, q2 / vec2(2300.0, 760.0) + t * vec2(0.0008, 0.0021)).b * 0.4;
  gust = smoothstep(0.30, 0.70, gust);
  float fine = 1.0 - smoothstep(200.0, 1500.0, d);
  float middle = 1.0 - smoothstep(700.0, 4200.0, d);
  float sheltered = smoothstep(0.2, 6.0, depth);
  vec2 w = (texture2D(uNoise, q / 47.0 + t * vec2(0.013, 0.008)).rg - 0.5) * 0.30 * fine;
  w += (texture2D(uNoise, q3 / 131.0 + t * vec2(-0.006, 0.007)).rg - 0.5) * 0.22 * middle;
  w *= (0.45 + 0.75 * gust) * (0.5 + 0.5 * sheltered);
  vec3 n = normalize(vec3(w.x, 1.0, w.y));
  float spread = mix(0.17, 0.05, middle * 0.5 + fine * 0.5) * (0.72 + 0.45 * gust);     // of the slopes left out

  float facing = max(dot(n, view), 0.02);
  float fresnel = 0.02 + 0.98 * pow(1.0 - facing, 5.0 * exp(-2.69 * spread)) / (1.0 + 22.7 * pow(spread, 1.5));
  vec3 r = reflect(-view, n);
  r = normalize(vec3(r.x, abs(r.y) + spread * 1.1, r.z));
  vec3 mirror = skyColour(r);

  float sun = mix(1.0, cloudShade(q), 0.45 * (1.0 - smoothstep(12000.0, 40000.0, d)));
  vec3 lightIn = uLight * max(uLightDir.y, 0.0) * sun + uFillUp;
  // Red is lost first on the way down, so shallows go from sand over green to blue.
  vec3 clear = exp(-max(depth, 0.0) * vec3(0.62, 0.21, 0.17));
  vec3 body = (asGround(bed) * 0.9 * clear + vec3(0.0075, 0.034, 0.050) * (1.0 - clear)) * lightIn;

  vec3 h = normalize(uLightDir + view);
  float tilt = max(dot(h, n), 0.001);
  float slope2 = (1.0 - tilt * tilt) / (tilt * tilt);
  float s2 = spread * spread;
  float mirrored = 0.02 + 0.98 * pow(1.0 - max(dot(h, view), 0.0), 5.0);
  float glint = exp(-slope2 / (2.0 * s2)) / (2.0 * s2) * mirrored / (4.0 * max(facing, 0.12) * pow(max(tilt, 0.3), 4.0));
  glint *= glint / (glint + 0.35);       // without the wide faint skirt, which reads as fog on the water
  return mix(body, mirror, fresnel) + uLight * min(glint, 4.0) * 0.75 * step(0.0, uLightDir.y);
}
`;

const TERRAIN_VERTEX = COMMON + /* glsl */`
attribute vec4 aGrid;      // column, row, skirt
attribute vec4 aHeight;    // ground here, ground on the parent tile, water depth here, on the parent tile
attribute vec4 aSlope;     // rise per metre east and south, here and on the parent tile, over 4
uniform vec4 uTile;        // west edge, north edge, size, skirt length
uniform vec2 uHeights;     // lowest ground, range
uniform float uMorph;      // 0: the shape of the parent tile, 1: its own
varying vec3 vPos;
varying vec2 vUv;
varying vec2 vSlope;
varying float vDepth;
void main() {
  vUv = aGrid.xy / 128.0;
  float ground = mix(aHeight.y, aHeight.x, uMorph) * uHeights.y + uHeights.x;
  vDepth = mix(aHeight.w, aHeight.z, uMorph) * ${(DEPTH_HIGH - DEPTH_LOW).toFixed(1)} + ${DEPTH_LOW.toFixed(1)};
  vSlope = mix(aSlope.zw, aSlope.xy, uMorph) * 4.0;
  float y = ground + max(vDepth, 0.0);
  if (aGrid.z > 0.5) y = max(y - uTile.w, min(y, uSeaLevel));
  vPos = vec3(uTile.x + vUv.x * uTile.z, y, uTile.y + vUv.y * uTile.z);
  gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
}`;

const TERRAIN_FRAGMENT = COMMON + LIGHT + /* glsl */`
uniform sampler2D uMap, uParentMap;
uniform vec2 uTreeRange;
uniform float uTreesOn;
uniform vec2 uParentCorner;
uniform vec4 uTile;
uniform float uMorph;
varying vec3 vPos;
varying vec2 vUv;
varying vec2 vSlope;
varying float vDepth;
void main() {
  vec3 ground = texture2D(uMap, vUv).rgb;
  if (uMorph < 1.0) ground = mix(texture2D(uParentMap, vUv * 0.5 + uParentCorner).rgb, ground, uMorph);
  float d = distance(uEye, vPos);
  // Close by, a pixel of the picture covers many on the screen: sharpen the edges of roads and paths.
  float zoomed = 1.0 - smoothstep(0.25, 0.9, fwidth(vUv.x) * 512.0 + fwidth(vUv.y) * 512.0);
  if (zoomed > 0.0) {
    // The colour itself comes from a softer picture, because the files keep it in blocks.
    const vec3 grey = vec3(0.3, 0.6, 0.1);
    float bright = dot(ground, grey);
    vec3 even = textureLod(uMap, vUv, 1.3).rgb;
    ground = mix(ground, even * bright / max(dot(even, grey), 0.004), zoomed);
    float around = dot(textureLod(uMap, vUv, 2.0).rgb, grey);
    ground *= clamp(1.0 + (1.0 - around / max(bright, 0.004)) * 0.85 * zoomed, 0.5, 1.6);
  }
  // Carriageways are a middle grey, their walks a light one. Cut at the value in between, the edge of a street stays
  // sharp however large the picture is drawn. Roofs in the picture are grey as well, so this ends where houses do.
  vec3 seen = sqrt(ground);
  float grey = max(max(seen.r, seen.g), seen.b) - min(min(seen.r, seen.g), seen.b);
  float light = dot(seen, vec3(0.333));
  float soft = max(fwidth(light), 0.012);
  float street = (1.0 - smoothstep(0.545 - soft, 0.545 + soft, light)) * smoothstep(0.33, 0.37, light)
    * (1.0 - smoothstep(0.034, 0.058, grey)) * (1.0 - smoothstep(2400.0, 6000.0, d));
  vec3 colour;
  // The samples give the water's level every 8 m or more; the picture knows the bank to 2 m, and brooks too narrow
  // for the samples. Painted water is far bluer than it is red, which nothing else on the ground is.
  float painted = smoothstep(1.22, 1.55, ground.b / max(ground.r, 0.002));
  float edge = max(fwidth(vDepth), 0.02);
  float level = smoothstep(-edge, edge, vDepth);
  float wet = mix(painted, level, vDepth > 0.0 ? smoothstep(0.3, 1.0, vDepth) : smoothstep(0.8, 3.0, -vDepth));
  if (vDepth < -3.0) wet = painted * (1.0 - smoothstep(0.03, 0.12, length(vSlope)));
  if (wet < 1.0) {
    float near = 1.0 - smoothstep(250.0, 1500.0, d);
    vec4 grain = texture2D(uNoise, vPos.xz / 23.0);
    vec4 patches = texture2D(uNoise, vPos.xz / 310.0);
    vec3 albedo = asGround(ground);
    // Crowns are painted in the picture as well. Where trees stand, the ground between them is grass or what lies around.
    float crown = (1.0 - smoothstep(0.36, 0.45, seen.g)) * smoothstep(0.03, 0.07, seen.g - max(seen.r, seen.b));
    albedo = mix(albedo, max(vec3(0.105, 0.128, 0.050), asGround(textureLod(uMap, vUv, 4.0).rgb)), crown * 0.6 * uTreesOn * (1.0 - smoothstep(uTreeRange.x, uTreeRange.y, d)));
    albedo = mix(albedo, vec3(0.058, 0.064, 0.074), street * 0.88);
    albedo *= 1.0 + near * (1.0 - 0.6 * street) * ((grain.a - 0.5) * 0.6 + (grain.b - 0.5) * 0.45) + (patches.b - 0.5) * 0.16;
    vec3 n = normalize(vec3(-vSlope.x * uRelief, 1.0, -vSlope.y * uRelief));
    colour = shade(albedo, n, sunlight(vPos, n), 1.0);
    if (uNight > 0.0) {
      // Asphalt is a middle grey. The coarse picture says whether the land around is town, and on distant tiles,
      // where streets are thinner than a pixel, that is all there is to go by.
      vec3 here = sqrt(ground);
      vec3 area = sqrt(textureLod(uMap, vUv, 4.5).rgb);
      float chroma = max(max(here.r, here.g), here.b) - min(min(here.r, here.g), here.b);
      float around = max(max(area.r, area.g), area.b) - min(min(area.r, area.g), area.b);
      float bright = dot(here, vec3(0.33));
      float asphalt = (1.0 - smoothstep(0.022, 0.05, chroma)) * smoothstep(0.34, 0.42, bright) * (1.0 - smoothstep(0.56, 0.66, bright));
      float town = 1.0 - smoothstep(0.05, 0.15, around);
      float perPixel = uTile.z / 512.0;
      float coarse = smoothstep(2.5, 14.0, perPixel);
      // A pool of light every 34 m; where a pixel holds several of them, their mean.
      vec2 lampAt = vPos.xz / 34.0;
      vec2 at = fract(lampAt) - 0.5;
      float pool = mix(0.10 + 2.1 * exp(-dot(at, at) * 16.0), 0.50, smoothstep(0.35, 1.1, max(fwidth(lampAt.x), fwidth(lampAt.y))));
      float sparkle = mix(1.0, 0.10 + 7.0 * pow(texture2D(uNoise, vPos.xz / (perPixel * 300.0)).a, 3.4), coarse);
      float lamps = mix(asphalt * (0.10 + 0.90 * town) * pool, town * (0.25 + 0.75 * asphalt) * 0.72 * sparkle, coarse);
      colour += mix(vec3(1.0, 0.50, 0.17), vec3(1.0, 0.74, 0.44), patches.a) * lamps * uNight * 0.19;
    }
  }
  if (wet > 0.0) {
    // Crowns are painted over some water, so the picture shows the bed only where it is shallow.
    float bed = max(painted, 1.0 - level) * (1.0 - smoothstep(0.4, 2.5, vDepth));
    vec3 water = waterColour(vPos, vDepth, mix(vec3(0.089, 0.162, 0.138), ground, bed));
    colour = wet < 1.0 ? mix(colour, water, wet) : water;
  }
  gl_FragColor = finish(haze(colour, vPos));
}`;

const BUILDING_VERTEX = COMMON + /* glsl */`
attribute vec4 aPlace;     // x, z in steps from the tile's centre, y and height above the foot in decimetres
attribute vec4 aLook;      // kind, tone, flags (1 big, 2 ridge), height in metres
uniform vec4 uCentre;      // centre x, centre z, metres per step, seconds since it was loaded
uniform vec2 uBuildingRange, uFarRange;
uniform float uNearSet;
varying vec3 vPos;
varying vec3 vLocal;       // position from the tile's centre, height above the foot
flat varying vec2 vCorner; // the corner both triangles of a wall end on (worker.js), so windows are counted from there
varying float vTop;
varying float vKind, vTone, vPlain;
void main() {
  vec2 local = aPlace.xy * uCentre.z;
  float above = aPlace.w * 0.1;
  float foot = aPlace.z * 0.1 - above;
  vec3 p = vec3(uCentre.x + local.x, foot + above, uCentre.y + local.y);
  float d = distance(uEye, p);
  bool big = mod(aLook.z, 2.0) > 0.5;
  float stand = 1.0;
  if (uNearSet > 0.5 && !big) stand = 1.0 - smoothstep(uBuildingRange.x, uBuildingRange.y, d);
  if (uNearSet > 0.5 && !big) stand *= smoothstep(0.0, 0.7, uCentre.w);
  if (uNearSet < 0.5) stand = (1.0 - smoothstep(uFarRange.x, uFarRange.y, d)) * smoothstep(0.0, 0.7, uCentre.w);
  stand *= uUpright;
  float lift = above > 0.0 ? above * stand + 0.35 * step(0.001, stand) : above;
  if (stand <= 0.0) lift = -3.0;
  p.y = foot + lift;
  vPos = p;
  vLocal = vec3(local.x, above, local.y);
  vCorner = local;
  vTop = aLook.w;
  vKind = aLook.x;
  vTone = aLook.y / 255.0;
  vPlain = aLook.z > 3.5 ? 1.0 : 0.0;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

const BUILDING_FRAGMENT = COMMON + LIGHT + /* glsl */`
varying vec3 vPos;
varying vec3 vLocal;
flat varying vec2 vCorner;
varying float vTop;
varying float vKind, vTone, vPlain;

vec3 wallColour(float kind, float t) {
  if (kind < 0.5) return t < 0.36 ? mix(vec3(0.30, 0.13, 0.09), vec3(0.42, 0.22, 0.15), t / 0.36)
    : t < 0.72 ? mix(vec3(0.62, 0.58, 0.49), vec3(0.74, 0.71, 0.64), (t - 0.36) / 0.36) : mix(vec3(0.36, 0.40, 0.42), vec3(0.55, 0.52, 0.42), (t - 0.72) / 0.28);
  if (kind < 1.5) return t < 0.6 ? mix(vec3(0.31, 0.13, 0.09), vec3(0.47, 0.27, 0.18), t / 0.6) : mix(vec3(0.55, 0.49, 0.38), vec3(0.66, 0.62, 0.54), (t - 0.6) / 0.4);
  if (kind < 2.5) return t < 0.55 ? mix(vec3(0.52, 0.49, 0.43), vec3(0.68, 0.65, 0.58), t / 0.55) : mix(vec3(0.20, 0.27, 0.32), vec3(0.34, 0.41, 0.45), (t - 0.55) / 0.45);
  if (kind < 3.5) return mix(vec3(0.44, 0.45, 0.44), vec3(0.62, 0.60, 0.55), t);
  if (kind < 4.5) return mix(vec3(0.68, 0.66, 0.60), vec3(0.80, 0.78, 0.73), t);
  return mix(vec3(0.46, 0.42, 0.36), vec3(0.62, 0.58, 0.51), t);
}

vec3 roofColour(float kind, float t) {
  float u = fract(t * 7.31);
  if (kind < 0.5) return mix(vec3(0.105, 0.10, 0.10), vec3(0.24, 0.19, 0.155), u);
  if (kind < 1.5) return mix(vec3(0.17, 0.165, 0.16), vec3(0.34, 0.32, 0.29), u);
  if (kind < 3.5) return mix(vec3(0.125, 0.13, 0.135), vec3(0.40, 0.39, 0.37), u * u);
  if (kind < 4.5) return mix(vec3(0.24, 0.24, 0.225), vec3(0.46, 0.44, 0.40), u);
  return mix(vec3(0.26, 0.255, 0.245), vec3(0.46, 0.44, 0.41), u);
}

void main() {
  vec3 view = vPos - uEye;
  float d = length(view);
  vec3 n = normalize(cross(dFdx(vLocal), dFdy(vLocal)));
  n = normalize(mix(vec3(0.0, 1.0, 0.0), n, uUpright));       // walls laid flat in the plan view count as roof
  float kind = floor(vKind + 0.5);
  float roof = smoothstep(0.35, 0.6, n.y);
  vec3 colour;
  vec3 lamp = vec3(0.0);
  float open = 1.0;
  if (roof > 0.5) {
    colour = roofColour(kind, vTone);
    vec4 grain = texture2D(uNoise, vLocal.xz / 19.0);
    colour *= 1.0 + (grain.b - 0.5) * 0.34 * (1.0 - smoothstep(300.0, 1800.0, d));
  } else {
    colour = wallColour(kind, vTone) * 0.88;
    // Windows: a column every 3 to 4 m along the wall, a row per storey; from far away only their mean is left.
    float storey = kind > 1.5 && kind < 2.5 ? 3.9 : kind > 2.5 ? 5.2 : 3.1;
    float column = kind > 1.5 && kind < 2.5 ? 3.0 : kind > 2.5 && kind < 3.5 ? 9.0 : 3.6;
    vec2 cell = vec2(distance(vLocal.xz, vCorner) / column, vLocal.y / storey);
    vec2 f = fract(cell);
    vec2 px = fwidth(cell);
    float detail = 1.0 - smoothstep(0.35, 0.9, max(px.x, px.y));
    vec2 size = kind > 1.5 && kind < 2.5 ? vec2(0.40, 0.34) : vec2(0.23, 0.27);
    vec2 a = smoothstep(size + px, size - px, abs(f - vec2(0.5, 0.52)));
    float share = size.x * size.y * 4.0;
    float inside = step(0.4, vLocal.y) * step(vLocal.y, vTop - 0.9) * (1.0 - vPlain);
    float pane = mix(share, a.x * a.y, detail) * inside;
    vec2 id = floor(cell) + vTone * 91.0;
    float pick = hash(id + vCorner);
    vec3 glass = mix(vec3(0.045, 0.06, 0.07), uSkyLow * 0.22, 0.5 + 0.3 * pick);
    colour = mix(colour, glass, pane * 0.82);
    colour *= mix(0.86, 1.06, smoothstep(vTop - 1.0, vTop - 0.7, vLocal.y));
    float lit = kind < 0.5 ? 0.34 : kind < 1.5 ? 0.42 : kind < 2.5 ? 0.40 : 0.16;
    lit *= 0.6 + 0.8 * fract(vTone * 17.0);
    vec3 warm = mix(vec3(1.0, 0.58, 0.24), vec3(0.95, 0.86, 0.66), fract(pick * 7.0 + (kind > 1.5 ? 0.35 : 0.0)));
    float on = step(1.0 - lit, pick) * (0.55 + 0.45 * fract(pick * 31.0));
    if (detail < 1.0) {
      // Further away a cell stands for a group of windows, wide enough to be seen, so a city keeps its sparkle at night.
      float group = exp2(ceil(max(log2(max(px.x, px.y) * 2.4), 0.0)));
      float several = hash(floor(cell / group) + vTone * 91.0 + vCorner);
      on = mix(step(1.0 - lit * 0.8, several) * (0.35 + 0.65 * fract(several * 31.0)), on, detail);
    }
    lamp = warm * pane * on * uNight * (kind > 1.5 ? 0.85 : 1.0);
    if (kind > 3.5 && kind < 4.5) lamp += vec3(1.0, 0.78, 0.48) * 0.085 * uNight * exp(-vLocal.y * 0.03);
    open = mix(0.52, 1.0, smoothstep(0.0, 9.0, vLocal.y));
    lamp += vec3(1.0, 0.56, 0.24) * 0.05 * uNight * exp(-max(vLocal.y, 0.0) * 0.22);
  }
  vec3 c = shade(colour, n, sunlight(vPos, n), open) + lamp;
  gl_FragColor = finish(haze(c, vPos));
}`;

const TREE_VERTEX = COMMON + /* glsl */`
attribute vec4 aSpot;      // x, y, z in 2 cm steps from the tile's corner, size
attribute vec4 aTint;      // ground colour, random
uniform vec4 uCorner;      // west edge, lowest tree, north edge, size gain for thinned-out lists
uniform vec2 uTreeRange;
uniform float uSnow;
varying vec3 vPos;
varying vec3 vNormal;
varying vec3 vColour;
varying float vOpen;
void main() {
  vec3 foot = vec3(uCorner.x, uCorner.y, uCorner.z) + aSpot.xyz * 0.02;
  float d = distance(uEye, foot);
  float size = aSpot.w * 0.0001 * uCorner.w * (1.0 - smoothstep(uTreeRange.x, uTreeRange.y, d)) * uUpright;
  float turn = aTint.w * 6.283;
  float tall = 0.9 + 0.5 * fract(aTint.w * 13.7);
  vec3 p = position;
  p.xz = mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * p.xz;
  vNormal = normalize(vec3(p.x, p.y / tall, p.z));
  vOpen = 0.45 + 0.55 * smoothstep(-0.8, 0.7, p.y);
  vPos = foot + vec3(p.x * 5.4, (p.y * tall + tall * 0.95) * 5.2, p.z * 5.4) * size;
  vec3 ground = pow(aTint.rgb, vec3(2.2));
  vec3 leaf = mix(vec3(0.040, 0.085, 0.022), vec3(0.105, 0.125, 0.030), fract(aTint.w * 7.3));
  leaf = mix(leaf, vec3(0.17, 0.095, 0.028), step(0.90, fract(aTint.w * 3.9)) * 0.55);
  vColour = mix(leaf, asGround(ground), 0.5);
  gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
}`;

const TREE_FRAGMENT = COMMON + LIGHT + /* glsl */`
varying vec3 vPos;
varying vec3 vNormal;
varying vec3 vColour;
varying float vOpen;
void main() {
  vec3 view = vPos - uEye;
  float d = length(view);
  view /= d;
  vec3 n = normalize(vNormal);
  // Close by, tufts of leaves break up the shape and its outline.
  float near = 1.0 - smoothstep(350.0, 1300.0, d);
  float tone = 1.0;
  if (near > 0.0) {
    // Three views along the axes, blended by the way the crown faces, so the tufts are not drawn out anywhere.
    vec3 side = pow(abs(n), vec3(3.0));
    side /= side.x + side.y + side.z;
    vec4 a = texture2D(uNoise, vPos.zy / 27.0) * side.x + texture2D(uNoise, vPos.xz / 27.0) * side.y + texture2D(uNoise, vPos.xy / 27.0) * side.z;
    float tuft = a.a;
    if (-dot(n, view) < (tuft - 0.36) * 1.5 * near) discard;
    n = normalize(n + (a.rgb - 0.5) * 1.7 * near);
    tone = mix(1.0, 0.45 + 1.1 * tuft, near);
  }
  float sun = sunlight(vPos, normalize(vNormal));
  vec3 leaf = vColour * tone;
  vec3 c = shade(leaf, n, sun, vOpen);
  c += leaf * uLight * pow(max(dot(view, uLightDir), 0.0), 3.0) * 0.35 * sun;
  gl_FragColor = finish(haze(c, vPos));
}`;

const DECK_VERTEX = COMMON + /* glsl */`
attribute vec4 aDeck;      // across (-1..1), metres along, part (0 road, 1 side, 2 pier), road class
varying vec3 vPos;
varying vec4 vDeck;
void main() {
  vPos = position;
  vDeck = aDeck;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}`;

const DECK_FRAGMENT = COMMON + LIGHT + /* glsl */`
varying vec3 vPos;
varying vec4 vDeck;
void main() {
  vec3 view = vPos - uEye;
  float d = length(view);
  vec3 n = normalize(cross(dFdx(view), dFdy(view)));
  vec3 c = vec3(0.40, 0.39, 0.37);
  vec3 lamp = vec3(0.0);
  if (vDeck.z < 0.5) {
    n = vec3(0.0, 1.0, 0.0);
    c = vDeck.w > 6.5 ? vec3(0.36, 0.34, 0.30) : vec3(0.072, 0.076, 0.083);
    float across = abs(vDeck.x);
    c = mix(c, vec3(0.34), smoothstep(0.93, 0.95, across));
    float line = fwidth(vDeck.x) * 1.2;
    float near = 1.0 - smoothstep(400.0, 1600.0, d);
    if (vDeck.w < 5.5) c = mix(c, vec3(0.75, 0.62, 0.25), near * (1.0 - smoothstep(0.012, 0.012 + line, across)) * 0.8);
    float post = abs(fract(vDeck.y / 38.0) - 0.5) * 2.0;
    lamp = vec3(1.0, 0.56, 0.22) * uNight * mix(0.06, 0.018 + 0.20 * pow(post, 4.0), 1.0 - smoothstep(700.0, 3500.0, d));
  }
  gl_FragColor = finish(haze(shade(c, n, sunlight(vPos, n), vDeck.z > 0.5 ? 0.7 : 1.0) + lamp, vPos));
}`;

const SKY_VERTEX = COMMON + /* glsl */`
uniform mat4 uFromClip;
varying vec3 vRay;
void main() {
  vec4 a = uFromClip * vec4(position.xy, 1.0, 1.0);
  vRay = a.xyz / a.w - uEye;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}`;

const SKY_FRAGMENT = COMMON + LIGHT + /* glsl */`
varying vec3 vRay;
void main() {
  vec3 d = normalize(vRay);
  vec3 c = skyColour(vec3(d.x, max(d.y, 0.0), d.z));
  float disc = smoothstep(0.99985, 0.99994, dot(d, uSunDir));
  c += uGlow * disc * 30.0 * step(0.0, d.y);
  if (uNight > 0.0 && d.y > 0.0) {
    vec2 q = d.xz / (0.35 + d.y) * 170.0;
    vec2 id = floor(q);
    float star = step(0.986, hash(id)) * smoothstep(0.42, 0.0, length(fract(q) - 0.5));
    c += vec3(0.85, 0.9, 1.0) * star * uNight * smoothstep(0.03, 0.35, d.y) * 0.35 * hash(id + 3.0);
    c += vec3(0.80, 0.83, 0.9) * uNight * smoothstep(0.99990, 0.99994, dot(d, uLightDir)) * 1.4;
  }
  gl_FragColor = finish(c);
}`;

const SEA_VERTEX = COMMON + /* glsl */`
varying vec3 vPos;
void main() {
  vPos = vec3(position.x + uEye.x, uSeaLevel, position.z + uEye.z);
  gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
}`;

const SEA_FRAGMENT = COMMON + LIGHT + /* glsl */`
varying vec3 vPos;
void main() { gl_FragColor = finish(haze(waterColour(vPos, 30.0, vec3(0.0103, 0.0343, 0.0513)), vPos)); }`;

// A band of constant width in pixels that follows a line: the chosen street and the rail lines.
const LINE_VERTEX = COMMON + /* glsl */`
attribute vec4 aAlong;     // direction to the next point (x, y, z), side (-1 or 1)
uniform vec2 uViewport;
uniform float uWidth, uLeast, uAside;      // pixels, metres, pixels to the right of the line's way
varying float vSide;
varying vec3 vPos;
void main() {
  vPos = position;
  vec4 a = projectionMatrix * viewMatrix * vec4(position, 1.0);
  vec4 b = projectionMatrix * viewMatrix * vec4(position + aAlong.xyz, 1.0);
  vec2 way = b.xy / max(b.w, 0.001) - a.xy / max(a.w, 0.001);
  way = normalize(way * uViewport + 1e-6);
  float px = max(uLeast * projectionMatrix[1][1] * uViewport.y * 0.5 / max(a.w, 1.0), uWidth);
  a.xy += vec2(-way.y, way.x) / uViewport * (px * aAlong.w - 2.0 * uAside) * a.w;
  vSide = aAlong.w;
  gl_Position = a;
}`;

const LINE_FRAGMENT = COMMON + /* glsl */`
uniform vec3 uColour, uEdge;
uniform float uOpacity;
varying float vSide;
void main() {
  float a = abs(vSide);
  float soft = fwidth(vSide);
  vec3 c = mix(uColour, uEdge, smoothstep(0.66 - soft, 0.66 + soft, a));
  gl_FragColor = vec4(c, uOpacity * (1.0 - smoothstep(1.0 - soft * 1.5, 1.0, a)));
}`;

// The shadow map keeps only the depth; pick.js reads the same depth back as a colour.
const DEPTH_FRAGMENT = /* glsl */`
precision highp float;
void main() {
  vec4 parts = fract(gl_FragCoord.z * vec4(1.0, 255.0, 65025.0, 16581375.0));
  gl_FragColor = parts - vec4(parts.yzw / 255.0, 0.0);
}`;

// Turns a lit material's vertex shader into one for the shadow pass.
function pair(vertexShader, fragmentShader, uniforms, options) {
  const all = { ...shared, ...uniforms };
  const lit = new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms: all, ...options });
  const depth = new THREE.ShaderMaterial({ vertexShader, fragmentShader: DEPTH_FRAGMENT, uniforms: all, colorWrite: false, side: THREE.DoubleSide });
  return { lit, depth };
}

export const materials = {
  terrain: (uniforms) => pair(TERRAIN_VERTEX, TERRAIN_FRAGMENT, uniforms, {}),
  building: (uniforms) => pair(BUILDING_VERTEX, BUILDING_FRAGMENT, uniforms, {}),
  tree: (uniforms) => pair(TREE_VERTEX, TREE_FRAGMENT, uniforms, {}),
  deck: () => pair(DECK_VERTEX, DECK_FRAGMENT, {}, { side: THREE.DoubleSide }),
  sky: (uniforms) => new THREE.ShaderMaterial({ vertexShader: SKY_VERTEX, fragmentShader: SKY_FRAGMENT, uniforms: { ...shared, ...uniforms }, depthTest: false, depthWrite: false }),
  sea: () => new THREE.ShaderMaterial({ vertexShader: SEA_VERTEX, fragmentShader: SEA_FRAGMENT, uniforms: { ...shared }, depthTest: false, depthWrite: false, side: THREE.DoubleSide }),
  line: (uniforms, options) => new THREE.ShaderMaterial({ vertexShader: LINE_VERTEX, fragmentShader: LINE_FRAGMENT, uniforms: { ...shared, ...uniforms }, transparent: true, depthWrite: false, side: THREE.DoubleSide, ...options }),
};
