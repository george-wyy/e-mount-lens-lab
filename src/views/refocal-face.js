// Face prior for 换焦段: MediaPipe Face Landmarker (478 3D landmarks, Apache-2.0, ~3.7 MB, runs in the browser).
// A face tells us two things a relative depth map can't: how far the camera was (adult eyes are ~63 mm apart)
// and how deep the face really is (nose tip to cheek edge), which is what decides how much a focal change reshapes it.
const BASE = import.meta.env.BASE_URL || '/';
const IPD_M = 0.063; // adult interpupillary distance, mean (sd ≈ 3.5 mm → ±6 % on the distance)

let landmarker = null;
async function get() {
  if (landmarker) return landmarker;
  const { FilesetResolver, FaceLandmarker } = await import('@mediapipe/tasks-vision');
  const files = await FilesetResolver.forVisionTasks(`${BASE}models/mp/wasm`);
  landmarker = await FaceLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: `${BASE}models/mp/face_landmarker.task` },
    runningMode: 'IMAGE',
    numFaces: 1,
  });
  return landmarker;
}

// canvas → null | { uv: [u,v] between the eyes, ipdPx (3D, in canvas px), pts: [{u,v,rel}] relief in metres relative
// to the eye line (negative = nearer the camera), widthFrac: face width / image width }
export async function detectFace(canvas) {
  let lm;
  try {
    const res = (await get()).detect(canvas);
    lm = res.faceLandmarks?.[0];
  } catch (e) {
    console.warn('[refocal] face landmarker unavailable', e);
    return null;
  }
  if (!lm || lm.length < 478) return null;
  const W = canvas.width, H = canvas.height;
  // z is in the same normalised scale as x (image width)
  const P = (i) => [lm[i].x * W, lm[i].y * H, lm[i].z * W];
  const L = P(468), R = P(473); // iris centres
  const ipdPx = Math.hypot(L[0] - R[0], L[1] - R[1], L[2] - R[2]);
  if (!(ipdPx > 4)) return null;
  const mPerPx = IPD_M / ipdPx; // metres per pixel at the face
  const zRef = (L[2] + R[2]) / 2;
  const pts = lm.map((p) => ({ u: p.x, v: p.y, rel: (p.z * W - zRef) * mPerPx }));
  const xs = lm.map((p) => p.x);
  return {
    uv: [(lm[468].x + lm[473].x) / 2, (lm[468].y + lm[473].y) / 2],
    ipdPx,
    pts,
    widthFrac: Math.max(...xs) - Math.min(...xs),
    yaw: Math.atan2(R[2] - L[2], Math.hypot(R[0] - L[0], R[1] - L[1])),
  };
}

// camera-to-eyes distance (m) for a photo whose long side maps to 36 mm at focal f35
export const faceDistance = (face, f35, longSidePx) => ((f35 / 36) * longSidePx * IPD_M) / face.ipdPx;

// How strongly perspective shapes a face at distance z: the nose tip sits ~10 cm in front of the ears, so it is drawn
// (z + 0.10) / z times larger than they are. 0.35 m → 29 %, 1.2 m → 8 %, 3 m → 3 %.
export const noseBoost = (z) => 0.1 / Math.max(z, 0.05);
