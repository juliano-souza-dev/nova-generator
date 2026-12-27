import { useMemo } from "react";
import { rigDataUriAt } from "./rig";
import type { RigTag } from "./rig";

/**
 * Preview do rig: mesmo SVG (troca de assets) que o export desenha.
 * relMs = playhead - início do overlay; a pose é função pura do tempo.
 */
export default function RigPreview({ tag, relMs, style }: {
  tag: RigTag;
  relMs: number;
  style?: React.CSSProperties;
}) {
  // Amostra a cada 40ms (mesma grade do runtime da composição).
  const step = Math.max(0, Math.floor(relMs / 40) * 40);
  const src = useMemo(() => rigDataUriAt(tag, step), [tag, step]);
  return <img src={src} alt={"Personagem rig " + tag.character} draggable={false}
    style={{ width: "100%", height: "100%", objectFit: "contain", display: "block", ...style }} />;
}
