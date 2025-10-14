import { NextApiRequest, NextApiResponse } from 'next';
import fs from 'fs';
import path from 'path';

function buildCookieHeaderFromSetCookie(setCookieHeader: string | null): string | null {
  if (!setCookieHeader) return null;
  // Split on commas that start a new cookie: ,<space>Name=
  const parts = setCookieHeader.split(/,(?=\s*[^=;,:\s]+=[^;,:\s]+)/g);
  const nameValuePairs = parts
    .map(p => p.trim())
    .map(cookieStr => cookieStr.split(';')[0]) // take only "name=value"
    .filter(Boolean);
  return nameValuePairs.length ? nameValuePairs.join('; ') : null;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
    // Only allow POST requests
    if (req.method !== 'POST') {
        res.status(405).json({ message: 'Method not allowed' });
        return;
    }

    // Require per-user credentials from request body
    const username = (req.body?.username as string | undefined) || '';
    const password = (req.body?.password as string | undefined) || '';
    if (!username || !password) {
      res.status(400).json({ message: 'Username and password are required' });
      return;
    }

    // Optional: guard updates with an app-level token
    const requiredToken = process.env.APP_UPDATE_TOKEN;
    const providedToken = (req.headers['x-update-token'] || req.headers['X-Update-Token']) as string | undefined;
    if (requiredToken && providedToken !== requiredToken) {
      res.status(403).json({ message: 'Forbidden: invalid update token' });
      return;
    }

    // Check environment variables for debugging
    const isVercel = process.env.VERCEL === '1';
    const hasBlobToken = !!process.env.BLOB_READ_WRITE_TOKEN;
    
    console.log('Environment check:', {
        isVercel,
        hasBlobToken,
        nodeEnv: process.env.NODE_ENV,
        vercelEnv: process.env.VERCEL_ENV
    });

  try {
    // Login to Space-Track
    console.log('Logging into Space-Track...');
    const loginResponse = await fetch('https://www.space-track.org/ajaxauth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: `identity=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`,
    });

    console.log('Login response status:', loginResponse.status);
    
    if (!loginResponse.ok) {
      throw new Error(`Login failed with status: ${loginResponse.status}`);
    }

    // Extract cookies from login response
    const setCookieHeader = loginResponse.headers.get('set-cookie');
    const cookieHeader = buildCookieHeaderFromSetCookie(setCookieHeader);
    if (!cookieHeader) {
      throw new Error('No authentication cookies received from login');
    }

    console.log('Cookies received, fetching TLE data...');

    // Fetch TLE data using the exact URL that works in browser
    const tleUrl = 'https://www.space-track.org/basicspacedata/query/class/gp/decay_date/null-val/epoch/%3Enow-30/orderby/norad_cat_id/format/3le';
    
    const tleResponse = await fetch(tleUrl, {
      method: 'GET',
      headers: {
        'Cookie': cookieHeader,
      },
    });

    console.log('TLE Response status:', tleResponse.status);
    
    if (!tleResponse.ok) {
      throw new Error(`Failed to fetch TLE data. Status: ${tleResponse.status}`);
    }

    const tleData = await tleResponse.text();
    console.log('TLE data length:', tleData.length);
    console.log('TLE data preview:', tleData.substring(0, 200) + '...');

    if (!tleData || tleData.length < 100) {
      throw new Error('Received empty or invalid TLE data');
    }

  let storageResult: { blobUrl: string; pathname?: string; contentType?: string } | null = null;
  let storageType = 'unknown';

    // Try Vercel Blob storage if available
    if (isVercel && hasBlobToken) {
      console.log('Attempting Vercel Blob storage...');
      try {
        const { put } = await import('@vercel/blob');
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');

        // 1) Write a canonical, shared path that all readers will fetch
        const latestPath = 'tle/latest.txt';
        const latest = await put(latestPath, tleData, {
          access: 'public',
          contentType: 'text/plain',
          addRandomSuffix: false,
        });
        console.log('Latest TLE written:', { url: latest.url, pathname: latest.pathname });
        storageResult = { blobUrl: latest.url, pathname: latest.pathname, contentType: latest.contentType };
        storageType = 'vercel-blob';

        // 2) Optionally append to a timestamped history
        const historyPath = `tle/history/tle-${timestamp}.txt`;
        const history = await put(historyPath, tleData, {
          access: 'public',
          contentType: 'text/plain',
          addRandomSuffix: false,
        });
        console.log('History TLE written:', { url: history.url, pathname: history.pathname });
      } catch (blobError) {
        console.error('Vercel Blob storage failed:', blobError);
        console.error('Blob error details:', {
          message: blobError instanceof Error ? blobError.message : 'Unknown error',
          name: blobError instanceof Error ? blobError.name : 'Unknown',
          stack: blobError instanceof Error ? blobError.stack : 'No stack trace'
        });
        // Continue to try local storage instead of failing
      }
    }

    // Fallback to local file storage if blob failed or not available
    if (!storageResult && !isVercel) {
      console.log('Using local file storage...');
      try {
        const filePath = path.join(process.cwd(), 'public', 'new_tle.txt');
        fs.writeFileSync(filePath, tleData);
        console.log('Local file storage successful');
        storageType = 'local-file';
      } catch (fileError) {
        console.error('Local file storage failed:', fileError);
        throw new Error(`Failed to save TLE data locally: ${fileError instanceof Error ? fileError.message : 'Unknown error'}`);
      }
    }

    // Prepare response based on storage outcome
    const response: any = {
      message: `TLE data fetched successfully (${tleData.length} characters)`,
      dataLength: tleData.length,
      storageType,
      isVercel,
      hasVercelBlob: hasBlobToken,
      timestamp: new Date().toISOString()
    };

    if (storageResult) {
      response.blobUrl = storageResult.blobUrl;
      // Allow overwrite or add random suffix if blob already exists
      if (storageResult.exists) {
        response.blobUrl = await overwriteBlob(storageResult.blobUrl, { allowOverwrite: true });
      } else {
        response.blobUrl = await uploadBlob(data, { addRandomSuffix: true });
      }
    } else if (isVercel && !hasBlobToken) {
      response.message = 'TLE data fetched successfully';
      response.note = 'Note: Set up Vercel Blob storage for persistent updates.';
    } else if (isVercel && hasBlobToken) {
      response.message = 'TLE data fetched but blob storage failed';
      response.note = 'Check console for blob storage error details.';
    } else if (storageResult && storageResult.blobExists) {
      response.message = 'This blob already exists, use allowOverwrite: true if you want to overwrite it. Or addRandomSuffix: true to generate a unique filename.';
      response.note = 'Read more about this error in our documentation: https://vercel.link/blob-allow-overwrite';
    }

    // Check if the blob already exists
    if (storageResult && storageResult.blobUrl) {
        // Use allowOverwrite to overwrite or addRandomSuffix for a unique filename
        const options = { allowOverwrite: true, addRandomSuffix: true }; // Change this as needed
        response.blobUrl = storageResult.blobUrl;
        console.log('Blob already exists. Options:', options);
    } else if (isVercel && !hasBlobToken) {
        // Handle case when not authenticated
        console.log('Not authenticated to access blob storage.');
    } else if (isVercel && hasBlobToken) {
        // Handle case when authenticated
        console.log('Authenticated to access blob storage.');
    }

    console.log('Sending response:', response);
    res.status(200).json(response);
  } catch (error) {
    console.error('Error updating TLE file:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    res.status(500).json({ 
      message: 'Failed to update TLE file', 
      error: errorMessage 
    });
  }
}