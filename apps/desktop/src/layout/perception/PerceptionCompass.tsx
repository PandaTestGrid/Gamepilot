interface Props { readonly angle: number | null }

/** Screen-relative bearing: up/north is 0°, clockwise is positive, not geographic north. */
export function PerceptionCompass({ angle }: Props) {
  const bearing = angle !== null && Number.isFinite(angle) ? ((angle % 360) + 360) % 360 : null;
  return <figure className="flex shrink-0 flex-col items-center py-1">
    <svg role="img" aria-label="朝向指南针" viewBox="0 0 144 144" className="h-36 w-36 text-dim">
      <circle cx="72" cy="72" r="45" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.6" />
      {Array.from({ length: 16 }, (_, index) => <line key={index} x1="72" y1="27" x2="72" y2={index % 4 === 0 ? 34 : 30} transform={`rotate(${index * 22.5} 72 72)`} stroke="currentColor" strokeWidth="1" opacity={index % 4 === 0 ? 1 : 0.45} />)}
      <g fill="currentColor" fontSize="12" textAnchor="middle" dominantBaseline="middle">
        <text x="72" y="13">北</text><text x="131" y="72">东</text><text x="72" y="131">南</text><text x="13" y="72">西</text>
      </g>
      {bearing !== null ? <g data-testid="compass-needle" transform={`rotate(${bearing} 72 72)`} className="text-brand">
        <path d="M72 37 L79 76 L72 71 L65 76 Z" fill="currentColor" />
        <path d="M72 107 L77 76 L72 79 L67 76 Z" fill="currentColor" opacity="0.25" />
      </g> : null}
      <circle cx="72" cy="72" r="3" className={bearing !== null ? 'text-brand' : 'text-dim'} fill="currentColor" />
    </svg>
    {bearing !== null ? <figcaption className="text-badge tabular-nums text-fg">{bearing.toFixed(1)}°</figcaption> : null}
  </figure>;
}
