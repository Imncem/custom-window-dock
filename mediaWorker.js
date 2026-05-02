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
    isPlaying: false,
    playbackStatus: 0,
    error: errorMessage
  };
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
