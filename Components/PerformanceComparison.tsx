"use client";

import dynamic from "next/dynamic";
import React from "react";
import type { CesiumType } from "../types/cesium";
import { TLE } from "@/types/tle";

const CesiumComponentCPU = dynamic(() => import("./CesiumComponent_CPU"), {
  ssr: false,
});

const CesiumComponentGPU = dynamic(() => import("./CesiumComponent"), {
  ssr: false,
});

type ComponentType = "CPU" | "GPU";

interface PerformanceStats {
  fps: number;
  avgFrameTime: number;
  minFrameTime: number;
  maxFrameTime: number;
  frameTimeVariance: number;
  smoothnessScore: number;
  totalFrames: number;
  displayRefreshRate: number;
}

export const PerformanceComparison: React.FunctionComponent<{
  TLEs: TLE[];
}> = ({ TLEs }) => {
  const [CesiumJs, setCesiumJs] = React.useState<CesiumType | null>(null);
  const [selectedComponent, setSelectedComponent] =
    React.useState<ComponentType>("CPU");
  const [stats, setStats] = React.useState<PerformanceStats>({
    fps: 0,
    avgFrameTime: 0,
    minFrameTime: 0,
    maxFrameTime: 0,
    frameTimeVariance: 0,
    smoothnessScore: 0,
    totalFrames: 0,
    displayRefreshRate: 60,
  });

  const frameTimesRef = React.useRef<number[]>([]);
  const lastFrameTimeRef = React.useRef<number>(performance.now());
  const animationFrameRef = React.useRef<number>();

  React.useEffect(() => {
    if (CesiumJs !== null) return;
    const CesiumImportPromise = import("cesium");
    Promise.all([CesiumImportPromise]).then((promiseResults) => {
      const { ...Cesium } = promiseResults[0];
      setCesiumJs(Cesium);
    });
  }, [CesiumJs]);

  // Performance monitoring
  React.useEffect(() => {
    // Detect display refresh rate
    let refreshRateDetected = 60;
    const detectRefreshRate = () => {
      const start = performance.now();
      let frameCount = 0;
      const measure = () => {
        frameCount++;
        if (frameCount < 60) {
          requestAnimationFrame(measure);
        } else {
          const elapsed = performance.now() - start;
          refreshRateDetected = Math.round(60000 / elapsed);
        }
      };
      requestAnimationFrame(measure);
    };
    detectRefreshRate();

    const measurePerformance = () => {
      const now = performance.now();
      const frameTime = now - lastFrameTimeRef.current;
      lastFrameTimeRef.current = now;

      // Keep last 240 frames (2 seconds at 120fps, 4 seconds at 60fps)
      frameTimesRef.current.push(frameTime);
      if (frameTimesRef.current.length > 240) {
        frameTimesRef.current.shift();
      }

      // Update stats every 30 frames
      if (
        frameTimesRef.current.length % 30 === 0 &&
        frameTimesRef.current.length > 0
      ) {
        const times = frameTimesRef.current;
        const avgFrameTime = times.reduce((a, b) => a + b, 0) / times.length;
        const minFrameTime = Math.min(...times);
        const maxFrameTime = Math.max(...times);

        // Calculate variance for smoothness
        const variance =
          times.reduce(
            (acc, time) => acc + Math.pow(time - avgFrameTime, 2),
            0
          ) / times.length;
        const standardDeviation = Math.sqrt(variance);

        // Smoothness score: lower variance = higher smoothness (0-100 scale)
        const smoothnessScore = Math.max(0, 100 - standardDeviation * 2);

        setStats({
          fps: Math.round(1000 / avgFrameTime),
          avgFrameTime: Math.round(avgFrameTime * 100) / 100,
          minFrameTime: Math.round(minFrameTime * 100) / 100,
          maxFrameTime: Math.round(maxFrameTime * 100) / 100,
          frameTimeVariance: Math.round(variance * 100) / 100,
          smoothnessScore: Math.round(smoothnessScore),
          totalFrames: frameTimesRef.current.length,
          displayRefreshRate: refreshRateDetected,
        });
      }

      animationFrameRef.current = requestAnimationFrame(measurePerformance);
    };

    animationFrameRef.current = requestAnimationFrame(measurePerformance);

    return () => {
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
      }
    };
  }, []);

  // Reset stats when switching components
  React.useEffect(() => {
    frameTimesRef.current = [];
    setStats({
      fps: 0,
      avgFrameTime: 0,
      minFrameTime: 0,
      maxFrameTime: 0,
      frameTimeVariance: 0,
      smoothnessScore: 0,
      totalFrames: 0,
      displayRefreshRate: 60,
    });
  }, [selectedComponent]);

  // In PerformanceComparison.tsx, modify the state initialization:
  const [username, setUsername] = React.useState<string>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('spacetrack-username') || '';
    }
    return '';
  });

  const [password, setPassword] = React.useState<string>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('spacetrack-password') || '';
    }
    return '';
  });

  // Add useEffect to save to localStorage when values change:
  React.useEffect(() => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('spacetrack-username', username);
    }
  }, [username]);

  React.useEffect(() => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('spacetrack-password', password);
    }
  }, [password]);

  // Add state for update status
  const [isUpdating, setIsUpdating] = React.useState(false);
  const [updateStatus, setUpdateStatus] = React.useState<string>('');

  // Function to update TLE data
  const handleUpdateTLE = async () => {
    if (!username || !password) {
      setUpdateStatus('Please enter both username and password');
      return;
    }

    setIsUpdating(true);
    setUpdateStatus('Updating TLE data...');

    try {
      const response = await fetch('/api/update-tle', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ username, password }),
      });

      const result = await response.json();

      if (response.ok) {
        setUpdateStatus(result.message);
        
        // Enhanced logging for debugging
        console.log('Full update result:', result);
        
        // Show detailed status information
        const statusDetails = [
          `Storage: ${result.storageType || 'unknown'}`,
          `Environment: ${result.isVercel ? 'Vercel' : 'Local'}`,
          `Blob Available: ${result.hasVercelBlob ? 'Yes' : 'No'}`,
          `Data Size: ${result.dataLength} chars`,
          result.blobUrl ? `Blob URL: ${result.blobUrl.substring(0, 50)}...` : null
        ].filter(Boolean).join(' | ');
        
        console.log('Status details:', statusDetails);
        
        // Show result message with more context
        if (result.note) {
          setTimeout(() => {
            setUpdateStatus(`${result.message} - ${result.note}`);
          }, 2000);
          
          setTimeout(() => {
            setUpdateStatus('');
          }, 10000); // Show longer for important notes
        } else {
          // Only reload if we have successful persistent storage
          if (result.storageType === 'vercel-blob' || result.storageType === 'local-file') {
            setTimeout(() => {
              setUpdateStatus('Update complete. Reloading...');
              setTimeout(() => {
                window.location.reload();
              }, 1000);
            }, 2000);
          } else {
            setTimeout(() => {
              setUpdateStatus('');
            }, 5000);
          }
        }
      } else {
        const errorMsg = result.error ? `${result.message || 'Update failed'}: ${result.error}` : result.message || 'Update failed';
        setUpdateStatus(`Error: ${errorMsg}`);
        console.error('API Error Response:', result);
      }
    } catch (error) {
      setUpdateStatus('Network error: Failed to update TLE data');
      console.error('Network/Fetch error:', error);
    } finally {
      setIsUpdating(false);
      // Clear status after 8 seconds for error messages
      setTimeout(() => {
        if (updateStatus.includes('Error') || updateStatus.includes('Failed')) {
          setUpdateStatus('');
        }
      }, 8000);
    }
  };

  const renderComponent = () => {
    if (!CesiumJs) return null;

    switch (selectedComponent) {
      case "CPU":
        return <CesiumComponentCPU CesiumJs={CesiumJs} TLEs={TLEs}/>;
      case "GPU":
        return <CesiumComponentGPU CesiumJs={CesiumJs} TLEs={TLEs}/>;
      default:
        return <CesiumComponentGPU CesiumJs={CesiumJs} TLEs={TLEs}/>;
    }
  };

  const getPerformanceColor = (
    value: number,
    type: "fps" | "frameTime" | "smoothness"
  ) => {
    switch (type) {
      case "fps":
        if (value >= 110) return "#00ff00"; // Green for high refresh rate
        if (value >= 55) return "#66ff66"; // Light green for good FPS
        if (value >= 30) return "#ffff00"; // Yellow for okay FPS
        return "#ff0000"; // Red for poor FPS
      case "frameTime":
        if (value <= 8.5) return "#00ff00"; // Green for 120fps+ frames
        if (value <= 18) return "#66ff66"; // Light green for 60fps frames
        if (value <= 33) return "#ffff00"; // Yellow for 30fps frames
        return "#ff0000"; // Red for slow frames
      case "smoothness":
        if (value >= 80) return "#00ff00"; // Green for smooth
        if (value >= 60) return "#ffff00"; // Yellow for okay
        return "#ff0000"; // Red for choppy
      default:
        return "#ffffff";
    }
  };

  const getComponentDescription = (type: ComponentType) => {
    switch (type) {
      case "CPU":
        return "Pure JavaScript SGP4 - Baseline performance";
      case "GPU":
        return "WASM + WebGPU Batch Propagation - High-throughput performance";
      default:
        return "";
    }
  };

  return (
    <div style={{ position: "relative", height: "100vh", width: "100vw" }}>
      {/* Logo overlay */}
      <div
        style={{
          position: "absolute",
          top: "20px",
          left: "20px",
          zIndex: 1000,
          background: "rgba(0, 0, 0, 0.9)",
          color: "white",
          padding: "15px",
          borderRadius: "8px",
          fontFamily: "monospace",
          fontSize: "12px",
          alignItems: "center",
          display: "flex",
          gap: "12px",
          minWidth: "320px",
        }}
      >
        <img src="/SSC.png" alt="Logo" style={{
        height: "102px",
        width: "102px",
          }} 
        />
      <div>
        <div
          style={{ marginBottom: "15px", fontWeight: "bold", fontSize: "14px" }}
        >
          Belgian Space Security Centre
        </div>

        {/* Mode Selection */}
        <div
          style={{
            display: "flex",
            flexDirection: "row",
            gap: "16px",
            marginBottom: "15px",
          }}
        >
          {(["CPU", "GPU"] as ComponentType[]).map((type) => (
            <label key={type} style={{ cursor: "pointer", padding: "4px" }}>
              <input
                type="radio"
                value={type}
                checked={selectedComponent === type}
                onChange={(e) =>
                  setSelectedComponent(e.target.value as ComponentType)
                }
                style={{ marginRight: "8px" }}
              />
              <span
                style={{
                  fontWeight: selectedComponent === type ? "bold" : "normal",
                }}
              >
                {type.charAt(0).toUpperCase() + type.slice(1)}
              </span>
            </label>
          ))}
        </div>

        {/* Add an option to enter the space-track username and password in two fill in boxes*/}
        {/* Space-Track Credentials */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "6px",
            marginBottom: "10px",
            maxWidth: "280px",
          }}
        >
          <input
            type="text"
            placeholder="Space-Track Username"
            value={username}
            onChange={e => setUsername(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && username && password && !isUpdating) {
                handleUpdateTLE();
              }
            }}
            style={{
              padding: "6px",
              borderRadius: "4px",
              border: "1px solid #ccc",
              fontSize: "12px",
              width: "100%",
            }}
          />
          <input
            type="password"
            placeholder="Space-Track Password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && username && password && !isUpdating) {
                handleUpdateTLE();
              }
            }}
            style={{
              padding: "6px",
              borderRadius: "4px",
              border: "1px solid #ccc",
              fontSize: "12px",
              width: "100%",
            }}
          />
          <button
            onClick={handleUpdateTLE}
            disabled={isUpdating || !username || !password}
            style={{
              padding: "8px 12px",
              borderRadius: "4px",
              border: "none",
              backgroundColor: isUpdating || !username || !password ? "#666" : "#007acc",
              color: "white",
              fontSize: "12px",
              cursor: isUpdating || !username || !password ? "not-allowed" : "pointer",
              marginTop: "4px",
            }}
          >
            {isUpdating ? "Updating..." : "Update TLE Data"}
          </button>
          {updateStatus && (
            <div
              style={{
                fontSize: "11px",
                marginTop: "4px",
                color: updateStatus.includes("Error") || updateStatus.includes("Failed") ? "#ff6b6b" : "#4CAF50",
              }}
            >
              {updateStatus}
            </div>
          )}
        </div>

        {/* Description */}
        <div
          style={{
            fontSize: "11px",
            fontStyle: "italic",
            marginBottom: "15px",
            maxWidth: "280px",
          }}
        >
          (currently monitoring {TLEs.length.toLocaleString()}{" "} satellites)
        </div>
        </div>

        
        
      </div>

      {renderComponent()}
    </div>
  );
};

export default PerformanceComparison;
