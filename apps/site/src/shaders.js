// The programs the graphics card runs for motion.js: one draws the characters, the other the rims of the drum.
export const VERTEX = `#version 300 es
precision highp float;
in vec4 aP, aQ, bP, bQ;
in float aTone, bTone;
in vec2 glyph;
uniform mat4 view;
uniform vec2 shift;
uniform vec3 fg, accent, sev[4];
uniform float amount, swirl, time, scan, lit, size, hotA, hotB, focus, focusOn, fade, radius, spin[5];
uniform vec2 open;
out vec4 tint;
flat out float cell;
float reading(float along) { return exp(-pow((along - scan) * 110., 2.)); }
vec4 place(vec4 p, vec4 q, float seed, float tone) {
  float m = p.w;
  if (m == 0.) return vec4(p.xyz, 1.);
  if (m > 8.) return vec4(p.x, sin(p.x * 1.3 + time * .7) * .16 + sin(p.z * 1.9 - time * .9 + p.x * .6) * .13, p.z, 1.);
  if (m > 0.) {
    float k = fract(seed * 7.3 + time * m);
    return vec4(mix(p.xyz, q.xyz, k) + vec3(0., sin(k * 3.14159) * q.w, 0.), k);
  }
  if (m < -15.) {
    // The row being read, and every finding that has been read, stand out from the wheel.
    float turn = p.y + spin[int(-m - 19.5)];
    float r = p.z * (1. + reading(q.x) * .07 + (tone > 2.5 ? step(q.x, lit) * .045 : 0.));
    return vec4(p.x, -sin(turn) * r, cos(turn) * r, q.x);
  }
  float a = time * m;
  return vec4(p.x * cos(a) - p.y * sin(a), p.x * sin(a) + p.y * cos(a), p.z, 1.);
}
vec4 colour(float tone, float along, float hot, float kind, vec3 at, out float grow) {
  grow = 1.;
  vec4 c = vec4(fg, .82);
  if (tone < -.5) c.a = 0.;
  else if (tone > .5 && tone < 1.5) { c = vec4(accent, 1.); grow = 1.1; }
  else if (tone > 1.5 && tone < 2.5) c.a = (1. - along) * .85;
  else if (tone > 2.5 && tone < 6.5) {
    float on = step(along, lit);
    c = mix(c, vec4(sev[int(tone - 2.5)], 1.), on);
    grow = 1. + on * .08;
  } else if (tone > 9.5 && abs(tone - 10. - hot) < .5) { c = vec4(accent, 1.); grow = 1.45; }
  else if (tone > 9.5 && hot > -.5) c.a = .42;
  if (kind < -15.) {
    float beam = reading(along);
    if (tone < .5) c.a = mix(.62, 1., beam);
    // The far side of the wheel shows through faintly.
    c.a *= mix(.04, 1., smoothstep(.25, .8, at.z / radius));
    c.a *= mix(1., .16 + .84 * exp(-pow((at.x - focus) * 1.25, 4.)), focusOn);
    // While one finding is explained, the rest of the code steps back.
    if (along < open.x || along > open.y) c.a *= mix(1., .4, focusOn);
  }
  return c;
}
void main() {
  float seed = glyph.y;
  float t = smoothstep(0., 1., clamp(amount * 1.7 - seed * .7, 0., 1.));
  vec4 a = place(aP, aQ, seed, aTone), b = place(bP, bQ, seed, bTone);
  vec3 p = mix(a.xyz, b.xyz, t);
  float r = seed * 6.28318 * 5.;
  p += vec3(cos(r + t * 3.), sin(r * 1.7 + t * 2.), sin(r * 2.3)) * sin(t * 3.14159) * swirl * (.35 + seed * .9);
  float growA, growB;
  vec4 cA = colour(aTone, a.w, hotA, aP.w, a.xyz, growA), cB = colour(bTone, b.w, hotB, bP.w, b.xyz, growB);
  gl_Position = view * vec4(p, 1.);
  gl_Position.xy += shift * gl_Position.w;
  float w = gl_Position.w;
  gl_PointSize = clamp(size * mix(growA, growB, t) / w, 1.5, size * .6);
  tint = mix(cA, cB, t);
  tint.a *= fade * smoothstep(.3, 1.6, w) * clamp(1.5 - w * .06, .7, 1.);
  cell = glyph.x;
}`;
export const FRAGMENT = `#version 300 es
precision mediump float;
uniform sampler2D atlas;
in vec4 tint;
flat in float cell;
out vec4 color;
void main() {
  vec2 at = (vec2(mod(cell, 10.), floor(cell / 10.)) + gl_PointCoord) / 10.;
  float a = texture(atlas, at).a * tint.a;
  if (a < .02) discard;
  color = vec4(tint.rgb * a, a);
}`;
// The rims of the wheels, with a tooth for every row, so that a turn shows even where there is no code.
export const LINE_VERTEX = `#version 300 es
precision highp float;
in vec4 spot;
uniform mat4 view;
uniform vec2 shift;
uniform vec3 fg;
uniform float strength, radius, spin[5];
out vec4 tint;
void main() {
  float turn = spot.y + spin[int(spot.w + .5)];
  gl_Position = view * vec4(spot.x, -sin(turn) * spot.z, cos(turn) * spot.z, 1.);
  gl_Position.xy += shift * gl_Position.w;
  tint = vec4(fg, strength * mix(.05, .5, smoothstep(-.3, .9, cos(turn))));
}`;
export const LINE_FRAGMENT = `#version 300 es
precision mediump float;
in vec4 tint;
out vec4 color;
void main() { color = vec4(tint.rgb * tint.a, tint.a); }`;
