'use client';

import { useFloatingModel } from '../layout/use-floating-model';

// Revolve a biconcave profile. The vertex shader derives tangents on the
// same surface, so reflections follow the dimple as the cell turns.
const vertex = `
attribute vec2 uv;
uniform vec3 pose;
uniform vec3 placement;
varying vec3 normal;
varying vec3 position;
vec3 shell(vec2 angles) {
  float r = cos(angles.y);
  float h = sin(angles.y) * (0.107 + r*r*(1.0 - 0.56*r*r));
  return vec3(r*cos(angles.x),r*sin(angles.x),h);
}
mat2 rotateBy(float a) {
  return mat2(cos(a),sin(a),-sin(a),cos(a));
}
vec3 turn(vec3 p) {
  p.yz = rotateBy(pose.x)*p.yz;
  p.xz = rotateBy(pose.y)*p.xz;
  p.xy = rotateBy(pose.z)*p.xy;
  return p;
}
void main(){
  vec2 d=vec2(0.001,0.);
  vec3 u=shell(uv+d)-shell(uv-d);
  vec3 v=shell(uv+d.yx)-shell(uv-d.yx);
  normal=turn(normalize(cross(u,v)));
  position=shell(uv);
  vec3 p=turn(position)*placement.z;
  gl_Position=vec4(p.xy+placement.xy,-p.z,1.-p.z*0.18);
}`;

const fragment = `
precision highp float;
varying vec3 normal;
varying vec3 position;
void main(){
  vec3 n=normalize(normal);
  vec3 light=normalize(vec3(-.45,.82,.55));
  float diffuse=clamp(dot(n,light)*.55+.5,0.,1.);
  float rim=pow(1.-abs(n.z),2.);
  float gloss=pow(max(dot(n,normalize(light+vec3(0.,0.,1.))),0.),22.);
  float grain=fract(sin(dot(floor(position*290.),vec3(13.6,38.8,77.7)))*4358.);
  vec3 c=mix(vec3(.23,.002,.045),vec3(1.14,.045,.12),diffuse);
  c*=.73+.33*smoothstep(.03,.65,length(position.xy));
  c+=vec3(.95,.38,.29)*gloss*.74 + vec3(.98,.21,.19)*rim;
  c+=vec3(.14,.32,.45)*pow(max(dot(n,normalize(vec3(.84,-.51,.21))),0.),12.);
  gl_FragColor=vec4(c+(grain-.5)*.054,1.);
}`;

function makeCell(gl: WebGLRenderingContext) {
  const program = gl.createProgram();
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(kind);
    if (!shader) return;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return;
  }
  gl.useProgram(program);
  const vertices: number[] = [];
  const rows = 48;
  const columns = 80;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col <= columns; col++) {
      for (const edge of [0, 1]) {
        vertices.push(
          (2 * Math.PI * col) / columns,
          Math.PI * ((row + edge) / rows - 0.5) * 0.9999,
        );
      }
    }
  }
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
  const uv = gl.getAttribLocation(program, 'uv');
  gl.enableVertexAttribArray(uv);
  gl.vertexAttribPointer(uv, 2, gl.FLOAT, false, 0, 0);
  gl.enable(gl.DEPTH_TEST);
  const pose = gl.getUniformLocation(program, 'pose');
  const placement = gl.getUniformLocation(program, 'placement');
  function draw(x: number, y: number, size: number, tilt: number, yaw: number, roll: number) {
    gl.uniform3f(pose, tilt, yaw, roll);
    gl.uniform3f(placement, x, y, size);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, vertices.length / 2);
  }
  return {
    render(t: number, x: number, y: number) {
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      draw(
        0,
        0.034 * Math.sin(t),
        0.63,
        0.74 + 0.19 * Math.sin(0.83 * t) + y * 0.43,
        0.31 * Math.sin(0.67 * t) + x * 0.62,
        0.56 + 0.16 * Math.cos(t * 0.6),
      );
      draw(
        -0.67,
        0.53 + 0.06 * Math.sin(0.8 * t),
        0.143,
        1.1,
        0.55 * Math.sin(t),
        -0.75 + t * 0.19,
      );
      draw(
        0.59,
        -0.56 + 0.04 * Math.cos(t),
        0.195,
        0.83 + 0.38 * Math.cos(0.7 * t),
        0.65,
        -0.68 - 0.22 * t,
      );
    },
    dispose() {
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    },
  };
}

export function RedCell() {
  const { ref, ready } = useFloatingModel(makeCell);
  return (
    <div aria-hidden="true" className="cell-model">
      {!ready && <span className="cell-fallback" />}
      <canvas ref={ref} width={512} height={512} />
    </div>
  );
}
