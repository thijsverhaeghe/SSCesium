import Head from "next/head";
import type {
  GetServerSideProps,
  InferGetServerSidePropsType,
  NextPage,
} from "next";
import CesiumWrapper from "../Components/CesiumWrapper";
import { tle_cleaner } from "@/utils/tles";
import { useEffect, useState } from "react";
import { TLE } from "@/types/tle";

type Props = {
  ssrTles: TLE[] | null;
};

export const Home: NextPage<
  InferGetServerSidePropsType<typeof getServerSideProps>
> = ({ ssrTles }) => {
  const websiteTitle = "SSC - Satellite Tracker";
  const websiteDescription =
    "Interactive 3D satellite visualization with CesiumJS and SGP4. Fetch fresh Space‑Track TLEs, and track orbits in real time.";

  const [tles, setTles] = useState<TLE[]>([]);

  useEffect(() => {
    const fetchTLEs = async () => {
      try {
        // Prefer URL mode to avoid large JSON payloads in API responses
        const res = await fetch("/api/get-tle?mode=url");
        const result = await res.json();

        if (result.success && result.url) {
          const fileResp = await fetch(result.url);
          if (!fileResp.ok) throw new Error(`Failed to download TLE from ${result.url}`);
          const tleData = await fileResp.text();
          console.log(`Loaded TLE from ${result.source || 'unknown'} (${tleData.length} chars)`);

          const tleLines = tleData.split(/\r?\n/);
          const tleTriplets: TLE[] = [];
          for (let i = 0; i < tleLines.length; i += 3) {
            if (i + 2 < tleLines.length) {
              const triplet: TLE = [
                tle_cleaner(tleLines[i]),
                tle_cleaner(tleLines[i + 1]),
                tle_cleaner(tleLines[i + 2]),
              ];
              if (triplet[1] && triplet[2]) {
                tleTriplets.push(triplet);
              }
            }
          }
          setTles(tleTriplets);
        } else {
          throw new Error(result.message || 'Failed to fetch TLE URL');
        }
      } catch (error) {
        console.error('Error fetching TLEs from API:', error);
        
        // Fallback to direct file fetch (for backwards compatibility)
        try {
          const res = await fetch("/new_tle.txt");
          if (res.ok) {
            const tleData = await res.text();
            console.log('Fallback: Loading TLE data from direct file access');
            
            if (typeof tleData === "string" && tleData.length) {
              const tleLines = tleData.split(/\r?\n/);
              const tleTriplets: TLE[] = [];
              for (let i = 0; i < tleLines.length; i += 3) {
                if (i + 2 < tleLines.length) {
                  const triplet: TLE = [
                    tle_cleaner(tleLines[i]),
                    tle_cleaner(tleLines[i + 1]),
                    tle_cleaner(tleLines[i + 2]),
                  ];
                  if (triplet[1] && triplet[2]) {
                    tleTriplets.push(triplet);
                  }
                }
              }
              setTles(tleTriplets);
            }
          }
        } catch (fallbackError) {
          console.error('Fallback also failed:', fallbackError);
        }
      }
    };

    fetchTLEs();
  }, []);

  return (
    <>
      <Head>
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1"
          key="viewport"
        />
        <meta property="og:type" content="website" key="ogtype" />
        <title key="title">{websiteTitle}</title>
        <link
          rel="canonical"
          href={`https://nextjs-pr-cesium.vercel.app`}
          key="canonical"
        />
        <meta name="twitter:title" content={websiteTitle} key="twname" />
        <meta property="og:title" content={websiteTitle} key="ogtitle" />
        <meta name="description" content={websiteDescription} key="desc" />
        <meta name="og:description" content={websiteDescription} key="ogdesc" />
        <meta
          name="twitter:description"
          content={websiteDescription}
          key="twdesc"
        />
        <meta
          property="og:url"
          content={`https://nextjs-pr-cesium.vercel.app`}
          key="ogurl"
        />
        <meta
          property="og:image"
          content={`https://nextjs-pr-.vercel.app/og.png`}
          key="ogimg"
        />
        <meta
          name="twitter:image"
          content={`https://nextjs-pr-cesium.vercel.app/og.png`}
          key="twimg"
        />
        <meta
          name="twitter:card"
          content="summary_large_image"
          key="twlrgimg"
        />
        <link rel="icon" href="/favicon.ico" key="favicon" />
        <meta
          name="apple-mobile-web-app-status-bar-style"
          content="black-translucent"
        />
      </Head>
      <main>
        <CesiumWrapper TLEs={tles} />
      </main>
    </>
  );
};

export const getServerSideProps: GetServerSideProps<Props> = async () => {
  return {
    props: {
      ssrTles: null,
    },
  };
};

export default Home;
