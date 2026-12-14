import { memo, type CSSProperties } from "react";
import { captionBackgroundRgba } from "./caption-style";
import { motionElementEntranceState, parseHighlightedText } from "./elements";
import type { MotionElement } from "./elements";

type Props = {
  elements: MotionElement[];
  playheadMs: number;
  /** Editor pixels per canvas pixel (canvas = 1080x1920). */
  previewScale: number;
  totalDurationMs: number;
  selectedElementId: string | null;
  playing: boolean;
};

function highlightedText(element: MotionElement) {
  return parseHighlightedText(element.text).map((segment, index) => (
    <span key={index} style={segment.highlight ? { color: element.accentColor } : undefined}>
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
function ElementPreview({ elements, playheadMs, previewScale, totalDurationMs, selectedElementId, playing }: Props) {
  const active = elements.filter(element => {
    if (element.visible === false) return false;
    if (element.kind === "progress-bar") return totalDurationMs > 0;
    if (playheadMs >= element.startMs && playheadMs < element.endMs) return true;
    // Keep the selected element visible while editing, like text layers.
    return !playing && element.id === selectedElementId;
  });
  const ordered = [...active.filter(item => item.kind !== "progress-bar"), ...active.filter(item => item.kind === "progress-bar")];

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

      const entrance = motionElementEntranceState(element, playheadMs, previewScale);
      const glow = element.glowEnabled && element.glowRadius > 0 && element.glowIntensity > 0;
      const glowColor = captionBackgroundRgba(element.glowColor, element.glowIntensity);
      const glowRadiusPx = element.glowRadius * previewScale;
      const containerStyle: CSSProperties = {
        left: element.x + "%",
        top: element.y + "%",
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
            fontSize: element.fontSize * previewScale,
            textShadow,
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
            fontSize: element.fontSize * previewScale,
            filter: dropShadow,
          }}
        >
          <span>{highlightedText(element)}</span>
        </div>;
      }

      const shapeStyle: CSSProperties = {
        ...containerStyle,
        ...glowVars,
        width: element.width * previewScale,
        height: element.height * previewScale,
        background: element.color,
        filter: dropShadow,
      };
      if (element.shape === "rounded-rect") shapeStyle.borderRadius = 28 * previewScale;
      if (element.shape === "circle") shapeStyle.borderRadius = "50%";
      if (element.shape === "line") shapeStyle.borderRadius = 999;
      if (element.shape === "arrow") {
        shapeStyle.clipPath = "polygon(0% 32%, 52% 32%, 52% 0%, 100% 50%, 52% 100%, 52% 68%, 0% 68%)";
      }
      return <div key={element.id} className={"mg-element mg-shape" + pulseClass} style={shapeStyle} />;
    })}
  </>;
}

export default memo(ElementPreview);
