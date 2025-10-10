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

        if (process.env.VERCEL) {
            // Running on Vercel - fetch from blob storage
            console.log('Fetching TLE data from Vercel Blob...');
            
            const { blobs } = await list();
            const tleBlob = blobs.find(blob => blob.pathname === 'new_tle.txt');
            
            if (!tleBlob) {
                // Fallback to existing TLE files in public directory via URL
                const fallbackFiles = ['tle_04_13_2024.txt', 'my_tle.txt', 'polar_tle.txt'];
                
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
                
                if (!tleData) {
                    throw new Error('No TLE data found in blob storage or fallback files');
                }
            } else {
                // Fetch from blob
                const response = await fetch(tleBlob.url);
                if (!response.ok) {
                    throw new Error('Failed to fetch TLE data from blob');
                }
                tleData = await response.text();
                console.log('TLE data fetched from blob storage');
            }
        } else {
            // Running locally - read from file system
            console.log('Fetching TLE data from local file...');
            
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
            
            if (!tleData) {
                throw new Error('No TLE files found in public directory');
            }
        }

        // Validate TLE data
        if (!tleData || tleData.trim().length === 0) {
            throw new Error('TLE data is empty');
        }

        res.status(200).json({
            success: true,
            data: tleData,
            length: tleData.length,
            isVercel: !!process.env.VERCEL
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