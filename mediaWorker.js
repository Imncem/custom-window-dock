const { parentPort } = require('worker_threads');
const { SMTCMonitor, PlaybackStatus } = require('@coooookies/windows-smtc-monitor');

let monitor = null;
let latestState = createEmptyState();

function createEmptyState(errorMessage = '') {
  return {
    available: false,
    title: 'No media playing',
    artist: '',
    sourceAppId: '',
    thumbnailDataUrl: '',
    isPlaying: false,
    playbackStatus: 0,
    error: errorMessage
  };
}

function getThumbnailDataUrl(thumbnail) {
  if (!thumbnail || !Buffer.isBuffer(thumbnail) || thumbnail.length === 0) {
    return '';
  }

  let mimeType = 'image/bmp';

  if (thumbnail[0] === 0x89 && thumbnail[1] === 0x50 && thumbnail[2] === 0x4e && thumbnail[3] === 0x47) {
    mimeType = 'image/png';
  } else if (thumbnail[0] === 0xff && thumbnail[1] === 0xd8) {
    mimeType = 'image/jpeg';
  } else if (thumbnail[0] === 0x47 && thumbnail[1] === 0x49 && thumbnail[2] === 0x46) {
    mimeType = 'image/gif';
  }

  return `data:${mimeType};base64,${thumbnail.toString('base64')}`;
}

function normalizeMediaSession(session) {
  if (!session || !session.media || !session.media.title) {
    return createEmptyState();
  }

  return {
    available: true,
    title: session.media.title || 'Unknown title',
    artist: session.media.artist || '',
    sourceAppId: session.sourceAppId || '',
    thumbnailDataUrl: getThumbnailDataUrl(session.media.thumbnail),
    isPlaying: session.playback?.playbackStatus === PlaybackStatus.PLAYING,
    playbackStatus: session.playback?.playbackStatus ?? 0,
    error: ''
  };
}

function publishCurrentSession() {
  try {
    latestState = normalizeMediaSession(SMTCMonitor.getCurrentMediaSession());
  } catch (error) {
    latestState = createEmptyState(error.message);
  }

  parentPort.postMessage({
    type: 'media-state',
    payload: latestState
  });
}

function startMonitor() {
  try {
    // Windows SMTC exposes the current global media session used by browsers,
    // Spotify, and other apps that publish media metadata to the OS.
    monitor = new SMTCMonitor();

    monitor.on('session-media-changed', publishCurrentSession);
    monitor.on('session-playback-changed', publishCurrentSession);
    monitor.on('session-added', publishCurrentSession);
    monitor.on('session-removed', publishCurrentSession);
    monitor.on('current-session-changed', publishCurrentSession);

    publishCurrentSession();
    setInterval(publishCurrentSession, 1000);
  } catch (error) {
    latestState = createEmptyState(error.message);
    parentPort.postMessage({
      type: 'media-state',
      payload: latestState
    });
  }
}

parentPort.on('message', (message) => {
  if (message.type === 'refresh') {
    publishCurrentSession();
  }
});

process.on('exit', () => {
  if (monitor) {
    monitor.destroy();
  }
});

startMonitor();
