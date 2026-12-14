// Formatação compartilhada de tamanhos em disco/download.
// Implementação única usada por Configurações, Audio Studio e TaskCenter.
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  if (index === 0) return `${Math.round(value)} B`;
  // GB/TB com até 2 casas (modelos grandes), KB/MB com até 1; zeros finais
  // são removidos para não mostrar "340.0 MB" ou "9.00 GB".
  const decimals = index >= 3 ? 2 : 1;
  const text = value.toFixed(decimals).replace(/\.?0+$/, "");
  return `${text} ${units[index]}`;
}
