import { NextApiRequest, NextApiResponse } from 'next';
import { list } from '@vercel/blob';
import fs from 'fs';
import path from 'path';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
    if (req.method !== 'GET') {
        res.status(405).json({ message: 'Method not allowed' });
        return;
    }

    try {
        const mode = (req.query.mode as string) || 'url'; // 'url' | 'data'
        let tleData = '';
        let url: string | undefined;
        let source: string | undefined;

        // Check if we have Vercel Blob token available
        const hasVercelBlob = process.env.VERCEL && process.env.BLOB_READ_WRITE_TOKEN;

        if (hasVercelBlob) {
            // Running on Vercel with blob storage available
            console.log('Looking up TLE in Vercel Blob (prefer tle/latest.txt)...');
            
            try {
                // Try canonical path first
                let tleBlobUrl: string | undefined;

                // First, list specifically for the canonical path
                const canonicalList = await list({ prefix: 'tle/latest.txt', limit: 1 });
                const canonicalBlob = canonicalList.blobs.find(blob => blob.pathname === 'tle/latest.txt');

                if (canonicalBlob) {
                    tleBlobUrl = canonicalBlob.url;
                    source = 'vercel-blob:tle/latest.txt';
                } else {
                    // Fallback to legacy blob name if present
                    const { blobs } = await list();
                    const legacyBlob = blobs.find(blob => blob.pathname === 'new_tle.txt');
                    if (legacyBlob) {
                        tleBlobUrl = legacyBlob.url;
                        source = 'vercel-blob:new_tle.txt';
                    }
                }

                if (tleBlobUrl) {
                    url = tleBlobUrl;
                    if (mode === 'data') {
                        const response = await fetch(tleBlobUrl);
                        if (!response.ok) {
                            throw new Error('Failed to fetch TLE data from blob');
                        }
                        tleData = await response.text();
                        console.log(`TLE data fetched from blob storage (${source})`);
                    }
                } else {
                    console.log('No TLE blob found (canonical or legacy), falling back to static files...');
                }
            } catch (blobError) {
                console.error('Error accessing Vercel Blob:', blobError);
            }
        }

        // If no blob data, try fallback methods
        if (!tleData && !url) {
            if (process.env.VERCEL) {
                // Running on Vercel but no blob data - try static files via URL
                console.log('Fetching TLE data from static files via URL...');
                const fallbackFiles = ['new_tle.txt', 'tle_04_13_2024.txt', 'my_tle.txt', 'polar_tle.txt'];
                
                for (const filename of fallbackFiles) {
                    try {
                        const candidateUrl = `https://${req.headers.host}/${filename}`;
                        if (mode === 'data') {
                            const response = await fetch(candidateUrl);
                            if (response.ok) {
                                tleData = await response.text();
                                console.log(`Using fallback TLE file: ${filename}`);
                                source = `static:${filename}`;
                                url = candidateUrl;
                                break;
                            }
                        } else {
                            // In URL mode, we can optimistically provide the static URL
                            // but verify reachability with a HEAD request to be safe
                            const headResp = await fetch(candidateUrl, { method: 'HEAD' });
                            if (headResp.ok) {
                                url = candidateUrl;
                                source = `static:${filename}`;
                                break;
                            }
                        }
                    } catch (error) {
                        console.log(`Failed to fetch ${filename}:`, error);
                    }
                }
            } else {
                // Running locally - read from file system
                console.log('Fetching TLE data from local file system...');
                
                const possibleFiles = [
                    'new_tle.txt',
                    'tle_04_13_2024.txt', 
                    'my_tle.txt', 
                    'polar_tle.txt'
                ];
                
                for (const filename of possibleFiles) {
                    const filePath = path.join(process.cwd(), 'public', filename);
                    if (fs.existsSync(filePath)) {
                        // Prefer returning a static URL so the client fetches directly
                        url = `/${filename}`;
                        if (mode === 'data') {
                            tleData = fs.readFileSync(filePath, 'utf-8');
                        }
                        console.log(`Using local TLE file: ${filename}`);
                        source = `local:${filename}`;
                        break;
                    }
                }
            }
        }

        // Respond based on mode
        if (mode === 'data') {
            if (!tleData || tleData.trim().length === 0) {
                throw new Error('No TLE data found from any source');
            }
            res.status(200).json({
                success: true,
                data: tleData,
                length: tleData.length,
                isVercel: !!process.env.VERCEL,
                hasVercelBlob,
                source,
                url: url || null,
                mode
            });
        } else {
            // mode === 'url'
            if (!url) {
                throw new Error('No TLE URL found from any source');
            }
            res.status(200).json({
                success: true,
                url,
                isVercel: !!process.env.VERCEL,
                hasVercelBlob,
                source,
                mode
            });
        }

    } catch (error) {
        console.error('Error fetching TLE data:', error);
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        res.status(500).json({
            success: false,
            message: 'Failed to fetch TLE data',
            error: errorMessage
        });
    }
}