/** A line with no axes, for the shape of a series beside its latest figure, which says what it is. */
export function Sparkline({
  values,
  width = 96,
  height = 28,
  color = "var(--accent-400)",
}: {
  /** one value per step; null leaves a gap */
  values: (number | null)[];
  width?: number;
  height?: number;
  color?: string;
}) {
  const known = values.filter((v): v is number => v !== null);
  if (known.length < 2) return null;
  const low = Math.min(...known);
  const span = Math.max(...known) - low || 1;
  // Room for the dot at the end and the width of the stroke.
  const x = (i: number) => 2 + (i / (values.length - 1)) * (width - 5);
  const y = (v: number) => height - 3 - ((v - low) / span) * (height - 6);
  let path = "";
  let drawing = false;
  values.forEach((v, i) => {
    if (v === null) drawing = false;
    else {
      path += `${drawing ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
      drawing = true;
    }
  });
  const last = values.findLastIndex((v) => v !== null);
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <path d={path} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(last)} cy={y(values[last]!)} r={2.5} fill={color} />
    </svg>
  );
}
