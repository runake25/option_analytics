import React from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import HistoricalChart from '../components/HistoricalChart';

const OptionDetail: React.FC = () => {
  const { instrumentName } = useParams<{ instrumentName: string }>();
  const navigate = useNavigate();

  if (!instrumentName) {
    return (
      <div style={{ padding: '20px', color: '#ef4444' }}>
        <p>Error: Invalid instrument name</p>
        <button onClick={() => navigate('/')}>← Back to Options Table</button>
      </div>
    );
  }

  // Safely decode URI component once with error handling
  let decodedName: string;
  try {
    decodedName = decodeURIComponent(instrumentName);
  } catch (error) {
    // Handle malformed URI
    return (
      <div style={{ padding: '20px', color: '#ef4444' }}>
        <p>Error: Malformed instrument name in URL</p>
        <p style={{ fontSize: '12px', color: '#9ca3af' }}>
          {error instanceof Error ? error.message : 'Invalid URI encoding'}
        </p>
        <button 
          onClick={() => navigate('/')}
          style={{
            marginTop: '10px',
            padding: '10px 20px',
            backgroundColor: '#374151',
            color: '#fff',
            border: 'none',
            borderRadius: '4px',
            cursor: 'pointer',
          }}
        >
          ← Back to Options Table
        </button>
      </div>
    );
  }

  return (
    <div style={{ padding: '20px', maxWidth: '1400px', margin: '0 auto' }}>
      <button
        onClick={() => navigate('/')}
        style={{
          padding: '10px 20px',
          marginBottom: '20px',
          backgroundColor: '#374151',
          color: '#fff',
          border: 'none',
          borderRadius: '4px',
          cursor: 'pointer',
        }}
      >
        ← Back to Options Table
      </button>

      <h1 style={{ color: '#fff', marginBottom: '20px' }}>
        {decodedName}
      </h1>

      <HistoricalChart instrumentName={decodedName} />
    </div>
  );
};

export default OptionDetail;
