import { useEffect, useRef } from "react";
import {
  DEPTH_FRAGMENT_SHADER, DEPTH_VERTEX_SHADER, depthMapMode, depthOffsetAt,
} from "./depth-2-5d";
import type { Depth25dTag } from "./depth-2-5d";

/**
 * Mini-preview do depth com o MESMO shader do export HyperFrames
 * (depth-2-5d.ts): o que o painel mostra é o que o MP4 entrega.
 */
export default function Depth25dPreview({ imageUrl, mapUrl, tag, progress }: {
  imageUrl?: string; mapUrl?: string; tag: Depth25dTag; progress: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef<{ gl: WebGLRenderingContext; prog: WebGLProgram; image: WebGLTexture | null; map: WebGLTexture | null } | null>(null);

  useEffect(() => { stateRef.current = null; }, [imageUrl, mapUrl]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !imageUrl) return;
    if (!stateRef.current) {
      const gl = canvas.getContext("webgl", { alpha: true, preserveDrawingBuffer: true });
      if (!gl) return;
      const compile = (type: number, src: string) => {
        const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s;
      };
      const prog = gl.createProgram()!;
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, DEPTH_VERTEX_SHADER));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, DEPTH_FRAGMENT_SHADER));
      gl.linkProgram(prog); gl.useProgram(prog);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, "aPos");
      gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      const state = { gl, prog, image: null as WebGLTexture | null, map: null as WebGLTexture | null };
      stateRef.current = state;
      const load = (src: string | undefined, key: "image" | "map") => {
        if (!src) return;
        const img = new Image(); img.crossOrigin = "anonymous";
        img.onload = () => {
          const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
          state[key] = t;
        };
        img.src = src;
      };
      load(imageUrl, "image");
      load(mapUrl, "map");
    }
    const state = stateRef.current;
    if (!state?.image) return;
    const { gl, prog } = state;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, state.image);
    gl.uniform1i(gl.getUniformLocation(prog, "uImage"), 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, state.map ?? state.image);
    gl.uniform1i(gl.getUniformLocation(prog, "uMap"), 1);
    const off = depthOffsetAt(tag.path, progress);
    gl.uniform1f(gl.getUniformLocation(prog, "uMapMode"), depthMapMode(tag));
    gl.uniform2f(gl.getUniformLocation(prog, "uOffset"), off.x, off.y);
    gl.uniform1f(gl.getUniformLocation(prog, "uIntensity"), tag.intensityPx);
    gl.uniform1f(gl.getUniformLocation(prog, "uZoom"), tag.zoom);
    gl.uniform1f(gl.getUniformLocation(prog, "uSmooth"), tag.smoothing);
    gl.uniform1f(gl.getUniformLocation(prog, "uInvert"), tag.invert ? 1 : 0);
    gl.uniform2f(gl.getUniformLocation(prog, "uAspect"), 1080, 1920);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }, [imageUrl, mapUrl, tag, progress]);

  if (!imageUrl) {
    return <small>Adicione uma imagem sobreposta (foto do produto/cena) pra usar o depth.</small>;
  }
  return (
    <canvas ref={canvasRef} width={270} height={480} aria-label="Pré-visualização depth 2.5D"
      style={{ width: "100%", height: 240, objectFit: "contain", borderRadius: 14, background: "#0b1425", border: "1px solid #26313a" }} />
  );
}
