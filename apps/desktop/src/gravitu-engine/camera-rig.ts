// @ts-nocheck — motor/cena JS do Gravitu portados como estão (Fase 1).
/**
 * CAMERA RIG — câmera cinematográfica determinística (função pura de t).
 * -------------------------------------------------------------------------
 * Keyframes de câmera + punch-in + shake + easing, sem relógio real:
 * o mesmo `t` sempre devolve exatamente a mesma pose (render reproduzível).
 *
 * Uso (browser, módulo ES servido pelo Studio/render):
 *   import { createCameraRig } from "/__engine/camera-rig.js";
 *   const rig = createCameraRig(storyboard.camera); // {keyframes:[...], shake:{...}}
 *   window.addEventListener("engine-seek", (e) => {
 *     const pose = rig.poseAt(e.detail.time);
 *     rig.applyTo(camera, pose);           // THREE.PerspectiveCamera
 *     // ou, em 2D: rig.applyTo2D(ctx, pose, 1080, 1920);
 *   });
 *
 * Keyframe: { t, position:[x,y,z], lookAt:[x,y,z], fov?, roll?, ease? }
 *   ease = easing do trecho que TERMINA neste keyframe
 *          ("linear"|"easeIn"|"easeOut"|"easeInOut"|"easeOutBack"|"smoothstep")
 * Punch-in: { t, duration, amount } em storyboard.camera.punchIns —
 *   aproxima (dolly virtual / zoom) com envelope sobe-segura-desce.
 * Shake: { amplitude, frequency, seed, decay?:[{t,duration,amount}] } —
 *   ruído determinístico por hash de (seed, frame), nunca Math.random.
 */

export const EASINGS = {
  linear: (u) => u,
  easeIn: (u) => u * u * u,
  easeOut: (u) => 1 - Math.pow(1 - u, 3),
  easeInOut: (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2),
  smoothstep: (u) => u * u * (3 - 2 * u),
  easeOutBack: (u) => {
    const c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
  },
};

const clamp01 = (u) => Math.max(0, Math.min(1, u));
const lerp = (a, b, u) => a + (b - a) * u;
const lerp3 = (a, b, u) => [lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u)];

/** Hash determinístico -> [0,1). Mesmo (seed, n) => mesmo valor, sempre. */
export function hash01(seed, n) {
  let h = (seed >>> 0) ^ Math.imul(n | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Ruído suave determinístico em [-1,1] (interpolação de hashes vizinhos). */
function smoothNoise(seed, x) {
  const i = Math.floor(x), f = x - i;
  const u = f * f * (3 - 2 * f);
  return lerp(hash01(seed, i), hash01(seed, i + 1), u) * 2 - 1;
}

function normalizeKeyframe(k, prev) {
  return {
    t: Number(k.t) || 0,
    position: k.position ? [...k.position] : prev ? [...prev.position] : [0, 1.6, 8],
    lookAt: k.lookAt ? [...k.lookAt] : prev ? [...prev.lookAt] : [0, 1.2, 0],
    fov: k.fov != null ? Number(k.fov) : prev ? prev.fov : 42,
    roll: k.roll != null ? Number(k.roll) : prev ? prev.roll : 0,
    ease: EASINGS[k.ease] ? k.ease : "easeInOut",
  };
}

export function createCameraRig(spec = {}) {
  const raw = Array.isArray(spec) ? spec : spec.keyframes || [];
  const keyframes = [];
  for (const k of [...raw].sort((a, b) => (a.t || 0) - (b.t || 0))) {
    keyframes.push(normalizeKeyframe(k, keyframes[keyframes.length - 1]));
  }
  if (!keyframes.length) keyframes.push(normalizeKeyframe({ t: 0 }));
  const punchIns = (spec.punchIns || []).map((p) => ({
    t: Number(p.t) || 0,
    duration: Math.max(0.05, Number(p.duration) || 0.4),
    amount: Number(p.amount) || 0.18, // fração da distância câmera->alvo
    hold: clamp01(p.hold != null ? Number(p.hold) : 0.35),
  }));
  const shake = spec.shake
    ? {
        amplitude: Number(spec.shake.amplitude) || 0,
        frequency: Number(spec.shake.frequency) || 9,
        seed: (spec.shake.seed != null ? Number(spec.shake.seed) : 7) >>> 0,
        events: (spec.shake.events || []).map((e) => ({
          t: Number(e.t) || 0,
          duration: Math.max(0.05, Number(e.duration) || 0.5),
          amount: Number(e.amount) || 1,
        })),
      }
    : null;

  function basePoseAt(t) {
    if (t <= keyframes[0].t) return { ...keyframes[0] };
    const last = keyframes[keyframes.length - 1];
    if (t >= last.t) return { ...last };
    let i = 0;
    while (i < keyframes.length - 2 && keyframes[i + 1].t <= t) i++;
    const a = keyframes[i], b = keyframes[i + 1];
    const span = Math.max(1e-6, b.t - a.t);
    const u = EASINGS[b.ease](clamp01((t - a.t) / span));
    return {
      t,
      position: lerp3(a.position, b.position, u),
      lookAt: lerp3(a.lookAt, b.lookAt, u),
      fov: lerp(a.fov, b.fov, u),
      roll: lerp(a.roll, b.roll, u),
    };
  }

  function punchAmountAt(t) {
    let total = 0;
    for (const p of punchIns) {
      const local = (t - p.t) / p.duration;
      if (local < 0 || local > 1) continue;
      const attack = (1 - p.hold) / 2;
      let env;
      if (local < attack) env = EASINGS.easeOut(local / attack);
      else if (local > 1 - attack) env = EASINGS.easeInOut((1 - local) / attack);
      else env = 1;
      total += p.amount * env;
    }
    return Math.min(0.85, total);
  }

  function shakeOffsetAt(t) {
    if (!shake || shake.amplitude <= 0) return [0, 0, 0];
    let gain = shake.events.length ? 0 : 1;
    for (const e of shake.events) {
      const local = (t - e.t) / e.duration;
      if (local >= 0 && local <= 1) gain = Math.max(gain, e.amount * (1 - local) * (1 - local));
    }
    if (gain <= 0) return [0, 0, 0];
    const a = shake.amplitude * gain, f = shake.frequency;
    return [
      smoothNoise(shake.seed, t * f) * a,
      smoothNoise(shake.seed + 101, t * f) * a,
      smoothNoise(shake.seed + 202, t * f) * a * 0.5,
    ];
  }

  /** Pose final em t: {position, lookAt, fov, roll, punch, shake}. Pura. */
  function poseAt(t) {
    const time = Math.max(0, Number(t) || 0);
    const pose = basePoseAt(time);
    const punch = punchAmountAt(time);
    if (punch > 0) {
      // Dolly virtual: anda em direção ao alvo (punch-in de verdade, não zoom).
      pose.position = lerp3(pose.position, pose.lookAt, punch);
    }
    const off = shakeOffsetAt(time);
    pose.position = [
      pose.position[0] + off[0],
      pose.position[1] + off[1],
      pose.position[2] + off[2],
    ];
    pose.roll += off[0] * 0.6; // tremor também gira um fio
    return { ...pose, t: time, punch, shake: off };
  }

  /** Aplica a pose numa THREE.PerspectiveCamera (THREE vem do projeto). */
  function applyTo(camera, pose) {
    camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
    if (camera.fov !== pose.fov) {
      camera.fov = pose.fov;
      camera.updateProjectionMatrix();
    }
    camera.lookAt(pose.lookAt[0], pose.lookAt[1], pose.lookAt[2]);
    if (pose.roll) camera.rotateZ(pose.roll);
    return camera;
  }

  /**
   * Versão 2D (Canvas): devolve {scale, tx, ty, roll} para ctx.setTransform
   * tratando position.z como distância (menor z = mais perto = maior escala)
   * e position.x/y como deslocamento do centro em unidades de cena.
   */
  function transform2D(pose, width, height, baseDistance = 8) {
    const scale = baseDistance / Math.max(0.5, pose.position[2]);
    return {
      scale,
      tx: width / 2 - pose.lookAt[0] * 100 * scale + pose.position[0] * 10,
      ty: height / 2 + pose.lookAt[1] * 100 * scale - pose.position[1] * 10,
      roll: pose.roll,
    };
  }

  return { keyframes, punchIns, poseAt, applyTo, transform2D };
}

if (typeof window !== "undefined") {
  window.VideoEngineCameraRig = { createCameraRig, EASINGS, hash01 };
}
