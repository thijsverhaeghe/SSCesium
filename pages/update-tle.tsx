import { NextApiRequest, NextApiResponse } from 'next';
import fs from 'fs';
import path from 'path';
// import { redirect } from 'next/dist/server/api-utils';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
    const { username, password } = req.body;

    if (!username || !password) {
        res.status(400).json({ message: 'Username and password are required' });
        return;
    }

  try {
    // Use credentials to fetch from Space-Track API
    const response = await fetch('https://www.space-track.org/ajaxauth/login', {
        method: 'POST',
        headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: `identity=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`
    });

    if (!response.ok) {
      throw new Error('Failed to log in');
    }

    // Fetch updated TLE data from your source
    const tleResponse = await fetch('https://www.space-track.org/basicspacedata/query/class/tle_latest/orderby/ORDINAL%20desc/format/3le/emptyresult/show');
    const tleData = await tleResponse.text();
    
    // Write to the public directory
    const filePath = path.join(process.cwd(), 'public', 'new_tle.txt');
    fs.writeFileSync(filePath, tleData);

    res.status(200).json({ message: 'TLE file updated successfully' });
  } catch (error) {
    console.error('Error updating TLE file:', error);
    res.status(500).json({ message: 'Failed to update TLE file' });
  }
}