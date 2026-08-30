export function TableSkeleton({ rows = 10 }: { rows?: number }) {
  return (
    <div className="options-page">
      {/* Show controls header immediately */}
      <div className="options-controls" style={{ marginBottom: '20px' }}>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
          <div className="skeleton-cell skeleton-header" style={{ width: '120px', height: '36px' }} />
          <div className="skeleton-cell skeleton-header" style={{ width: '120px', height: '36px' }} />
          <div className="skeleton-cell skeleton-header" style={{ width: '150px', height: '36px' }} />
          <div className="skeleton-cell skeleton-header" style={{ width: '100px', height: '36px' }} />
        </div>
      </div>

      {/* Table skeleton */}
      <div className="options-table-container">
        <table className="options-table">
          <thead>
            <tr>
              <th><div className="skeleton-cell skeleton-header" /></th>
              <th><div className="skeleton-cell skeleton-header" /></th>
              <th><div className="skeleton-cell skeleton-header" /></th>
              <th><div className="skeleton-cell skeleton-header" /></th>
              <th><div className="skeleton-cell skeleton-header" /></th>
              <th><div className="skeleton-cell skeleton-header" /></th>
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rows }).map((_, i) => (
              <tr key={i} className="skeleton-row">
                <td><div className="skeleton-cell" /></td>
                <td><div className="skeleton-cell" /></td>
                <td><div className="skeleton-cell" /></td>
                <td><div className="skeleton-cell" /></td>
                <td><div className="skeleton-cell" /></td>
                <td><div className="skeleton-cell" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
