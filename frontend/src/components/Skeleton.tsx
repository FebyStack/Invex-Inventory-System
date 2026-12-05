type BlockProps = { width?: number | string; height?: number | string; radius?: number | string; style?: React.CSSProperties; className?: string };

export function Skeleton({ width = '100%', height = 14, radius = 6, style, className = '' }: BlockProps) {
  return <span className={`skel ${className}`.trim()} style={{ display: 'block', width, height, borderRadius: radius, flexShrink: 0, ...style }} aria-hidden="true" />;
}

export function SkeletonText({ lines = 3, lineHeight = 12, gap = 10 }: { lines?: number; lineHeight?: number; gap?: number }) {
  return (
    <div aria-hidden="true">
      {Array.from({ length: lines }).map((_, i) => (
        <Skeleton key={i} height={lineHeight} width={i === lines - 1 ? '62%' : '100%'} style={{ marginBottom: i === lines - 1 ? 0 : gap }} />
      ))}
    </div>
  );
}

export function SkeletonCards({ count = 4, minHeight = 118 }: { count?: number; minHeight?: number }) {
  return (
    <>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="skel-card" style={{ minHeight }} aria-hidden="true">
          <Skeleton width={90} height={10} style={{ marginBottom: 18 }} />
          <Skeleton width={120} height={28} style={{ marginBottom: 12 }} />
          <Skeleton width={140} height={10} />
        </div>
      ))}
    </>
  );
}

type Cell = { w?: number | string; h?: number; lines?: number; circle?: number; pill?: number; right?: boolean };
export function TableSkeletonRows({ rows = 6, cols, rowHeight = 56 }: { rows?: number; cols: Cell[]; rowHeight?: number }) {
  return (
    <>
      {Array.from({ length: rows }).map((_, r) => (
        <tr key={r} aria-hidden="true" className="skel-row">
          {cols.map((c, i) => (
            <td key={i} style={{ height: rowHeight, verticalAlign: 'middle', ...(c.right ? { textAlign: 'right' } : {}) }}>
              {c.circle ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: 38 }}>
                  <Skeleton width={c.circle} height={c.circle} radius={c.circle} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <Skeleton width={c.w ?? '70%'} height={c.h ?? 12} style={{ marginBottom: c.lines === 2 ? 8 : 0 }} />
                    {c.lines === 2 && <Skeleton width="45%" height={10} />}
                  </div>
                </div>
              ) : c.pill ? (
                <Skeleton width={c.pill} height={24} radius={999} style={c.right ? { marginLeft: 'auto' } : undefined} />
              ) : c.lines === 2 ? (
                <div style={{ minHeight: 30 }}>
                  <Skeleton width={c.w ?? '70%'} height={c.h ?? 12} style={{ marginBottom: 8 }} />
                  <Skeleton width="45%" height={10} />
                </div>
              ) : (
                <Skeleton width={c.w ?? '60%'} height={c.h ?? 12} style={c.right ? { marginLeft: 'auto' } : undefined} />
              )}
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

export function PageLoadingSkeleton({ children }: { children: React.ReactNode }) {
  return <div aria-hidden="true" className="page-loading-skel">{children}</div>;
}
