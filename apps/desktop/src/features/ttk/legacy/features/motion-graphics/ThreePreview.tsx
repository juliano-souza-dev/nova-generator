import { useEffect, useRef } from "react";
import { particleHash01 } from "./backgrounds";
import type { BackgroundSpec } from "./backgrounds";

/**
 * FrameLab 3D (Three.js) — poder da ferramenta, padrão Jokeborg.
 *
 * Variantes: three-orb (esfera wireframe + anéis orbitais),
 * three-particles (nuvem de pontos em profundidade),
 * three-wave (malha ondulando), three-rings (anéis concêntricos
 * pulsando). Tudo é função pura do playhead (relativeMs): scrub,
 * pausa e volta mostram sempre o mesmo frame — sem relógio próprio,
 * igual aos fundos 2D. Posições pseudo-aleatórias usam o mesmo hash
 * determinístico das partículas (seed do spec).
 *
 * Safe area/contraste: o elemento 3D é fundo/ornamento; quem carrega
 * texto continua travado por clampBoxToSafeArea + ensureContrast
 * (safe-area.ts). Cores padrão iHub (navy/laranja/lime/azul).
 * Three.js entra por dynamic import: só carrega quando um fundo 3D
 * aparece no preview, fora do bundle inicial do editor.
 */
type Props = {
  spec: BackgroundSpec;
  width: number;
  height: number;
  relativeMs: number;
  previewScale: number;
};

export default function ThreePreview({ spec, width, height, relativeMs, previewScale }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef<{ render: (ms: number) => void; dispose: () => void } | null>(null);
  const specKey = JSON.stringify(spec);

  useEffect(() => {
    let cancelled = false;
    const host = hostRef.current;
    if (!host) return;
    const parsed = JSON.parse(specKey) as BackgroundSpec;
    (async () => {
      const THREE = await import("three");
      if (cancelled || !hostRef.current) return;
      const scale = Math.max(0.01, previewScale);
      const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
      renderer.setPixelRatio(1);
      renderer.setSize(Math.max(2, width * scale), Math.max(2, height * scale), false);
      renderer.domElement.style.cssText = "display:block;width:100%;height:100%";
      host.replaceChildren(renderer.domElement);
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(55, width / height, 0.1, 100);
      camera.position.z = 9;
      const colors = [parsed.particleColor, ...parsed.gradientColors];
      const group = new THREE.Group();
      scene.add(group);
      const updaters: Array<(t: number) => void> = [];

      if (parsed.variant === "three-orb") {
        const orb = new THREE.Mesh(
          new THREE.IcosahedronGeometry(2.1, 2),
          new THREE.MeshBasicMaterial({ color: colors[0], wireframe: true, transparent: true, opacity: 0.85 }),
        );
        const core = new THREE.Mesh(
          new THREE.IcosahedronGeometry(1.35, 1),
          new THREE.MeshBasicMaterial({ color: colors[2] ?? "#2fb9f0", transparent: true, opacity: 0.28 }),
        );
        group.add(orb, core);
        for (let i = 0; i < 3; i++) {
          const ring = new THREE.Mesh(
            new THREE.TorusGeometry(2.9 + i * 0.45, 0.035, 10, 140),
            new THREE.MeshBasicMaterial({ color: colors[(i + 1) % colors.length], transparent: true, opacity: 0.9 }),
          );
          ring.rotation.set(1.1 + i * 0.5, i * 0.8, 0);
          group.add(ring);
          updaters.push(t => { ring.rotation.z = t * (0.25 + i * 0.12); ring.rotation.x = 1.1 + i * 0.5 + Math.sin(t * 0.6 + i) * 0.25; });
        }
        updaters.push(t => {
          orb.rotation.y = t * 0.45; orb.rotation.x = t * 0.18;
          core.rotation.y = -t * 0.3;
          const pulse = 1 + Math.sin(t * 2.2) * 0.045;
          group.scale.setScalar(pulse);
          group.position.y = Math.sin(t * 1.1) * 0.18;
        });
      } else if (parsed.variant === "three-particles") {
        const count = Math.min(900, Math.max(80, parsed.particleCount * 6));
        const positions = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
          positions[i * 3] = (particleHash01(parsed.seed, i, 11) - 0.5) * 11;
          positions[i * 3 + 1] = (particleHash01(parsed.seed, i, 12) - 0.5) * 17;
          positions[i * 3 + 2] = (particleHash01(parsed.seed, i, 13) - 0.5) * 7;
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        const points = new THREE.Points(geo, new THREE.PointsMaterial({
          color: colors[0], size: Math.max(0.05, parsed.particleSize / 90),
          transparent: true, opacity: Math.min(1, parsed.particleOpacity + 0.25), depthWrite: false,
        }));
        group.add(points);
        updaters.push(t => {
          points.rotation.y = t * 0.07;
          points.position.y = Math.sin(t * 0.5) * 0.35;
        });
      } else if (parsed.variant === "three-wave") {
        const geo = new THREE.PlaneGeometry(11, 17, 42, 64);
        const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
          color: colors[2] ?? "#2fb9f0", wireframe: true, transparent: true, opacity: 0.5,
        }));
        mesh.rotation.x = -0.35;
        group.add(mesh);
        const base = (geo.attributes.position.array as Float32Array).slice();
        updaters.push(t => {
          const arr = geo.attributes.position.array as Float32Array;
          for (let i = 0; i < arr.length; i += 3) {
            arr[i + 2] = Math.sin(base[i] * 0.9 + t * 1.6) * 0.45 + Math.cos(base[i + 1] * 0.7 + t * 1.1) * 0.45;
          }
          geo.attributes.position.needsUpdate = true;
        });
      } else {
        // three-rings
        for (let i = 0; i < 6; i++) {
          const ring = new THREE.Mesh(
            new THREE.TorusGeometry(0.9 + i * 0.62, 0.05, 10, 160),
            new THREE.MeshBasicMaterial({ color: colors[i % colors.length], transparent: true, opacity: 0.95 - i * 0.1 }),
          );
          group.add(ring);
          updaters.push(t => {
            const pulse = 1 + Math.sin(t * 2 - i * 0.55) * 0.06;
            ring.scale.setScalar(pulse);
            ring.rotation.z = t * (i % 2 ? -0.18 : 0.18);
          });
        }
        updaters.push(t => { group.rotation.x = Math.sin(t * 0.7) * 0.22; });
      }

      const render = (ms: number) => {
        const t = Math.max(0, ms) / 1000;
        for (const update of updaters) update(t);
        renderer.render(scene, camera);
      };
      stateRef.current = {
        render,
        dispose: () => {
          scene.traverse(obj => {
            const mesh = obj as { geometry?: { dispose: () => void }; material?: { dispose: () => void } };
            mesh.geometry?.dispose();
            mesh.material?.dispose();
          });
          renderer.dispose();
          host.replaceChildren();
        },
      };
      render(relativeMs);
    })().catch(() => { /* WebGL indisponível: fundo fica transparente, texto segue legível */ });
    return () => { cancelled = true; stateRef.current?.dispose(); stateRef.current = null; };
    // relativeMs fora das deps: quem redesenha é o efeito abaixo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specKey, width, height, previewScale]);

  useEffect(() => { stateRef.current?.render(relativeMs); }, [relativeMs]);

  return <div ref={hostRef} className="mg-three-preview" style={{ width: "100%", height: "100%" }} aria-hidden="true" />;
}
