import { memo, type CSSProperties } from "react";
import { captionBackgroundRgba } from "./caption-style";
import { fitFontSizeToSafeBox, SAFE_TEXT_WIDTH_PX } from "./safe-area";
import { motionElementEntranceState, motionElementLabel, parseHighlightedText } from "./elements";
import { nullParentsById, resolveTransform } from "./parenting";
import { effectsToCss } from "./effects";
import { arrowHeadPoints, isClosedVectorShape, trimDash, vectorPathD } from "./shapes";
import BackgroundPreview from "./BackgroundPreview";
import "./framelab-cards.css";
import { defaultBackground } from "./backgrounds";
import type { MotionElement } from "./elements";
import type { EnvelopeResolverForOwner } from "./parenting";

type Props = {
  elements: MotionElement[];
  playheadMs: number;
  /** Editor pixels per canvas pixel (canvas = 1080x1920). */
  previewScale: number;
  totalDurationMs: number;
  selectedElementId: string | null;
  playing: boolean;
  /** Envelope do pulse-audio por camada dona (expressions.ts). */
  envelopeFor?: EnvelopeResolverForOwner;
};

function highlightedText(element: MotionElement) {
  return parseHighlightedText(element.text).map((segment, index) => (
    <span key={index} style={segment.highlight ? { color: element.accentColor, fontWeight: 900 } : undefined}>
      {segment.text}
    </span>
  ));
}

/**
 * Renders motion-graphics elements over the 9:16 preview frame, honoring
 * entrance timing/animation and the neon glow (layered text-shadow for text,
 * drop-shadow for shapes/bars, optional CSS pulse). The progress bar always
 * renders on top and tracks playhead/total.
 */
function ElementPreview({ elements, playheadMs, previewScale, totalDurationMs, selectedElementId, playing, envelopeFor }: Props) {
  const active = elements.filter(element => {
    if (element.visible === false) return false;
    if (element.kind === "progress-bar") return totalDurationMs > 0;
    if (playheadMs >= element.startMs && playheadMs < element.endMs) return true;
    // Keep the selected element visible while editing, like text layers.
    return !playing && element.id === selectedElementId;
  });
  const ordered = [...active.filter(item => item.kind !== "progress-bar"), ...active.filter(item => item.kind === "progress-bar")];
  const parentsById = nullParentsById(elements);

  return <>
    {ordered.map(element => {
      const selected = element.id === selectedElementId;
      if (element.kind === "progress-bar") {
        const percent = totalDurationMs > 0 ? Math.max(0, Math.min(100, playheadMs / totalDurationMs * 100)) : 0;
        return <div
          key={element.id}
          className={"mg-element mg-progress-bar" + (selected ? " mg-element-selected" : "")}
          style={{
            [element.progressPosition === "top" ? "top" : "bottom"]: 0,
            height: Math.max(2, element.height * previewScale),
            background: element.backgroundColor,
            opacity: element.opacity,
          } as CSSProperties}
        >
          <div style={{ width: percent + "%", height: "100%", background: element.color }} />
        </div>;
      }

      // Objeto nulo: só o marcador no preview (nunca no export), na
      // posição resolvida (keyframes + pai dele).
      if (element.kind === "null") {
        const resolved = resolveTransform(element, parentsById, playheadMs, envelopeFor);
        return <div
          key={element.id}
          className={"mg-null-marker" + (selected ? " mg-null-marker-selected" : "")}
          style={{
            left: resolved.x + "%",
            top: resolved.y + "%",
            transform: `translate(-50%,-50%) rotate(${resolved.rotation}deg)`,
          }}
          title={`Objeto nulo: ${motionElementLabel(element)}`}
        >
          <span className="mg-null-cross" aria-hidden="true" />
          <span className="mg-null-label">{motionElementLabel(element)}</span>
        </div>;
      }

      const entrance = motionElementEntranceState(element, playheadMs, previewScale, parentsById, envelopeFor);
      const glow = element.glowEnabled && element.glowRadius > 0 && element.glowIntensity > 0;
      const glowColor = captionBackgroundRgba(element.glowColor, element.glowIntensity);
      const glowRadiusPx = element.glowRadius * previewScale;
      const containerStyle: CSSProperties = {
        left: entrance.centerX + "%",
        top: entrance.centerY + "%",
        opacity: entrance.opacity,
        transform: `translate(-50%,-50%) ${entrance.transform}`,
        outline: selected ? "1px dashed #d8b9ff" : undefined,
        outlineOffset: 6,
      };
      const pulseClass = glow && element.glowPulse
        ? (element.kind === "title" ? " mg-glow-pulse-text" : " mg-glow-pulse-shape")
        : "";
      const glowVars = {
        "--mg-glow-color": glowColor,
        "--mg-glow-radius": glowRadiusPx + "px",
      } as CSSProperties;

      // Efeitos empilháveis (effects.ts) compõem sobre o glow legado.
      const effectsCss = effectsToCss(element.effects, previewScale, {
        allowStroke: element.kind === "title",
        forceMaskImage: element.kind === "shape" && element.shape === "arrow",
      });

      // Fundo animado (backgrounds.ts): canvas função do playhead
      // (tempo relativo ao início), na caixa do elemento. A ordem na
      // lista manda no z-order, como os outros elementos.
      if (element.kind === "background") {
        return <div
          key={element.id}
          className="mg-element mg-background"
          style={{
            ...containerStyle,
            width: element.width * previewScale,
            height: element.height * previewScale,
            filter: effectsCss.filter,
            clipPath: effectsCss.clipPath,
            maskImage: effectsCss.maskImage,
            WebkitMaskImage: effectsCss.WebkitMaskImage,
            maskComposite: effectsCss.maskComposite,
            WebkitMaskComposite: effectsCss.WebkitMaskComposite,
          }}
        >
          <BackgroundPreview
            spec={element.background ?? defaultBackground()}
            width={element.width}
            height={element.height}
            relativeMs={playheadMs - element.startMs}
            previewScale={previewScale}
          />
        </div>;
      }

      if (element.kind === "title") {
        const textShadow = [
          "0 4px 24px rgba(0,0,0,.55)",
          // 2 camadas (antes 3): mesmo halo, menos pintura por frame.
          ...(glow ? [
            `0 0 ${glowRadiusPx}px ${glowColor}`,
            `0 0 ${glowRadiusPx * 2.2}px ${captionBackgroundRgba(element.glowColor, element.glowIntensity * 0.6)}`,
          ] : []),
        ].join(", ");
        return <div
          key={element.id}
          className={"mg-element mg-title" + pulseClass}
          style={{
            ...containerStyle,
            ...glowVars,
            width: element.width * previewScale,
            color: element.color,
            fontSize: fitFontSizeToSafeBox(element.text, element.fontSize, Math.min(SAFE_TEXT_WIDTH_PX, element.width - 64), Math.max(180, element.height), 3) * previewScale,
            textShadow,
            filter: effectsCss.filter,
            clipPath: effectsCss.clipPath,
            maskImage: effectsCss.maskImage,
            WebkitMaskImage: effectsCss.WebkitMaskImage,
            maskComposite: effectsCss.maskComposite,
            WebkitMaskComposite: effectsCss.WebkitMaskComposite,
            WebkitTextStroke: effectsCss.WebkitTextStroke,
          }}
        >
          {highlightedText(element)}
        </div>;
      }

      const dropShadow = glow
        ? `drop-shadow(0 0 ${glowRadiusPx * 1.6}px ${glowColor})`
        : undefined;

      if (element.kind === "lower-third") {
        return <div
          key={element.id}
          className={"mg-element mg-lower-third" + pulseClass}
          style={{
            ...containerStyle,
            ...glowVars,
            width: element.width * previewScale,
            height: element.height * previewScale,
            background: element.backgroundColor,
            borderLeft: `${Math.max(3, 14 * previewScale)}px solid ${element.accentColor}`,
            borderRadius: 18 * previewScale,
            padding: `0 ${36 * previewScale}px`,
            color: element.color,
            fontSize: fitFontSizeToSafeBox(element.text, element.fontSize, Math.min(SAFE_TEXT_WIDTH_PX, element.width - 110), element.height - 24, 3) * previewScale,
            filter: [dropShadow, effectsCss.filter].filter(Boolean).join(" ") || undefined,
            clipPath: effectsCss.clipPath,
            maskImage: effectsCss.maskImage,
            WebkitMaskImage: effectsCss.WebkitMaskImage,
            maskComposite: effectsCss.maskComposite,
            WebkitMaskComposite: effectsCss.WebkitMaskComposite,
          }}
        >
          <span>{highlightedText(element)}</span>
        </div>;
      }

      // Shape layer vetorial (shapes.ts): SVG com dash de trim paths.
      // O caminho vive em coordenadas da caixa (viewBox), então o traço
      // escala junto; overflow visível para a ponta da seta.
      if (element.vector) {
        const spec = element.vector;
        const relativeMs = playheadMs - element.startMs;
        const dash = trimDash(element.shape, spec, element.width, element.height, relativeMs);
        const head = arrowHeadPoints(element.shape, spec, element.width, element.height, relativeMs);
        const d = vectorPathD(element.shape, spec, element.width, element.height);
        return <div
          key={element.id}
          className={"mg-element mg-shape" + pulseClass}
          style={{
            ...containerStyle,
            ...glowVars,
            width: element.width * previewScale,
            height: element.height * previewScale,
            filter: [dropShadow, effectsCss.filter].filter(Boolean).join(" ") || undefined,
            clipPath: effectsCss.clipPath,
            maskImage: effectsCss.maskImage,
            WebkitMaskImage: effectsCss.WebkitMaskImage,
            maskComposite: effectsCss.maskComposite,
            WebkitMaskComposite: effectsCss.WebkitMaskComposite,
          }}
        >
          <svg
            width={element.width * previewScale}
            height={element.height * previewScale}
            viewBox={`0 0 ${element.width} ${element.height}`}
            style={{ display: "block", overflow: "visible" }}
          >
            {spec.fillEnabled && isClosedVectorShape(element.shape) && (
              <path d={d} fill={spec.fillColor} fillOpacity={spec.fillOpacity} stroke="none" />
            )}
            {dash.visibleLength > 0.01 && (
              <path
                d={d}
                fill="none"
                stroke={spec.strokeColor}
                strokeWidth={spec.strokeWidth}
                strokeLinecap={spec.roundCap ? "round" : "butt"}
                strokeLinejoin="round"
                strokeDasharray={dash.strokeDasharray}
                strokeDashoffset={dash.strokeDashoffset}
              />
            )}
            {head && (
              <polygon
                points={head.map(point => `${point.x},${point.y}`).join(" ")}
                fill={spec.strokeColor}
                stroke={spec.strokeColor}
                strokeWidth={Math.min(4, spec.strokeWidth / 3)}
                strokeLinejoin="round"
              />
            )}
          </svg>
        </div>;
      }

      const shapeStyle: CSSProperties = {
        ...containerStyle,
        ...glowVars,
        width: element.width * previewScale,
        height: element.height * previewScale,
        background: element.color,
        filter: [dropShadow, effectsCss.filter].filter(Boolean).join(" ") || undefined,
        maskImage: effectsCss.maskImage,
        WebkitMaskImage: effectsCss.WebkitMaskImage,
        maskComposite: effectsCss.maskComposite,
        WebkitMaskComposite: effectsCss.WebkitMaskComposite,
      };
      if (effectsCss.clipPath) shapeStyle.clipPath = effectsCss.clipPath;
      if (element.shape === "rounded-rect") shapeStyle.borderRadius = 28 * previewScale;
      if (element.shape === "circle") shapeStyle.borderRadius = "50%";
      if (element.shape === "line" || element.shape === "underline") shapeStyle.borderRadius = 999;
      if (element.shape === "arrow") {
        shapeStyle.clipPath = "polygon(0% 32%, 52% 32%, 52% 0%, 100% 50%, 52% 100%, 52% 68%, 0% 68%)";
      }
      return <div key={element.id} className={"mg-element mg-shape" + pulseClass} style={shapeStyle} />;
    })}
  </>;
}

export default memo(ElementPreview);
