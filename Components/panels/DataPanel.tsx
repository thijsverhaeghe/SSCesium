import React from "react";
import type { Catalog } from "@/lib/catalog";
import type { EngineSnapshot } from "@/lib/engine";
import type { BackendPreference } from "@/lib/propagator";
import { apiMessage, readApiJson } from "@/lib/apiJson";
import { fmtDuration, fmtInt, fmtUtc } from "@/lib/format";
import { Button, KeyValue, Section, Segmented } from "../ui/controls";

const USER_KEY = "ssc-spacetrack-username";
// Set at sign-in by middleware.ts when the site is password protected.
const signedIn = () => typeof document !== "undefined" && /(?:^|;\s*)ssc_signed_in=1(?:;|$)/.test(document.cookie);

export function DataPanel({
  tokenRequired,
  catalog,
  snap,
  backendPref,
  onBackend,
}: {
  /** The site asks for an update token (APP_UPDATE_TOKEN). */
  tokenRequired: boolean;
  catalog: Catalog;
  snap: EngineSnapshot | null;
  backendPref: BackendPreference;
  onBackend: (b: BackendPreference) => void;
}) {
  const [username, setUsername] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [token, setToken] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<{ ok: boolean; text: string } | null>(null);

  React.useEffect(() => {
    setUsername(localStorage.getItem(USER_KEY) ?? "");
    // Older versions stored the password in plain text; remove it.
    localStorage.removeItem("spacetrack-password");
    localStorage.removeItem("spacetrack-username");
  }, []);

  const update = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username || !password) return;
    setBusy(true);
    setStatus({ ok: true, text: "Downloading the catalogue from Space-Track… (this can take ~20 s)" });
    localStorage.setItem(USER_KEY, username);
    try {
      const res = await fetch("/api/update-tle", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { "x-update-token": token } : {}) },
        body: JSON.stringify({ username, password }),
      });
      const result = await readApiJson(res);
      if (!res.ok) throw new Error(apiMessage(result, "Update failed"));
      setPassword("");
      if (result.storageType === "none") {
        setStatus({ ok: false, text: apiMessage(result, "Not stored.") });
      } else {
        setStatus({ ok: true, text: `${apiMessage(result, "Updated.")} Reloading…` });
        setTimeout(() => window.location.reload(), 1500);
      }
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : "Update failed" });
    } finally {
      setBusy(false);
    }
  };

  const ageMs = (snap?.simMs ?? Date.now()) - catalog.medianEpochMs;

  return (
    <>
      <Section title="Catalogue">
        <KeyValue
          rows={[
            ["Objects", fmtInt(catalog.objects.length)],
            ["Median TLE epoch", fmtUtc(catalog.medianEpochMs, false)],
            ["Propagation span", `${ageMs >= 0 ? "+" : "−"}${fmtDuration(ageMs)} from epoch`],
            ["Downloaded", catalog.generated ? fmtUtc(Date.parse(catalog.generated), false) : "—"],
            ["Metadata", catalog.hasMetadata ? "type, country, RCS, launch" : "none (types guessed from names)"],
            ["Source", catalog.source],
          ]}
        />
      </Section>

      <Section title="Update from Space-Track">
        <form className="ui-form" onSubmit={update}>
          <input
            className="ui-input"
            autoComplete="username"
            placeholder="Space-Track username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
          <input
            className="ui-input"
            type="password"
            autoComplete="current-password"
            placeholder="Password (not stored)"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          {tokenRequired && (
            <input className="ui-input" type="password" placeholder="Update token (required by this site)" value={token} onChange={(e) => setToken(e.target.value)} />
          )}
          <Button type="submit" variant="primary" disabled={busy || !username || !password}>
            {busy ? "Updating…" : "Download latest catalogue"}
          </Button>
        </form>
        {status && <p className={status.ok ? "ui-ok small" : "ui-warn small"}>{status.text}</p>}
        <p className="ui-muted small">
          Downloads all on-orbit objects with an element set from the last 30 days (GP class), including object type,
          owner and radar cross-section size.
        </p>
      </Section>

      <Section title="Propagation & performance">
        <Segmented<BackendPreference>
          value={backendPref}
          onChange={onBackend}
          options={[
            { value: "gpu", label: "GPU (WebGPU / WebGL)" },
            { value: "cpu", label: "CPU (WASM)" },
          ]}
        />
        <KeyValue
          rows={[
            ["Backend", snap?.backend ?? "—"],
            ["SGP4, all objects", snap ? `${snap.propMs.toFixed(1)} ms` : "—"],
            ["Frame rate", snap ? `${Math.round(snap.fps)} fps` : "—"],
            ["Objects drawn", snap ? fmtInt(snap.shown) : "—"],
          ]}
        />
      </Section>

      <Section title="About" defaultOpen={false}>
        <p className="ui-muted small">
          Belgian Space Security Centre. GPU SGP4 by{" "}
          <a href="https://github.com/Kayhan-Space/sgp4gl" target="_blank" rel="noreferrer">
            sgp4.gl
          </a>
          , rendering by{" "}
          <a href="https://cesium.com/platform/cesiumjs/" target="_blank" rel="noreferrer">
            CesiumJS
          </a>
          , orbital data from{" "}
          <a href="https://www.space-track.org" target="_blank" rel="noreferrer">
            Space-Track.org
          </a>
          . The sensor and orbit-determination models are simplified for visualisation.
        </p>
      </Section>

      {signedIn() && (
        <p className="ui-muted small">
          <a href="/logout">Sign out</a> of this site on this browser.
        </p>
      )}
    </>
  );
}
