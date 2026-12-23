// Decorative miniatures, independent of the clinical data on the page.
// Each part uses the same latitude/longitude mesh. Varying the exponents
// takes it from a sphere to a rounded box or a capped cylinder.
export type Model =
  | 'donor'
  | 'collection'
  | 'sample'
  | 'stock'
  | 'count'
  | 'delivery'
  | 'request'
  | 'temperature'
  | 'excursion'
  | 'planning'
  | 'stock-gap'
  | 'expiry'
  | 'loss'
  | 'forecast'
  | 'plan'
  | 'report';

const vertex = `
attribute vec2 angles;
uniform vec3 centre, extent, rotation;
uniform vec2 shape;
uniform float roll;
varying vec3 normal;
mat2 spin(float a) {
  return mat2(cos(a),sin(a),-sin(a),cos(a));
}
float curve(float v,float k) {
  return sign(v)*pow(abs(v),k);
}
vec3 surface(vec2 uv) {
  float s=sin(uv.x),c=cos(uv.x);
  float u=sin(uv.y),v=cos(uv.y);
  if(shape.x<0.){
    // Heart: a rounded cleft and a tapered lower half.
    if(shape.y<0.) return extent*vec3(s*v, c*v*.83-.24*exp(-14.*s*s)*max(c,0.)*v+.24*s*s*v*v+.05,u);
    return extent*vec3(c*v*(.86-.43*u),u,s*v*(.86-.43*u));
  }
  float r=curve(v,shape.y);
  return extent*vec3(curve(c,shape.x)*r,curve(u,shape.y),curve(s,shape.x)*r);
}
vec3 turn(vec3 p) {
  p.xy=spin(roll)*p.xy;
  p.xz=spin(rotation.y)*p.xz;
  p.yz=spin(rotation.x)*p.yz;
  p.xy=spin(rotation.z)*p.xy;
  return p;
}
void main(){
  vec2 d=vec2(.002,0.);
  vec3 a=surface(angles+d)-surface(angles-d);
  vec3 b=surface(angles+d.yx)-surface(angles-d.yx);
  normal=turn(normalize(cross(b,a)));
  vec3 p=surface(angles);
  p.xy=spin(roll)*p.xy;
  p+=centre;
  p.xz=spin(rotation.y)*p.xz;
  p.yz=spin(rotation.x)*p.yz;
  p.xy=spin(rotation.z)*p.xy;
  gl_Position=vec4(p.xy,-p.z*.65,1.-.13*p.z);
}`;
const fragment = `
precision highp float;
uniform vec3 tint;
varying vec3 normal;
void main(){
  vec3 n=normalize(normal);
  if(n.z<0.)n=-n;
  vec3 light=normalize(vec3(-.58,.72,.64));
  float diffuse=dot(light,n)*.45+.65;
  float spec=pow(max(dot(n,normalize(light+vec3(0.,0.,1.))),0.),26.);
  float rim=pow(1.-n.z,3.);
  float bounce=pow(max(dot(n,normalize(vec3(.87,-.36,.28))),0.),7.);
  vec3 c=tint*diffuse+spec*.54+rim*(.21+.45*tint)+vec3(.11,.28,.38)*bounce;
  gl_FragColor=vec4(c,1.);
}`;

type Vec = [number, number, number];
const red: Vec = [1, 0.045, 0.18],
  ruby: Vec = [0.68, 0.018, 0.12],
  ice: Vec = [0.69, 0.91, 1],
  white: Vec = [0.98, 0.99, 1],
  cyan: Vec = [0.02, 0.8, 1],
  blue: Vec = [0.17, 0.36, 0.65],
  navy: Vec = [0.08, 0.19, 0.4];

export function makeModel(gl: WebGLRenderingContext, model: Model) {
  const program = gl.createProgram();
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(kind);
    if (!shader) {
      gl.deleteProgram(program);
      return;
    }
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
  const coords: number[] = [];
  const rows = 28,
    columns = 48;
  for (let row = 0; row < rows; row++)
    for (let col = 0; col <= columns; col++)
      for (const edge of [0, 1]) {
        coords.push((2 * Math.PI * col) / columns, Math.PI * ((row + edge) / rows - 0.5) * 0.9999);
      }
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(coords), gl.STATIC_DRAW);
  const attr = gl.getAttribLocation(program, 'angles');
  gl.enableVertexAttribArray(attr);
  gl.vertexAttribPointer(attr, 2, gl.FLOAT, false, 0, 0);
  gl.enable(gl.DEPTH_TEST);
  const uniform = (key: string) => gl.getUniformLocation(program, key);
  const centre = uniform('centre'),
    extent = uniform('extent'),
    rotation = uniform('rotation'),
    tint = uniform('tint'),
    shape = uniform('shape'),
    roll = uniform('roll');
  function part(pos: Vec, size: Vec, colour: Vec, angle = 0, k = 0.22, l = k) {
    gl.uniform3fv(centre, pos);
    gl.uniform3fv(extent, size);
    gl.uniform3fv(tint, colour);
    gl.uniform1f(roll, angle);
    gl.uniform2f(shape, k, l);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, coords.length / 2);
  }
  function cross(x: number, y: number, z: number, r: number, colour: Vec) {
    part([x, y, z], [r, r * 0.31, 0.035], colour);
    part([x, y, z], [r * 0.31, r, 0.036], colour);
  }
  function droplet(x: number, y: number, z: number, r: number) {
    part([x, y, z], [r * 0.78, r, r * 0.62], red, 0, -1, 1);
  }
  function bag(x: number, y: number, z: number, s: number) {
    part([x, y + 0.6 * s, z], [0.16 * s, 0.13 * s, 0.04], ice);
    part([x, y, z], [0.46 * s, 0.57 * s, 0.12 * s], ice, 0, 0.35);
    part([x, y - 0.1 * s, z + 0.09 * s], [0.407 * s, 0.404 * s, 0.075 * s], ruby, 0, 0.32);
    part([x, y + 0.01 * s, z + 0.16 * s], [0.29 * s, 0.22 * s, 0.023], white);
    cross(x, y + 0.01 * s, z + 0.18 * s, 0.14 * s, red);
    for (const i of [-1, 1])
      part([x + i * 0.15 * s, y - 0.62 * s, z], [0.06 * s, 0.1 * s, 0.06 * s], cyan, 0, 1, 0.18);
  }
  function clipboard(accent: Vec) {
    part([0, 0, 0], [0.54, 0.7, 0.085], blue);
    part([0, -0.02, 0.094], [0.46, 0.59, 0.025], white);
    part([0, 0.59, 0.13], [0.24, 0.11, 0.06], accent);
    for (const y of [-0.12, -0.28, -0.44]) part([0, y, 0.13], [0.31, 0.027, 0.008], blue);
  }
  function render(t: number, x: number, y: number) {
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform3f(
      rotation,
      -0.21 + 0.09 * Math.sin(t) + y * 0.25,
      0.32 + 0.24 * Math.sin(t * 0.82) + x * 0.4,
      0.09 * Math.sin(t * 0.69) - 0.08,
    );
    const bob = 0.055 * Math.sin(1.6 * t);
    switch (model) {
      case 'donor': {
        const r = 0.67 + 0.035 * Math.pow(Math.max(0, Math.sin(3 * t)), 6);
        part([0, -0.04, 0], [r, r, 0.32], red, 0, -1, -1);
        cross(0.04, -0.06, 0.32, 0.225, white);
        droplet(0.69, 0.45 + bob, 0.15, 0.17);
        break;
      }
      case 'collection':
        bag(0, 0, 0, 1.1);
        droplet(0.62, -0.33 + bob, 0.18, 0.18);
        break;
      case 'stock': {
        // Six storage drawers. Slide one forward at a time to reveal its depth.
        part([0, 0, 0], [0.62, 0.68, 0.32], blue);
        part([0, 0, 0.31], [0.56, 0.62, 0.04], navy);
        for (let i = 0; i < 6; i++) {
          const x = i % 2 === 0 ? -0.27 : 0.27;
          const y = 0.39 - Math.floor(i / 2) * 0.39;
          const slide = 0.22 * Math.max(0, Math.cos(t * 0.72 - i * Math.PI / 3)) ** 10;
          const z = 0.39 + slide;
          part([x, y, z - 0.13], [0.24, 0.16, 0.15], ice);
          part([x, y, z + 0.02], [0.24, 0.16, 0.035], i === 2 ? ruby : cyan);
          part([x, y, z + 0.06], [0.105, 0.037, 0.018], white);
        }
        break;
      }
      case 'sample':
        for (const i of [-1, 1]) {
          const offset = bob * i + 0.09 * i;
          part([i * 0.225, offset, 0], [0.177, 0.61, 0.177], ice, 0, 1, 0.3);
          part([i * 0.225, offset - 0.27, 0], [0.18, 0.34, 0.18], i === 1 ? ruby : red, 0, 1, 0.32);
          part(
            [i * 0.225, offset + 0.54, 0],
            [0.21, 0.126, 0.21],
            i === 1 ? red : cyan,
            0,
            1,
            0.22,
          );
          part([i * 0.225, offset + 0.085, 0.17], [0.115, 0.17, 0.016], white);
        }
        break;
      case 'delivery':
      case 'plan':
        part([0, -0.14, 0], [0.62, 0.43, 0.4], model === 'plan' ? blue : ice);
        part([0, 0.33 + bob, 0], [0.66, 0.12, 0.425], cyan);
        part([0, 0.54 + bob, 0], [0.26, 0.125, 0.08], navy);
        cross(0, -0.14, 0.41, 0.23, model === 'plan' ? white : red);
        break;
      case 'temperature':
      case 'excursion': {
        const ink = model === 'temperature' ? cyan : red;
        part([-0.12, 0.1, 0], [0.165, 0.64, 0.145], white, 0, 1, 0.23);
        part([-0.12, -0.45, 0], [0.305, 0.305, 0.25], ice, 0, 1);
        part([-0.12, -0.45, 0.18], [0.21, 0.21, 0.15], ink, 0, 1);
        part([-0.12, -0.05, 0.146], [0.052, 0.395, 0.038], ink);
        for (let i = 0; i < 5; i++)
          part([0.16, 0.55 - i * 0.15, 0], [i % 2 ? 0.055 : 0.11, 0.022, 0.025], blue);
        for (let i = 0; i < 3; i++)
          part([0.48, -0.23 + bob, 0.16], [0.23, 0.035, 0.035], ice, (i * Math.PI) / 3 + t * 0.25);
        break;
      }
      case 'expiry':
        part([0, 0, 0], [0.69, 0.69, 0.145], cyan, 0, 1, 0.2);
        part([0, 0, 0.14], [0.57, 0.57, 0.04], white, 0, 1, 0.2);
        for (let i = 0; i < 12; i++) {
          const a = (i * Math.PI) / 6;
          part([0.48 * Math.sin(a), 0.48 * Math.cos(a), 0.186], [0.022, 0.044, 0.009], blue, -a);
        }
        part([0, 0.17, 0.2], [0.032, 0.2, 0.025], navy);
        part([0.12, -0.065, 0.21], [0.17, 0.035, 0.025], red, -0.5);
        break;
      case 'request':
      case 'report':
      case 'count':
        clipboard(model === 'request' ? red : cyan);
        if (model === 'request') cross(0, 0.21, 0.14, 0.17, red);
        else if (model === 'count')
          for (const i of [-1, 0, 1]) part([i * 0.18, 0.2, 0.14], [0.045, 0.14, 0.017], navy);
        else droplet(0, 0.21, 0.16, 0.185);
        break;
      case 'loss':
        droplet(-0.04, 0, 0, 0.71);
        part([0.02, 0.03, 0.46], [0.28, 0.055, 0.04], white);
        break;
      case 'forecast':
      case 'stock-gap':
      case 'planning':
        for (const i of [0, 1, 2]) {
          const h = 0.22 + 0.13 * (model === 'stock-gap' ? 2 - i : i);
          part([(i - 1) * 0.44, h - 0.55, 0], [0.17, h, 0.18], i === 1 ? cyan : blue);
        }
        if (model === 'forecast') part([0, 0.47, 0.14], [0.64, 0.035, 0.035], ice, 0.42);
        else droplet(model === 'stock-gap' ? 0.46 : -0.46, 0.35 + bob, 0.1, 0.24);
        break;
    }
  }
  return {
    render,
    dispose() {
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    },
  };
}
