import { NextApiRequest, NextApiResponse } from 'next';
import fs from 'fs';
import path from 'path';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
    // Only allow POST requests
    if (req.method !== 'POST') {
        res.status(405).json({ message: 'Method not allowed' });
        return;
    }

    const { username, password } = req.body;
    
    console.log('Request body:', { username, password: password ? '[HIDDEN]' : 'missing' });

    if (!username || !password) {
        console.log('Missing credentials:', { username: !!username, password: !!password });
        res.status(400).json({ message: 'Username and password are required' });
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
    const cookies = loginResponse.headers.get('set-cookie');
    if (!cookies) {
      throw new Error('No authentication cookies received from login');
    }

    console.log('Cookies received, fetching TLE data...');

    // Fetch TLE data using the exact URL that works in browser
    const tleUrl = 'https://www.space-track.org/basicspacedata/query/class/gp/decay_date/null-val/epoch/%3Enow-30/orderby/norad_cat_id/format/3le';
    
    const tleResponse = await fetch(tleUrl, {
      method: 'GET',
      headers: {
        'Cookie': cookies,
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

    let storageResult = null;
    let storageType = 'unknown';

    // Try Vercel Blob storage if available
    if (isVercel && hasBlobToken) {
      console.log('Attempting Vercel Blob storage...');
      try {
        const { put } = await import('@vercel/blob');
        
        // Add timestamp to make filename unique and avoid caching issues
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filename = `tle-data-${timestamp}.txt`;
        
        console.log('Storing to blob with filename:', filename);
        
        const blob = await put(filename, tleData, {
          access: 'public',
          contentType: 'text/plain',
        });
        
        console.log('Blob storage successful:', {
          url: blob.url,
          pathname: blob.pathname,
          contentType: blob.contentType
        });
        
        storageResult = {
          blobUrl: blob.url,
          pathname: blob.pathname,
          contentType: blob.contentType
        };
        storageType = 'vercel-blob';
        
        // Also store the latest blob URL in a predictable location
        const latestBlob = await put('latest-tle.txt', tleData, {
          access: 'public',
          contentType: 'text/plain',
        });
        
        console.log('Latest TLE blob URL:', latestBlob.url);
        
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
      response.message = `TLE data updated successfully using ${storageType}`;
    } else if (isVercel && !hasBlobToken) {
      response.message = 'TLE data fetched successfully';
      response.note = 'Note: Set up Vercel Blob storage for persistent updates.';
    } else if (isVercel && hasBlobToken) {
      response.message = 'TLE data fetched but blob storage failed';
      response.note = 'Check console for blob storage error details.';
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