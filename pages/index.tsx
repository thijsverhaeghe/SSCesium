import Head from "next/head";
import dynamic from "next/dynamic";

// Cesium, WebGPU and WASM only exist in the browser.
const App = dynamic(() => import("@/Components/App"), { ssr: false });

const TITLE = "SSC · Space Object Catalogue";
const DESCRIPTION =
  "Interactive 3D view of the full Space-Track catalogue, propagated on the GPU, with an optical sensor coverage simulation for Utsteinen, Antarctica.";

export default function Home() {
  return (
    <>
      <Head>
        <title>{TITLE}</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="description" content={DESCRIPTION} />
        <meta property="og:type" content="website" />
        <meta property="og:title" content={TITLE} />
        <meta property="og:description" content={DESCRIPTION} />
        <meta name="theme-color" content="#060a12" />
        <link rel="icon" href="/favicon.ico" />
      </Head>
      <main>
        <App />
      </main>
    </>
  );
}
