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
        let tleData = '';

        // Check if we have Vercel Blob token available
        const hasVercelBlob = process.env.VERCEL && process.env.BLOB_READ_WRITE_TOKEN;

        if (hasVercelBlob) {
            // Running on Vercel with blob storage available
            console.log('Fetching TLE data from Vercel Blob...');
            
            try {
                const { blobs } = await list();
                const tleBlob = blobs.find(blob => blob.pathname === 'new_tle.txt');
                
                if (tleBlob) {
                    // Fetch from blob
                    const response = await fetch(tleBlob.url);
                    if (!response.ok) {
                        throw new Error('Failed to fetch TLE data from blob');
                    }
                    tleData = await response.text();
                    console.log('TLE data fetched from blob storage');
                } else {
                    console.log('No TLE blob found, falling back to static files...');
                }
            } catch (blobError) {
                console.error('Error accessing Vercel Blob:', blobError);
            }
        }

        // If no blob data, try fallback methods
        if (!tleData) {
            if (process.env.VERCEL) {
                // Running on Vercel but no blob data - try static files via URL
                console.log('Fetching TLE data from static files via URL...');
                const fallbackFiles = ['new_tle.txt', 'tle_04_13_2024.txt', 'my_tle.txt', 'polar_tle.txt'];
                
                for (const filename of fallbackFiles) {
                    try {
                        const response = await fetch(`https://${req.headers.host}/${filename}`);
                        if (response.ok) {
                            tleData = await response.text();
                            console.log(`Using fallback TLE file: ${filename}`);
                            break;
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
                        tleData = fs.readFileSync(filePath, 'utf-8');
                        console.log(`Using local TLE file: ${filename}`);
                        break;
                    }
                }
            }
        }

        // Final validation
        if (!tleData || tleData.trim().length === 0) {
            throw new Error('No TLE data found from any source');
        }

        res.status(200).json({
            success: true,
            data: tleData,
            length: tleData.length,
            isVercel: !!process.env.VERCEL,
            hasVercelBlob
        });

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