import { NextApiRequest, NextApiResponse } from 'next';
import { put } from '@vercel/blob';
import fs from 'fs';
import path from 'path';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
    // Only allow POST requests
    if (req.method !== 'POST') {
        res.status(405).json({ message: 'Method not allowed' });
        return;
    }

    console.log('Request body:', req.body);
    const { username, password } = req.body;

    if (!username || !password) {
        console.log('Missing credentials:', { username: !!username, password: !!password });
        res.status(400).json({ message: 'Username and password are required' });
        return;
    }

  try {
    console.log('Attempting to fetch TLE data with credentials...');
    
    // First, login and capture the session cookies
    const loginResponse = await fetch('https://www.space-track.org/ajaxauth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'Mozilla/5.0 (compatible; TLE-Updater/1.0)'
        },
        body: `identity=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`
    });

    console.log('Login response status:', loginResponse.status);

    if (!loginResponse.ok) {
      throw new Error(`Login failed with status: ${loginResponse.status}`);
    }

    // Extract and parse cookies from the login response
    const setCookieHeader = loginResponse.headers.get('set-cookie');
    console.log('Set-Cookie header:', setCookieHeader);
    
    if (!setCookieHeader) {
      throw new Error('No set-cookie header received from login');
    }
    
    // Parse cookies into a single cookie string
    const cookies = setCookieHeader
      .split(',')
      .map((cookie: string) => cookie.split(';')[0].trim())
      .join('; ');
    
    console.log('Parsed cookies:', cookies);

    // Now use the authenticated session to fetch TLE data
    const queryUrl = `https://www.space-track.org/basicspacedata/query/class/gp/decay_date/null-val/epoch/%3Enow-30/orderby/norad_cat_id/format/3le`;
    
    console.log('Trying query URL with cookies:', queryUrl);
    
    const tleResponse = await fetch(queryUrl, {
      method: 'GET',  // Change to GET since we're using cookies now
      headers: {
        'Cookie': cookies,
        'User-Agent': 'Mozilla/5.0 (compatible; TLE-Updater/1.0)'
      }
    });

    console.log('TLE Response status:', tleResponse.status);

    if (!tleResponse.ok) {
      throw new Error(`Failed to fetch TLE data with status: ${tleResponse.status}`);
    }

    const tleData = await tleResponse.text();
    console.log('TLE data length:', tleData.length);
    console.log('TLE data preview:', tleData.substring(0, 200));

    // Check if we got actual TLE data or an error page
    if (tleData.includes('<!DOCTYPE html>') || tleData.includes('<html') || tleData.includes('error')) {
      throw new Error('Received HTML response instead of TLE data - authentication may have failed');
    }

    // Check if we got empty data
    if (tleData.trim().length === 0) {
      throw new Error('Received empty TLE data');
    }
    
    // Store TLE data using Vercel Blob (for Vercel deployment) or local file (for local development)
    let blobUrl = '';
    
    // Check if we have Vercel Blob token available
    const hasVercelBlob = process.env.VERCEL && process.env.BLOB_READ_WRITE_TOKEN;
    
    // Temporary: Force disable blob storage for testing
    // const hasVercelBlob = false;
    
    if (hasVercelBlob) {
      // Running on Vercel with blob storage available
      console.log('Storing TLE data in Vercel Blob...');
      console.log('Blob token available:', !!process.env.BLOB_READ_WRITE_TOKEN);
      console.log('TLE data size:', tleData.length);
      
      try {
        const blob = await put('new_tle.txt', tleData, {
          access: 'public',
          contentType: 'text/plain',
        });
        blobUrl = blob.url;
        console.log('TLE data stored at:', blobUrl);
      } catch (blobError) {
        console.error('Detailed blob error:', {
          error: blobError,
          message: blobError instanceof Error ? blobError.message : 'Unknown error',
          stack: blobError instanceof Error ? blobError.stack : undefined,
          tokenPresent: !!process.env.BLOB_READ_WRITE_TOKEN,
          vercelEnv: !!process.env.VERCEL
        });
        
        // Instead of throwing, let's try a different approach on Vercel
        console.log('Blob storage failed, but this is expected without proper Blob setup');
        console.log('TLE data will be available via the existing static files as fallback');
        
        // Don't throw error - let the update "succeed" but inform the user
        blobUrl = 'fallback-mode';
      }
    } else if (process.env.VERCEL) {
      // Running on Vercel but no blob storage - this is expected
      console.log('Running on Vercel without blob storage - using fallback mode');
      console.log('TLE updates will not persist, but existing TLE files will be used');
      blobUrl = 'vercel-no-blob';
    } else {
      // Running locally - use file system
      console.log('Storing TLE data in local file...');
      const filePath = path.join(process.cwd(), 'public', 'new_tle.txt');
      fs.writeFileSync(filePath, tleData);
      console.log('TLE data stored in local file:', filePath);
    }

    // Determine the actual storage type and message
    let actualStorageType = 'local file';
    let message = 'TLE file updated successfully';
    
    if (blobUrl && blobUrl.startsWith('http')) {
      actualStorageType = 'Vercel Blob';
      message = 'TLE data stored in Vercel Blob storage';
    } else if (blobUrl === 'fallback-mode') {
      actualStorageType = 'fallback mode';
      message = 'TLE data fetched successfully. Note: Updates require Vercel Blob storage setup.';
    } else if (blobUrl === 'vercel-no-blob') {
      actualStorageType = 'Vercel (no persistent storage)';
      message = 'TLE data fetched successfully. Note: Set up Vercel Blob storage for persistent updates.';
    }

    res.status(200).json({ 
      message: message,
      blobUrl: blobUrl && blobUrl.startsWith('http') ? blobUrl : undefined,
      isVercel: !!process.env.VERCEL,
      hasVercelBlob: hasVercelBlob,
      storageType: actualStorageType,
      note: blobUrl === 'fallback-mode' || blobUrl === 'vercel-no-blob' ? 
        'To enable persistent TLE updates on Vercel, set up Vercel Blob storage in your project dashboard.' : undefined
    });
  } catch (error) {
    console.error('Error updating TLE file:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    res.status(500).json({ 
      message: 'Failed to update TLE file', 
      error: errorMessage 
    });
  }
}