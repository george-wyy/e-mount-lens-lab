// 换焦段, high-quality engine: a SHARP 3D Gaussian scene (from the local service, lab/sharp_server.py) rendered with
// Spark, through either an ideal lens (pinhole, focal f) or a real lens prescription (pupil = centre of perspective,
// focus breathing, traced distortion, pupil-sized depth of field).
import * as THREE from 'three';
import { distanceForMagnification, lensCamera } from '../optics/lenscam.js';

export const SHARP_URL = 'http://127.0.0.1:8791';

export async function sharpAvailable() {
  // only probe from a local dev page: on the hosted site a fetch to 127.0.0.1 makes Chrome ask visitors for local-network access
  if (!['localhost', '127.0.0.1'].includes(location.hostname)) return false;
  try {
    const r = await fetch(`${SHARP_URL}/`, { signal: AbortSignal.timeout(800) });
    return r.ok;
  } catch {
    return false;
  }
}

export async function sharpPredict(blob, f35) {
  const r = await fetch(`${SHARP_URL}/predict?f35=${f35}`, { method: 'POST', body: blob });
  if (!r.ok) throw new Error(`SHARP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

// header + SHARP's extra elements (intrinsics, image size) + a coarse depth map for picking the subject
export function parseSharpPly(bytes) {
  const head = new TextDecoder().decode(bytes.subarray(0, 2000));
  const hEnd = head.indexOf('end_header\n') + 11;
  const n = +head.match(/element vertex (\d+)/)[1];
  const dv = new DataView(bytes.buffer, bytes.byteOffset);
  const tail = hEnd + n * 56;
  const K = [...Array(9)].map((_, i) => dv.getFloat32(tail + 64 + i * 4, true));
  const W = dv.getUint32(tail + 100, true), H = dv.getUint32(tail + 104, true);
  // z-buffer of opaque splat centres at ~1/8 resolution, as inverse depth (bigger = nearer), like a depth model's output
  const dw = Math.max(32, Math.round(W / 8)), dh = Math.max(32, Math.round(H / 8));
  const zb = new Float32Array(dw * dh).fill(Infinity);
  for (let i = 0; i < n; i += 2) {
    const o = hEnd + i * 56;
    const op = dv.getFloat32(o + 24, true);
    if (op < 0) continue; // logit < 0 → opacity < 0.5
    const x = dv.getFloat32(o, true), y = dv.getFloat32(o + 4, true), z = dv.getFloat32(o + 8, true);
    if (z <= 0) continue;
    const u = Math.floor((((K[0] * x) / z + K[2]) / W) * dw), v = Math.floor((((K[4] * y) / z + K[5]) / H) * dh);
    if (u < 0 || v < 0 || u >= dw || v >= dh) continue;
    const k = v * dw + u;
    if (z < zb[k]) zb[k] = z;
  }
  // holes → neighbour fill (few, at this resolution)
  for (let pass = 0; pass < 4; pass++)
    for (let k = 0; k < zb.length; k++)
      if (!Number.isFinite(zb[k])) {
        const c = [zb[k - 1], zb[k + 1], zb[k - dw], zb[k + dw]].filter(Number.isFinite);
        if (c.length) zb[k] = Math.min(...c);
      }
  const disp = zb.map((z) => (Number.isFinite(z) ? 1 / z : 0));
  return { n, K, W, H, fy: K[4], disp, dw, dh, z: zb };
}

const POST_VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
// radial distortion: output pixel at ideal radius r shows the pinhole render at r / (1 + D(r)); outside = hatch
const POST_FS = `uniform sampler2D t; uniform float tab[16]; uniform vec2 res; uniform float hd, on; varying vec2 vUv;
void main(){
  vec2 p = (vUv - 0.5) * res; float r = length(p) / hd;
  float s = r;
  for (int k = 0; k < 3; k++) { float x = clamp(s, 0.0, 1.0) * 15.0; int i = int(floor(x)); float d = mix(tab[i], tab[min(i + 1, 15)], fract(x)); s = r / (1.0 + d * on); }
  vec2 uv = 0.5 + (p * (s / max(r, 1e-6))) / res;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { gl_FragColor = vec4(vec3(0.1), 1.0); return; }
  vec4 c = texture2D(t, uv);
  if (c.a < 0.02) { float st = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) / 14.0)); c = vec4(mix(vec3(0.10), vec3(0.14), st), 1.0); }
  gl_FragColor = c;
  #include <colorspace_fragment>
}`;

export class SplatView {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true, alpha: true });
    this.renderer.setPixelRatio(1);
    this.scene = new THREE.Scene();
    this.cam = new THREE.PerspectiveCamera(30, 1, 0.01, 1000);
    this.rt = null;
    this.tab = new Float32Array(16);
    this.U = { t: { value: null }, tab: { value: this.tab }, res: { value: new THREE.Vector2(1, 1) }, hd: { value: 1 }, on: { value: 0 } };
    this.post = new THREE.Scene();
    this.post.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: this.U, vertexShader: POST_VS, fragmentShader: POST_FS, depthTest: false })));
    this.postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  async load(bytes) {
    const Spark = await import('@sparkjsdev/spark');
    this.meta = parseSharpPly(bytes);
    if (!this.spark) {
      this.spark = new Spark.SparkRenderer({ renderer: this.renderer });
      this.scene.add(this.spark);
    }
    if (this.mesh) { this.scene.remove(this.mesh); this.mesh.dispose?.(); }
    this.mesh = new Spark.SplatMesh({ fileBytes: bytes, fileType: 'ply' });
    this.mesh.quaternion.set(1, 0, 0, 0); // OpenCV (y down, z forward) → three (y up, z back)
    this.scene.add(this.mesh);
    await this.mesh.initialized;
    return this.meta;
  }

  // subject distance: median depth of splat centres around (u, v) in the original frame
  subjectDepth(u, v) {
    const { z, dw, dh } = this.meta, vals = [];
    const cx = Math.round(u * dw), cy = Math.round(v * dh), r = 2;
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) if (x >= 0 && y >= 0 && x < dw && y < dh && Number.isFinite(z[y * dw + x])) vals.push(z[y * dw + x]);
    vals.sort((a, b) => a - b);
    return vals[vals.length >> 1] || 1.5;
  }

  // o: { w, h, zs, f0, f1, N (0 = no extra blur), mode 'keep'|'stay', lens: prescription|null, lensN }
  // returns what the camera did
  render(o) {
    const { W, H, fy } = this.meta;
    const long = Math.max(W, H);
    let back, fyNew, F, ap = 0, dist = null, info = {};
    if (o.lens) {
      const m0 = ((fy * 36) / long / 1000) / o.zs; // original shot as a pinhole at the origin
      const c = o.mode === 'keep' ? distanceForMagnification(o.lens, m0, { fNumber: o.lensN }) : null;
      const c2 = c || lensCamera(o.lens, { distM: o.zs, fNumber: o.lensN }); // 'stay': same spot, focus on the subject
      back = c2.subjectToPupilM - o.zs;
      fyNew = (c2.fEffMm / 36) * long;
      F = c2.subjectToPupilM;
      ap = o.N ? 2 * Math.atan(c2.epRadiusMm / 1000 / 2 / F) : 0;
      dist = c2.distortion;
      info = { fEff: c2.fEffMm, ep: 2 * c2.epRadiusMm, corner: dist.at(-1)[1], pupil: c2.pupilFromSensorM };
    } else {
      back = o.mode === 'keep' ? o.zs * (o.f1 / o.f0 - 1) : 0;
      fyNew = fy * (o.f1 / o.f0);
      F = o.zs + back;
      // Spark blurs by radius |z-F|/z · focal_px · tan(a/2); thin lens disc radius = focal_px · f/(2NF) · |z-F|/z,
      // and a Gaussian with sigma ≈ disc radius / 2 reads about the same
      ap = o.N ? 2 * Math.atan(o.f1 / 1000 / (4 * o.N * F)) : 0;
    }
    this.cam.fov = (2 * Math.atan(H / 2 / fyNew) * 180) / Math.PI;
    this.cam.aspect = W / H;
    this.cam.position.set(0, 0, back);
    this.cam.updateProjectionMatrix();
    this.spark.focalDistance = ap ? F : 0;
    this.spark.apertureAngle = ap;
    // distortion table over the half diagonal
    this.tab.fill(0);
    if (dist) for (let i = 0; i < 16; i++) {
      const r = (i / 15) * 21.633;
      let lo = [0, 0], hi = dist[0];
      for (const pt of dist) { if (pt[0] <= r) lo = [pt[0], pt[1] ?? lo[1]]; else { hi = [pt[0], pt[1] ?? lo[1]]; break; } }
      this.tab[i] = hi[0] > lo[0] ? lo[1] + ((hi[1] - lo[1]) * (r - lo[0])) / (hi[0] - lo[0]) : lo[1];
    }
    this.U.on.value = dist ? 1 : 0;
    if (!this.rt || this.rt.width !== o.w || this.rt.height !== o.h) {
      this.rt?.dispose();
      this.rt = new THREE.WebGLRenderTarget(o.w, o.h);
    }
    this.renderer.setSize(o.w, o.h, false);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.setRenderTarget(this.rt);
    this.renderer.clear();
    this.renderer.render(this.scene, this.cam);
    this.renderer.setRenderTarget(null);
    this.U.t.value = this.rt.texture;
    this.U.res.value.set(o.w, o.h);
    this.U.hd.value = Math.hypot(o.w, o.h) / 2;
    this.renderer.render(this.post, this.postCam);
    return { back, F, ...info };
  }

  // where does the subject point land in the current view (for the AF marker)? u,v in the original frame
  project(u, v, zs) {
    const { W, H, K } = this.meta;
    const x = ((u * W - K[2]) / K[0]) * zs, y = ((v * H - K[5]) / K[4]) * zs;
    const p = new THREE.Vector3(x, -y, -zs).project(this.cam);
    return [(p.x + 1) / 2, (1 - p.y) / 2];
  }
}

