const fs = require('fs');
const http = require('http');
const path = require('path');
const readline = require('readline');
const { exec } = require('child_process');
const { google } = require('googleapis');

const PROJECT_DIR = __dirname;
const CREDENTIALS_PATH = path.join(PROJECT_DIR, 'credentials.json');
const TOKEN_PATH = path.join(PROJECT_DIR, 'token.json');

const PRIVACY_STATUS = 'unlisted'; // 'public' | 'private' | 'unlisted'
const PLAYLIST_PRIVACY_STATUS = 'unlisted';
const MADE_FOR_KIDS = false;

const VIDEO_EXTENSIONS = new Set([
  '.mp4', '.mkv', '.avi', '.mov', '.webm', '.wmv', '.flv', '.m4v',
]);

const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube',
];

const MIME_TYPES = {
  '.mp4': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.wmv': 'video/x-ms-wmv',
  '.flv': 'video/x-flv',
  '.m4v': 'video/x-m4v',
};

function prompt(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

function normalizeDirectoryInput(input) {
  let dirPath = input.trim();
  if (
    (dirPath.startsWith('"') && dirPath.endsWith('"')) ||
    (dirPath.startsWith("'") && dirPath.endsWith("'"))
  ) {
    dirPath = dirPath.slice(1, -1);
  }
  return path.resolve(dirPath);
}

function validateDirectory(dirPath) {
  if (!fs.existsSync(dirPath)) {
    throw new Error(`Directory does not exist: ${dirPath}`);
  }
  if (!fs.statSync(dirPath).isDirectory()) {
    throw new Error(`Path is not a directory: ${dirPath}`);
  }
}

function getVideoFiles(dirPath) {
  return fs
    .readdirSync(dirPath)
    .filter((file) => {
      const ext = path.extname(file).toLowerCase();
      return VIDEO_EXTENSIONS.has(ext);
    })
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    .map((file) => path.join(dirPath, file));
}

function loadCredentials() {
  if (!fs.existsSync(CREDENTIALS_PATH)) {
    throw new Error(
      `Missing ${CREDENTIALS_PATH}. Copy your Google OAuth client secret JSON to credentials.json in the project root.`,
    );
  }

  const content = JSON.parse(fs.readFileSync(CREDENTIALS_PATH, 'utf8'));
  const keys = content.installed || content.web;
  if (!keys) {
    throw new Error('credentials.json must contain an "installed" or "web" OAuth client section.');
  }
  return keys;
}

function createOAuthClient(keys) {
  const redirectUri = keys.redirect_uris?.[0] || 'http://localhost';
  return new google.auth.OAuth2(keys.client_id, keys.client_secret, redirectUri);
}

function saveToken(token) {
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(token, null, 2));
}

function loadToken() {
  if (!fs.existsSync(TOKEN_PATH)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8'));
}

function clearToken() {
  if (fs.existsSync(TOKEN_PATH)) {
    fs.unlinkSync(TOKEN_PATH);
  }
}

function isInvalidGrantError(err) {
  const data = err?.response?.data;
  if (data?.error === 'invalid_grant') return true;
  if (typeof data?.error === 'string' && data.error.includes('invalid_grant')) return true;
  if (typeof data?.error_description === 'string' && data.error_description.includes('invalid_grant')) {
    return true;
  }
  return typeof err?.message === 'string' && err.message.includes('invalid_grant');
}

function formatApiError(err) {
  const parts = [];
  const status = err?.response?.status;
  if (status) parts.push(`HTTP ${status}`);

  const data = err?.response?.data;
  const apiError = data && typeof data === 'object' ? data.error ?? data : null;

  if (typeof data === 'string' && data.trim()) {
    parts.push(data.trim());
  } else if (apiError) {
    if (typeof apiError === 'string') {
      parts.push(apiError);
    } else {
      if (apiError.message) parts.push(apiError.message);
      if (apiError.status) parts.push(`(${apiError.status})`);
      if (apiError.errors?.length) {
        parts.push(
          apiError.errors
            .map((e) => [e.reason, e.message].filter(Boolean).join(': '))
            .join('; '),
        );
      }
    }
  }

  if (parts.length <= 1 && data && typeof data === 'object') {
    const serialized = JSON.stringify(data);
    if (serialized !== '{}' && serialized !== '{"error":{}}') {
      parts.push(serialized);
    }
  }

  if (
    parts.length <= 1 &&
    err?.message &&
    !/^Request failed with status code \d+$/.test(err.message)
  ) {
    parts.push(err.message);
  }

  return parts.length > 0 ? parts.join(' — ') : String(err);
}

function attachTokenRefreshHandler(oauth2Client) {
  oauth2Client.on('tokens', (tokens) => {
    const existing = loadToken() || {};
    saveToken({ ...existing, ...tokens });
  });
}

async function ensureYouTubeChannel(youtube) {
  const response = await youtube.channels.list({
    part: ['snippet'],
    mine: true,
  });

  const channel = response.data.items?.[0];
  if (!channel) {
    throw new Error(
      'No YouTube channel found for this Google account. Create one at https://www.youtube.com before uploading.',
    );
  }

  return channel;
}

function openBrowser(url) {
  const command =
    process.platform === 'win32'
      ? `start "" "${url}"`
      : process.platform === 'darwin'
        ? `open "${url}"`
        : `xdg-open "${url}"`;
  exec(command);
}

function extractAuthCode(input) {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Authorization code is required.');
  }

  if (trimmed.includes('code=')) {
    const url = trimmed.startsWith('http') ? new URL(trimmed) : new URL(trimmed, 'http://localhost');
    const code = url.searchParams.get('code');
    if (!code) {
      throw new Error('Could not find "code" in the pasted URL.');
    }
    return code;
  }

  return trimmed;
}

async function promptForAuthCode() {
  console.log('>>> After authorizing, paste the full redirect URL or just the code here.');
  const input = await prompt('Authorization code or redirect URL:\n');
  return extractAuthCode(input);
}

function getAuthCodeViaLocalServer(oauth2Client) {
  return new Promise((resolve, reject) => {
    const authUrl = oauth2Client.generateAuthUrl({
      access_type: 'offline',
      scope: YOUTUBE_SCOPES,
      prompt: 'consent',
    });

    const server = http.createServer((req, res) => {
      try {
        const requestUrl = new URL(req.url, 'http://localhost');
        const code = requestUrl.searchParams.get('code');
        const error = requestUrl.searchParams.get('error');

        if (error) {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          res.end(`Authorization failed: ${error}`);
          server.close();
          reject(new Error(`OAuth authorization failed: ${error}`));
          return;
        }

        if (!code) {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          res.end('Missing authorization code.');
          return;
        }

        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<h1>Authorization successful</h1><p>You can close this tab and return to the terminal.</p>');
        server.close();
        resolve(code);
      } catch (err) {
        server.close();
        reject(err);
      }
    });

    server.on('error', async (err) => {
      if (err.code === 'EACCES' || err.code === 'EADDRINUSE') {
        console.log('>>> Could not start local OAuth server on port 80. Falling back to manual code entry.');
        console.log('>>> Open this URL in your browser to authorize:');
        console.log(authUrl);
        openBrowser(authUrl);
        try {
          resolve(await promptForAuthCode());
        } catch (promptErr) {
          reject(promptErr);
        }
        return;
      }
      reject(err);
    });

    server.listen(80, () => {
      console.log('>>> Open this URL in your browser to authorize:');
      console.log(authUrl);
      openBrowser(authUrl);
    });
  });
}

async function authorize(oauth2Client) {
  const existingToken = loadToken();
  if (existingToken) {
    oauth2Client.setCredentials(existingToken);
    attachTokenRefreshHandler(oauth2Client);

    try {
      await oauth2Client.getAccessToken();
      return oauth2Client;
    } catch (err) {
      if (!isInvalidGrantError(err)) {
        throw err;
      }

      console.log('>>> Saved Google authorization has expired. Signing in again...');
      clearToken();
      oauth2Client.setCredentials({});
    }
  }

  const code = await getAuthCodeViaLocalServer(oauth2Client);
  const { tokens } = await oauth2Client.getToken(code);
  oauth2Client.setCredentials(tokens);
  attachTokenRefreshHandler(oauth2Client);
  saveToken(tokens);
  return oauth2Client;
}

async function createPlaylist(youtube, title) {
  const response = await youtube.playlists.insert({
    part: ['snippet', 'status'],
    requestBody: {
      snippet: { title },
      status: { privacyStatus: PLAYLIST_PRIVACY_STATUS },
    },
  });
  return response.data;
}

function extractPlaylistId(input) {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Playlist ID is required.');
  }

  if (trimmed.includes('list=')) {
    const url = trimmed.startsWith('http') ? new URL(trimmed) : new URL(trimmed, 'https://www.youtube.com');
    const playlistId = url.searchParams.get('list');
    if (!playlistId) {
      throw new Error('Could not find playlist ID in the pasted URL.');
    }
    return playlistId;
  }

  return trimmed;
}

async function getPlaylist(youtube, playlistId) {
  const response = await youtube.playlists.list({
    part: ['snippet'],
    id: [playlistId],
  });

  const playlist = response.data.items?.[0];
  if (!playlist) {
    throw new Error(`Playlist not found: ${playlistId}`);
  }

  return playlist;
}

async function resolvePlaylist(youtube, folderName) {
  const input = await prompt(
    `Playlist (Enter = create "${folderName}", or paste an existing playlist ID):\n`,
  );

  if (!input) {
    console.log(`>>> Creating playlist "${folderName}"...`);
    return createPlaylist(youtube, folderName);
  }

  const playlistId = extractPlaylistId(input);
  const playlist = await getPlaylist(youtube, playlistId);
  console.log(`>>> Using existing playlist "${playlist.snippet?.title || playlist.id}"`);
  return playlist;
}

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'video/*';
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  if (minutes < 60) return `${minutes}m ${secs}s`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${hours}h ${mins}m`;
}

function renderProgressBar(ratio, width = 20) {
  const clamped = Math.max(0, Math.min(ratio, 1));
  const filled = Math.round(clamped * width);
  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`;
}

function truncateFileName(fileName, maxLength = 32) {
  if (fileName.length <= maxLength) return fileName;
  return `${fileName.slice(0, maxLength - 3)}...`;
}

function createProgressLine(minIntervalMs = 200) {
  let lastUpdate = 0;

  return {
    update(text) {
      const now = Date.now();
      if (now - lastUpdate < minIntervalMs) return;
      lastUpdate = now;
      process.stdout.write(`\r\x1b[K${text}`);
    },
    finish(text) {
      process.stdout.write(`\r\x1b[K${text}\n`);
    },
    clear() {
      process.stdout.write('\r\x1b[K');
    },
  };
}

async function uploadVideo(youtube, filePath, { onProgress } = {}) {
  const title = path.parse(filePath).name;
  const fileSize = fs.statSync(filePath).size;
  const uploadStartedAt = Date.now();

  const response = await youtube.videos.insert(
    {
      part: ['snippet', 'status'],
      requestBody: {
        snippet: { title },
        status: {
          privacyStatus: PRIVACY_STATUS,
          selfDeclaredMadeForKids: MADE_FOR_KIDS,
        },
      },
      media: {
        mimeType: getMimeType(filePath),
        body: fs.createReadStream(filePath),
      },
    },
    {
      onUploadProgress: (event) => {
        if (!onProgress) return;

        const bytesRead = event.bytesRead || 0;
        const elapsedSeconds = (Date.now() - uploadStartedAt) / 1000;
        const speed = elapsedSeconds > 0 ? bytesRead / elapsedSeconds : 0;
        const remainingBytes = Math.max(fileSize - bytesRead, 0);
        const eta = speed > 0 ? remainingBytes / speed : Infinity;
        const ratio = fileSize > 0 ? Math.min(bytesRead / fileSize, 1) : 0;

        onProgress({
          bytesRead,
          fileSize,
          ratio,
          speed,
          eta,
        });
      },
    },
  );
  return response.data;
}

async function addVideoToPlaylist(youtube, playlistId, videoId) {
  await youtube.playlistItems.insert({
    part: ['snippet'],
    requestBody: {
      snippet: {
        playlistId,
        resourceId: {
          kind: 'youtube#video',
          videoId,
        },
      },
    },
  });
}

async function main() {
  const dirInput = await prompt('Enter directory path:\n');
  const dirPath = normalizeDirectoryInput(dirInput);
  validateDirectory(dirPath);

  const videoFiles = getVideoFiles(dirPath);
  const folderName = path.basename(dirPath);

  if (videoFiles.length === 0) {
    console.log(`>>> No video files found in "${folderName}".`);
    return;
  }

  console.log(`>>> Found ${videoFiles.length} video file(s) in "${folderName}":`);
  videoFiles.forEach((file) => console.log(`  - ${path.basename(file)}`));

  const keys = loadCredentials();
  const oauth2Client = createOAuthClient(keys);
  await authorize(oauth2Client);

  const youtube = google.youtube({ version: 'v3', auth: oauth2Client });

  const channel = await ensureYouTubeChannel(youtube);
  console.log(`>>> Using channel "${channel.snippet?.title || channel.id}"`);

  const playlist = await resolvePlaylist(youtube, folderName);
  const playlistId = playlist.id;
  const playlistUrl = `https://www.youtube.com/playlist?list=${playlistId}`;

  let uploaded = 0;
  let failed = 0;
  const failures = [];
  const progressLine = createProgressLine();

  for (let i = 0; i < videoFiles.length; i++) {
    const filePath = videoFiles[i];
    const fileName = path.basename(filePath);
    const batchLabel = `[${i + 1}/${videoFiles.length}]`;
    const shortName = truncateFileName(fileName);

    try {
      progressLine.update(`${batchLabel} ${shortName} — starting upload...`);

      const video = await uploadVideo(youtube, filePath, {
        onProgress: ({ bytesRead, fileSize, ratio, speed, eta }) => {
          const bar = renderProgressBar(ratio);
          const percent = Math.round(ratio * 100);
          const sizeLabel =
            fileSize > 0
              ? `${formatBytes(bytesRead)} / ${formatBytes(fileSize)}`
              : formatBytes(bytesRead);

          progressLine.update(
            `${batchLabel} ${shortName} ${bar} ${percent}% | ${sizeLabel} | ${formatBytes(speed)}/s | ETA ${formatDuration(eta)}`,
          );
        },
      });
      const videoId = video.id;
      const videoUrl = `https://youtu.be/${videoId}`;

      progressLine.update(`${batchLabel} ${shortName} — adding to playlist...`);
      await addVideoToPlaylist(youtube, playlistId, videoId);
      uploaded += 1;
      progressLine.finish(`${batchLabel} ✓ "${fileName}" -> ${videoUrl}`);
    } catch (err) {
      failed += 1;
      const message = err?.response?.data?.error?.message || err.message;
      failures.push({ fileName, message });
      progressLine.clear();
      console.error(`${batchLabel} ✗ Failed "${fileName}": ${message}`);
    }
  }

  console.log('\n>>> Done.');
  console.log(`>>> Uploaded: ${uploaded}`);
  console.log(`>>> Failed: ${failed}`);
  console.log(`>>> Playlist: ${playlistUrl}`);

  if (failures.length > 0) {
    console.log('>>> Failures:');
    failures.forEach(({ fileName, message }) => {
      console.log(`  - ${fileName}: ${message}`);
    });
  }
}

main().catch((err) => {
  const message = formatApiError(err);
  console.error('>>> Error:', message);

  const reasons = err?.response?.data?.error?.errors?.map((e) => e.reason) || [];
  if (isInvalidGrantError(err)) {
    console.error(
      '>>> Google authorization expired or was revoked. Run the script again to sign in in your browser.',
    );
  } else if (reasons.includes('maxPlaylistExceeded')) {
    console.error(
      '>>> Your channel has reached YouTube\'s playlist limit. Delete unused playlists in YouTube Studio, then try again.',
    );
  } else if (err?.response?.status === 403) {
    console.error(
      '>>> If this persists, delete token.json in the project folder and run the script again to re-authorize.',
    );
  }

  process.exit(1);
});
