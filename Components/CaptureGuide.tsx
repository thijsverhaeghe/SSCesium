import React from "react";

// Marks the part of the view that a movie records: the output is a centred
// crop of the full view (the sidebar and other panels are never recorded).
// `dim` darkens everything outside it (while framing); without it only the
// outline is drawn (during a live recording).

function useViewport(): [number, number] {
  const [vp, setVp] = React.useState<[number, number]>(() =>
    typeof window === "undefined" ? [1920, 1080] : [window.innerWidth, window.innerHeight]
  );
  React.useEffect(() => {
    const onResize = () => setVp([window.innerWidth, window.innerHeight]);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return vp;
}

export function CaptureGuide({ dims, dim, label }: { dims: [number, number]; dim: boolean; label?: string }) {
  const [vw, vh] = useViewport();
  const aspect = dims[0] / dims[1];
  let w = vw;
  let h = vh;
  if (w / h > aspect) w = h * aspect;
  else h = w / aspect;
  return (
    <div className={`capture-guide${dim ? " is-dim" : ""}`} aria-hidden="true">
      <div className="capture-guide__frame" style={{ left: (vw - w) / 2, top: (vh - h) / 2, width: w, height: h }}>
        {label && <span className="capture-guide__label">{label}</span>}
      </div>
    </div>
  );
}
