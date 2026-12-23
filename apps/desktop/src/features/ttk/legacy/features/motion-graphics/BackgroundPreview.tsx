import { useEffect, useMemo, useRef } from "react";
import {
  gradientLineAt,
  gridOffsetAt,
  hexToRgb,
  normalizeBackground,
  particlesAt,
} from "./backgrounds";
import type { BackgroundSpec } from "./backgrounds";
import ThreePreview from "./ThreePreview";

type Props = {
  spec: BackgroundSpec;
  /** Caixa do elemento em px do canvas 1080x1920. */
  width: number;
  height: number;
  /** Tempo relativo ao início do elemento (playheadMs - startMs). */
  relativeMs: number;
  /** Pixels do editor por pixel do canvas (resolução do backing). */
  previewScale: number;
};

function rgba(color: string, alpha: number): string {
  const { r, g, b } = hexToRgb(color);
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, alpha))})`;
}

/**
 * Desenha o fundo animado (backgrounds.ts) num canvas, como função
 * pura do playhead: sem relógio próprio, então scrub/pausa mostram
 * exatamente o frame que o export FFmpeg gera naquele tempo. O
 * backing acompanha o tamanho exibido (previewScale), não os
 * 1080x1920 inteiros.
 */
export default function BackgroundPreview({ spec, width, height, relativeMs, previewScale }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const specKey = JSON.stringify(spec);
  const normalized = useMemo(
    () => normalizeBackground(JSON.parse(specKey) as BackgroundSpec),
    [specKey],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const scale = Math.max(0.01, previewScale);
    const backingWidth = Math.max(2, Math.round(width * scale));
    const backingHeight = Math.max(2, Math.round(height * scale));
    if (canvas.width !== backingWidth) canvas.width = backingWidth;
    if (canvas.height !== backingHeight) canvas.height = backingHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);

    if (normalized.baseOpacity > 0) {
      ctx.fillStyle = rgba(normalized.baseColor, normalized.baseOpacity);
      ctx.fillRect(0, 0, width, height);
    }

    if (normalized.variant === "particles") {
      for (const particle of particlesAt(normalized, relativeMs, width, height)) {
        ctx.beginPath();
        ctx.arc(particle.x, particle.y, particle.radius, 0, Math.PI * 2);
        ctx.fillStyle = rgba(normalized.particleColor, particle.opacity);
        ctx.fill();
      }
    } else if (normalized.variant === "gradient") {
      const { dirX, dirY, length } = gradientLineAt(normalized, relativeMs, width, height);
      const centerX = width / 2;
      const centerY = height / 2;
      const gradient = ctx.createLinearGradient(
        centerX - dirX * length / 2,
        centerY - dirY * length / 2,
        centerX + dirX * length / 2,
        centerY + dirY * length / 2,
      );
      const colors = normalized.gradientColors;
      colors.forEach((color, index) => {
        gradient.addColorStop(
          colors.length === 1 ? 0 : index / (colors.length - 1),
          rgba(color, normalized.gradientOpacity),
        );
      });
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, width, height);
    } else {
      const offset = gridOffsetAt(normalized, relativeMs);
      const spacing = normalized.gridSpacing;
      ctx.strokeStyle = rgba(normalized.gridColor, normalized.gridOpacity);
      ctx.lineWidth = normalized.gridThickness;
      ctx.beginPath();
      for (let x = offset.x - spacing; x <= width + spacing; x += spacing) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
      }
      for (let y = offset.y - spacing; y <= height + spacing; y += spacing) {
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
      }
      ctx.stroke();
    }
  }, [normalized, width, height, relativeMs, previewScale]);

  if (normalized.variant.startsWith("three-")) {
    return <ThreePreview spec={normalized} width={width} height={height} relativeMs={relativeMs} previewScale={previewScale} />;
  }
  return <canvas
    ref={canvasRef}
    className="mg-background-canvas"
    style={{ display: "block", width: "100%", height: "100%" }}
    aria-hidden="true"
  />;
}
